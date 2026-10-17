"""Independent synthetic adversarial checks for legacy workspace refusal."""

from __future__ import annotations

import hashlib
import os
import sqlite3
import stat
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core import database as db_module
from core.legacy_workspace_guard import (
    ENTERPRISE_MARKER,
    LegacyWorkspaceError,
    require_legacy_workspace,
)


class LegacyWorkspaceGuardReviewTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path = self.root / "public" / "reporter.db"
        self.path.parent.mkdir()
        with closing(sqlite3.connect(self.path)) as connection:
            connection.execute("CREATE TABLE synthetic_clean(id INTEGER)")

    def deny(self, callback, code="LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN"):
        with self.assertRaises(LegacyWorkspaceError) as result:
            callback()
        self.assertEqual(result.exception.code, code)
        self.assertEqual(str(result.exception), code)
        self.assertIsNone(result.exception.__cause__)
        self.assertNotIn(str(self.root), str(result.exception))

    def test_bundle_marker_refuses_separate_clean_database_before_sql(self):
        bundle = self.root / "private-bundle"
        bundle.mkdir()
        (bundle / ENTERPRISE_MARKER).write_bytes(b"not JSON; synthetic secret")
        with patch("core.legacy_workspace_guard.sqlite3.connect") as connect:
            self.deny(lambda: require_legacy_workspace(self.path, artifact_roots=(bundle,)))
        connect.assert_not_called()

    def test_marker_probe_permission_error_is_bounded_and_no_sql(self):
        original = Path.lstat

        def inaccessible(path, *args, **kwargs):
            if path.name == ENTERPRISE_MARKER:
                raise PermissionError("synthetic secret path")
            return original(path, *args, **kwargs)

        with (
            patch.object(Path, "lstat", inaccessible),
            patch("core.legacy_workspace_guard.sqlite3.connect") as connect,
        ):
            self.deny(
                lambda: require_legacy_workspace(self.path), "LEGACY_WORKSPACE_MODE_UNAVAILABLE"
            )
        connect.assert_not_called()

    def test_marker_directory_refuses_even_without_database(self):
        (self.root / ENTERPRISE_MARKER).mkdir()
        with patch("core.legacy_workspace_guard.sqlite3.connect") as connect:
            self.deny(lambda: require_legacy_workspace(self.root / "absent" / "database.db"))
        connect.assert_not_called()
        self.assertFalse((self.root / "absent").exists())

    def test_actual_readonly_clean_database_is_allowed_without_byte_change(self):
        before = hashlib.sha256(self.path.read_bytes()).digest()
        self.path.chmod(stat.S_IREAD)
        self.addCleanup(self.path.chmod, stat.S_IREAD | stat.S_IWRITE)
        require_legacy_workspace(self.path)
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).digest(), before)

    def test_private_schema_committed_after_singleton_open_is_denied_in_wal(self):
        database = db_module.Database(self.path)
        database.initialize()
        self.addCleanup(database.close)
        writer = sqlite3.connect(self.path)
        self.addCleanup(writer.close)
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("PRAGMA wal_autocheckpoint=0")
        with patch.object(db_module, "_db", database):
            self.assertIs(db_module.get_db(), database)
            writer.execute('CREATE TABLE "ENTERPRISE_OWNER_WORKSPACE"(id INTEGER)')
            writer.commit()
            self.assertTrue(Path(str(self.path) + "-wal").exists())
            self.deny(db_module.get_db)

    @unittest.skipUnless(os.name == "nt", "Actual Windows junction qualification")
    def test_actual_junction_database_parent_recognizes_private_target_ancestor(self):
        private = self.root / "private"
        private.mkdir()
        (private / ENTERPRISE_MARKER).write_text("synthetic marker")
        nested = private / "nested"
        nested.mkdir()
        with closing(sqlite3.connect(nested / "reporter.db")) as connection:
            connection.execute("CREATE TABLE ordinary_fixture(id INTEGER)")
        alias = self.root / "public-alias"
        result = subprocess.run(
            ["cmd.exe", "/d", "/c", "mklink", "/J", str(alias), str(nested)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.addCleanup(os.rmdir, alias)
        self.deny(lambda: require_legacy_workspace(alias / "reporter.db"))
        self.assertTrue((private / ENTERPRISE_MARKER).is_file())

    @unittest.skipUnless(os.name == "nt", "Actual Windows junction qualification")
    def test_actual_junction_artifact_root_recognizes_target_marker(self):
        private = self.root / "private-artifacts"
        private.mkdir()
        (private / ENTERPRISE_MARKER).write_text("synthetic marker")
        alias = self.root / "artifact-alias"
        result = subprocess.run(
            ["cmd.exe", "/d", "/c", "mklink", "/J", str(alias), str(private)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.addCleanup(os.rmdir, alias)
        self.deny(lambda: require_legacy_workspace(self.path, artifact_roots=(alias,)))

    @unittest.skipUnless(os.name == "nt", "Actual Windows file alias qualification")
    def test_actual_database_file_symlink_checks_private_target_ancestor(self):
        private = self.root / "private-target"
        private.mkdir()
        (private / ENTERPRISE_MARKER).write_bytes(b"synthetic marker")
        target = private / "reporter.db"
        with closing(sqlite3.connect(target)) as connection:
            connection.execute("CREATE TABLE clean_target(id INTEGER)")
        alias = self.root / "public-file-alias.db"
        os.symlink(target, alias)
        self.deny(lambda: require_legacy_workspace(alias))

    def test_actual_assembled_encoded_head_cors_and_unknown_routes_refused(self):
        import main
        from fastapi.testclient import TestClient

        bundle = self.root / "bundle"
        bundle.mkdir()
        marker = bundle / ENTERPRISE_MARKER
        with (
            patch.object(main, "legacy_database_path", return_value=self.path),
            patch.object(main, "PROJECT_ROOT", self.path.parent),
            patch.object(main, "BUNDLE_ROOT", bundle),
        ):
            client = TestClient(main.app)
            self.addCleanup(client.close)
            self.assertEqual(client.get("/openapi.json").status_code, 200)
            marker.write_bytes(b"synthetic secret")
            for method, url, headers in (
                ("HEAD", "/api/reports/history", {}),
                ("GET", "/api/%72eports/history", {}),
                ("GET", "/%2e%2e/openapi.json", {}),
                (
                    "OPTIONS",
                    "/api/reports/history",
                    {"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"},
                ),
                ("GET", "/unknown/private.docx?path=synthetic-secret", {}),
            ):
                with self.subTest(method=method, url=url):
                    response = client.request(method, url, headers=headers)
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(response.headers["cache-control"], "no-store")
                    self.assertNotIn("access-control-allow-origin", response.headers)
                    self.assertNotIn("synthetic", response.text)
                    if method != "HEAD":
                        self.assertEqual(
                            response.json(),
                            {"detail": {"code": "LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN"}},
                        )
            marker.unlink()
            self.assertEqual(client.get("/openapi.json").status_code, 200)

    @unittest.skipUnless(os.name == "nt", "Actual Windows static root junction qualification")
    def test_actual_assembled_static_root_junction_refuses_private_target(self):
        import importlib.util

        import api.routes
        from fastapi.testclient import TestClient

        private = self.root / "private-static-target"
        private.mkdir()
        (private / ENTERPRISE_MARKER).write_text("synthetic marker")
        (private / "report.docx").write_bytes(b"synthetic private report bytes")
        backend = self.path.parent / "apps" / "backend"
        backend.mkdir(parents=True)
        alias = backend.parent / "frontend" / "dist"
        alias.parent.mkdir()
        result = subprocess.run(
            ["cmd.exe", "/d", "/c", "mklink", "/J", str(alias), str(private)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.addCleanup(os.rmdir, alias)
        # Load byte-identical entry point under an isolated installation root.
        # Its production StaticFiles mount is assembled by the actual module;
        # the test does not inject a route or a replacement middleware.
        entrypoint = backend / "main.py"
        entrypoint.write_bytes((ROOT / "apps/backend/main.py").read_bytes())
        spec = importlib.util.spec_from_file_location("legacy_review_main", entrypoint)
        module = importlib.util.module_from_spec(spec)
        with (
            patch.object(db_module, "_DB_PATH", self.path),
            patch.object(db_module, "_db", None),
            patch.object(api.routes, "BUNDLE_ROOT", backend),
            patch("core.logging_config.configure_logging"),
        ):
            try:
                spec.loader.exec_module(module)
            except LegacyWorkspaceError as error:
                self.assertEqual(error.code, "LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN")
                self.assertTrue((private / "report.docx").exists())
                return
            self.assertTrue(module.FRONTEND_DIST.samefile(alias))
            client = TestClient(module.app)
            self.addCleanup(client.close)
            response = client.get("/report.docx")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn(b"synthetic private report bytes", response.content)

    def test_actual_entrypoint_refuses_before_import_time_preview_sweep(self):
        private = self.root / "private-import-target"
        backend = private / "apps" / "backend"
        api = backend / "api"
        api.mkdir(parents=True)
        (private / ENTERPRISE_MARKER).write_bytes(b"synthetic marker")
        preview = backend / "data" / "cache" / "previews" / "preview-fixture.docx"
        preview.parent.mkdir(parents=True)
        preview.write_bytes(b"synthetic bytes must survive refused startup")
        entrypoint = backend / "main.py"
        entrypoint.write_bytes((ROOT / "apps/backend/main.py").read_bytes())
        routes = api / "routes.py"
        routes.write_bytes((ROOT / "apps/backend/api/routes.py").read_bytes())
        script = r"""
import importlib.abc,importlib.util,runpy,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from core import database,logging_config
from core.legacy_workspace_guard import LegacyWorkspaceError
database._DB_PATH=Path(sys.argv[2]).parent/'data'/'reporter.db'
logging_config.configure_logging=lambda *_args:None
class IsolatedRoutes(importlib.abc.MetaPathFinder):
    def find_spec(self,fullname,path=None,target=None):
        if fullname=='api.routes':
            return importlib.util.spec_from_file_location(fullname,sys.argv[3])
sys.meta_path.insert(0,IsolatedRoutes())
try:
    runpy.run_path(sys.argv[2],run_name='legacy_review_main')
except LegacyWorkspaceError as error:
    print('BOUNDED_REFUSAL',error.code)
else:
    print('ENTRYPOINT_IMPORTED')
"""
        result = subprocess.run(
            [
                sys.executable,
                "-I",
                "-c",
                script,
                str(ROOT / "apps/backend"),
                str(entrypoint),
                str(routes),
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(
            preview.exists(), "Refused legacy startup deleted private preview before its guard"
        )
        self.assertEqual(preview.read_bytes(), b"synthetic bytes must survive refused startup")
        self.assertIn("BOUNDED_REFUSAL LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN", result.stdout)

    def test_direct_router_import_refuses_before_private_preview_sweep(self):
        private = self.root / "private-router-target"
        api = private / "api"
        api.mkdir(parents=True)
        (private / ENTERPRISE_MARKER).write_bytes(b"synthetic marker")
        preview = private / "data" / "cache" / "previews" / "preview-fixture.docx"
        preview.parent.mkdir(parents=True)
        preview.write_bytes(b"synthetic preview bytes")
        source = api / "routes.py"
        source.write_bytes((ROOT / "apps/backend/api/routes.py").read_bytes())
        script = r"""
import importlib.util,sys
sys.path.insert(0,sys.argv[1])
from core.legacy_workspace_guard import LegacyWorkspaceError
spec=importlib.util.spec_from_file_location('legacy_review_direct_routes',sys.argv[2])
module=importlib.util.module_from_spec(spec)
sys.modules[module.__name__]=module
try:
    spec.loader.exec_module(module)
except LegacyWorkspaceError as error:
    print('BOUNDED_REFUSAL',error.code)
else:
    module.shutdown_report_scheduler()
    print('ROUTER_IMPORTED')
"""
        result = subprocess.run(
            [sys.executable, "-I", "-c", script, str(ROOT / "apps/backend"), str(source)],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(
            preview.exists(), "Direct router import deleted private preview before refusal"
        )
        self.assertEqual(preview.read_bytes(), b"synthetic preview bytes")
        self.assertIn("BOUNDED_REFUSAL LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN", result.stdout)

    def test_actual_assembled_corrupt_sqlite_has_only_bounded_503(self):
        import main
        from fastapi.testclient import TestClient

        self.path.write_bytes(b"synthetic database secret corrupt")
        with (
            patch.object(main, "legacy_database_path", return_value=self.path),
            patch.object(main, "PROJECT_ROOT", self.path.parent),
            patch.object(main, "BUNDLE_ROOT", self.path.parent),
        ):
            client = TestClient(main.app, raise_server_exceptions=True)
            self.addCleanup(client.close)
            response = client.get("/api/system/backup")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"detail": {"code": "LEGACY_WORKSPACE_MODE_UNAVAILABLE"}})
        self.assertNotIn("synthetic", response.text)
        self.assertNotIn(str(self.root), response.text)


if __name__ == "__main__":
    unittest.main()
