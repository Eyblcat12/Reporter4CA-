"""Refuse private enterprise workspaces at legacy desktop entry points.

This stdlib-only refusal is not enterprise authentication or a scoped history API.
Trusted enterprise bootstrap must mark and drain its workspace before storing data.
Older binaries and arbitrary processes require the separate OS ACL/packaging gate.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

ENTERPRISE_MARKER = ".reporter-enterprise-workspace"


class LegacyWorkspaceError(RuntimeError):
    """Bounded mode error, with no filesystem or SQLite details."""

    def __init__(self, code):
        self.code = code
        super().__init__(code)


def require_legacy_workspace(database_path, *, artifact_roots=()):
    """Read-only mode probe; never create, migrate or repair the target database.

    Paths come from server configuration only. Marker content is deliberately not
    parsed: even a malformed or dangling marker means this is not a legacy root.
    The durable private journal is also recognized, including its current WAL.
    """
    try:
        database = Path(database_path).absolute()
        inspected = set()
        for root in (
            database.parent,
            database.resolve().parent,
            *(Path(p).absolute() for p in artifact_roots),
        ):
            resolved = root.resolve()
            for directory in (root, *root.parents, resolved, *resolved.parents):
                if directory in inspected:
                    continue
                inspected.add(directory)
                try:
                    (directory / ENTERPRISE_MARKER).lstat()
                except FileNotFoundError:
                    continue
                raise LegacyWorkspaceError("LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN")
        try:
            database.lstat()
        except FileNotFoundError:
            return
        # mode=ro follows SQLite's supported WAL reader. immutable=1 could miss
        # the latest journal marker and must not be used for this decision.
        connection = sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=0.25)
        try:
            private = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE lower(name)='enterprise_owner_workspace' LIMIT 1"
            ).fetchone()
            if private is not None:
                raise LegacyWorkspaceError("LEGACY_ENTERPRISE_WORKSPACE_FORBIDDEN")
        finally:
            connection.close()
    except LegacyWorkspaceError:
        raise
    except (OSError, ValueError, TypeError, RuntimeError, sqlite3.Error):
        raise LegacyWorkspaceError("LEGACY_WORKSPACE_MODE_UNAVAILABLE") from None


def require_legacy_installation(database_path, *, project_root, bundle_root):
    """Guard configured roots before legacy imports create/sweep their stores."""
    project = Path(project_root)
    bundle = Path(bundle_root)
    roots = [project, bundle, project.parent / "frontend" / "dist"]
    for root in (project, bundle):
        roots.extend(
            (
                root / "templates",
                root / "data" / "generated",
                root / "data" / "template_studio",
                root / "data" / "cache" / "previews",
                root / "data" / "backups",
            )
        )
    require_legacy_workspace(database_path, artifact_roots=tuple(roots))


class LegacyWorkspaceMiddleware:
    """Outer legacy ASGI boundary covering API, docs, static and unknown routes."""

    def __init__(self, app, *, check):
        self.app = app
        self.check = check

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        try:
            self.check()
        except LegacyWorkspaceError as error:
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            body = json.dumps({"detail": {"code": error.code}}, separators=(",", ":")).encode()
            await send(
                {
                    "type": "http.response.start",
                    "status": 503,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"cache-control", b"no-store"),
                        (b"content-length", str(len(body)).encode("ascii")),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})
            return
        await self.app(scope, receive, send)
