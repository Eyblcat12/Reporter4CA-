"""Actual SQLite and assembled legacy ASGI refusal, using synthetic private roots."""

from __future__ import annotations

import asyncio
import hashlib
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core import database as db_module
from core.legacy_workspace_guard import (
    ENTERPRISE_MARKER,
    LegacyWorkspaceError,
    LegacyWorkspaceMiddleware,
    require_legacy_workspace,
)


class LegacyWorkspaceGuardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path = self.root / "data" / "reporter.db"

    def database(self, *, private=False, wal=False):
        self.path.parent.mkdir()
        connection = sqlite3.connect(self.path)
        self.addCleanup(connection.close)
        if wal:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA wal_autocheckpoint=0")
        connection.execute("CREATE TABLE ordinary_fixture(id INTEGER PRIMARY KEY)")
        connection.commit()
        if private:
            connection.execute("CREATE TABLE enterprise_owner_workspace(singleton INTEGER)")
            connection.commit()
        return connection

    def deny(self, callback, code="LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN"):
        with self.assertRaises(LegacyWorkspaceError) as caught:
            callback()
        self.assertEqual(caught.exception.code, code)
        self.assertEqual(str(caught.exception), code)
        self.assertIsNone(caught.exception.__cause__)
        self.assertNotIn(str(self.root), str(caught.exception))

    def test_missing_database_probe_creates_no_file_directory_or_sql_connection(self):
        with patch("core.legacy_workspace_guard.sqlite3.connect") as connect:
            require_legacy_workspace(self.path)
        connect.assert_not_called()
        self.assertFalse(self.path.parent.exists())

    def test_marker_content_never_parsed_and_ancestor_or_artifact_root_denies(self):
        marker = self.root / ENTERPRISE_MARKER
        marker.write_bytes(b"malformed SECRET provider data need not be parsed")
        with patch("core.legacy_workspace_guard.sqlite3.connect") as connect:
            self.deny(lambda: require_legacy_workspace(self.path))
        connect.assert_not_called()
        marker.unlink()
        different = self.root / "bundle"
        different.mkdir()
        (different / ENTERPRISE_MARKER).mkdir()
        self.deny(lambda: require_legacy_workspace(self.path, artifact_roots=(different,)))
        self.assertFalse(self.path.exists())

    def test_actual_wal_private_journal_denied_without_schema_or_body_rewrite(self):
        connection = self.database(private=True, wal=True)
        self.assertTrue(Path(str(self.path) + "-wal").is_file())
        before = hashlib.sha256(self.path.read_bytes()).hexdigest()
        schema = connection.execute("SELECT name,sql FROM sqlite_master ORDER BY name").fetchall()
        self.deny(lambda: require_legacy_workspace(self.path))
        self.assertEqual(before, hashlib.sha256(self.path.read_bytes()).hexdigest())
        self.assertEqual(
            schema,
            connection.execute("SELECT name,sql FROM sqlite_master ORDER BY name").fetchall(),
        )

    def test_clean_database_allowed_and_corrupt_database_fails_closed(self):
        connection = self.database()
        before = self.path.read_bytes()
        require_legacy_workspace(self.path)
        self.assertEqual(before, self.path.read_bytes())
        connection.close()
        self.path.write_bytes(b"SECRET invalid SQLite")
        self.deny(lambda: require_legacy_workspace(self.path), "LEGACY_WORKSPACE_MODE_UNAVAILABLE")

    def test_busy_real_database_probe_is_bounded_and_denies_until_released(self):
        connection = self.database()
        connection.execute("BEGIN EXCLUSIVE")
        try:
            started = time.monotonic()
            self.deny(
                lambda: require_legacy_workspace(self.path), "LEGACY_WORKSPACE_MODE_UNAVAILABLE"
            )
            self.assertLess(time.monotonic() - started, 3)
        finally:
            connection.rollback()
        require_legacy_workspace(self.path)

    def test_global_database_factory_denies_private_before_initialize(self):
        self.database(private=True)
        with patch.object(db_module, "_DB_PATH", self.path), patch.object(db_module, "_db", None):
            with patch.object(db_module.Database, "initialize") as initialize:
                self.deny(db_module.get_db)
            initialize.assert_not_called()
            self.assertIsNone(db_module._db)

    def test_already_open_singleton_is_checked_again_before_legacy_use(self):
        self.path.parent.mkdir()
        database = db_module.Database(self.path)
        database.initialize()
        self.addCleanup(database.close)
        with patch.object(db_module, "_db", database):
            self.assertIs(db_module.get_db(), database)
            database._conn.execute("CREATE TABLE enterprise_owner_workspace(id INTEGER)")
            database._conn.commit()
            self.deny(db_module.get_db)

    def test_assembled_legacy_app_blocks_all_sensitive_and_static_surfaces(self):
        self.database(private=True)
        import main
        from fastapi.testclient import TestClient
        from starlette.routing import Mount
        from starlette.staticfiles import StaticFiles

        static = self.root / "frontend"
        static.mkdir()
        (static / "secret.txt").write_text("SECRET synthetic private content")
        original_routes = list(main.app.router.routes)
        main.app.router.routes.insert(0, Mount("/guard-static", app=StaticFiles(directory=static)))
        self.addCleanup(setattr, main.app.router, "routes", original_routes)
        routes = (
            ("GET", "/api/reports/history"),
            ("GET", "/api/dashboard/summary"),
            ("GET", "/api/system/backup"),
            ("POST", "/api/system/restore/preview"),
            ("POST", "/api/system/restore"),
            ("GET", "/api/report-jobs"),
            ("GET", "/api/report-jobs/invented/download"),
            ("GET", "/api/preview-jobs/invented"),
            ("GET", "/api/templates"),
            ("POST", "/api/reports/invented/save-as-template"),
            ("GET", "/api/template-packs/library"),
            ("GET", "/api/template-workspaces"),
            ("POST", "/api/generate"),
            ("GET", "/api/health"),
            ("GET", "/docs"),
            ("GET", "/openapi.json"),
            ("GET", "/guard-static/secret.txt"),
            ("GET", "/unknown"),
            ("OPTIONS", "/api/reports/history"),
        )
        with (
            patch.object(main, "legacy_database_path", return_value=self.path),
            patch.object(main, "PROJECT_ROOT", self.root),
            patch.object(main, "BUNDLE_ROOT", self.root),
            patch("api.routes.get_db") as get_db,
        ):
            client = TestClient(main.app)
            self.addCleanup(client.close)
            for method, path in routes:
                with self.subTest(method=method, path=path):
                    response = client.request(method, path)
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(
                        response.json()["detail"]["code"], "LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN"
                    )
                    self.assertEqual(response.headers["cache-control"], "no-store")
                    self.assertNotIn("SECRET", response.text)
            get_db.assert_not_called()

    def test_startup_denies_before_backup_or_launcher_tasks_start(self):
        self.database(private=True)
        import main

        async def startup():
            async with main.lifespan(main.app):
                self.fail("private legacy app startup must not succeed")

        with (
            patch.object(main, "legacy_database_path", return_value=self.path),
            patch.object(main, "PROJECT_ROOT", self.root),
            patch.object(main, "BUNDLE_ROOT", self.root),
            patch.object(main.asyncio, "create_task") as tasks,
        ):
            self.deny(lambda: asyncio.run(startup()))
        tasks.assert_not_called()

    def test_clean_assembled_app_still_serves_ordinary_openapi_without_login(self):
        self.database()
        import main
        from fastapi.testclient import TestClient

        with (
            patch.object(main, "legacy_database_path", return_value=self.path),
            patch.object(main, "PROJECT_ROOT", self.root),
            patch.object(main, "BUNDLE_ROOT", self.root),
        ):
            # The test owns no global scheduler; its lifespan cleanup must not
            # shut down jobs used by unrelated regression fixtures.
            with (
                patch.object(main, "shutdown_report_scheduler"),
                TestClient(main.app, raise_server_exceptions=True) as client,
            ):
                response = client.get("/openapi.json")
                self.assertEqual(response.status_code, 200)
                self.assertIn("/api/reports/history", response.json()["paths"])

    def test_websocket_boundary_denies_without_dispatch(self):
        messages = []
        called = []

        async def app(scope, receive, send):
            called.append(True)

        async def send(message):
            messages.append(message)

        def check():
            raise LegacyWorkspaceError("LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN")

        asyncio.run(LegacyWorkspaceMiddleware(app, check=check)({"type": "websocket"}, None, send))
        self.assertEqual(messages, [{"type": "websocket.close", "code": 1008}])
        self.assertFalse(called)

    def test_module_and_database_import_work_without_optional_enterprise_runtime(self):
        script = r"""
import importlib.abc,sys
class Block(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'jwt','cryptography','psycopg','psycopg2'}:
            raise AssertionError('optional runtime unexpectedly imported')
sys.meta_path.insert(0,Block())
sys.path.insert(0,sys.argv[1])
import core.legacy_workspace_guard
import core.database
"""
        result = subprocess.run(
            [sys.executable, "-I", "-c", script, str(ROOT / "apps/backend")],
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
