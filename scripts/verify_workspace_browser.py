"""Owned TLS fixture + actual Chromium workspace journey; no live IdP/service."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "apps/backend")]


def _cleanup_fixture(server, thread, listener, cleanups, fixture_type, artifacts):
    error = None
    drained = False
    try:
        if server is not None:
            server.should_exit = True
        if thread is not None:
            thread.join(timeout=10)
            if thread.is_alive():
                import traceback

                frame = sys._current_frames().get(thread.ident)
                diagnostic = {
                    "error_type": "ListenerDrainFailed",
                    "active_requests": len(server.server_state.tasks),
                    "connections": len(server.server_state.connections),
                    "thread_functions": [item.name for item in traceback.extract_stack(frame)][-12:]
                    if frame is not None
                    else [],
                }
                (artifacts / "listener-drain-failure.json").write_text(
                    json.dumps(diagnostic, indent=2) + "\n", encoding="utf-8"
                )
                error = "ListenerDrainFailed"
            elif server is not None:
                drained = (
                    not server.server_state.tasks
                    and not server.server_state.connections
                    and all(not item.is_serving() and not item.sockets for item in server.servers)
                )
                if not drained:
                    error = "ListenerConnectionsNotDrained"
    except Exception:
        error = "ListenerCleanupFailed"
    finally:
        try:
            if listener is not None:
                listener.close()
        except Exception:
            error = "ListenerSocketCleanupFailed"
        finally:
            try:
                if not cleanups.doCleanups():
                    error = "FixtureCleanupFailed"
            except Exception:
                error = "FixtureCleanupFailed"
            finally:
                try:
                    fixture_type.doClassCleanups()
                except Exception:
                    error = "FixtureClassCleanupFailed"
    return error, drained


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ui-manifest", type=Path, required=True)
    parser.add_argument("--ui-sha256", required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--dependency-root", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--draft-view", action="store_true")
    parser.add_argument("--review-actions", action="store_true")
    parser.add_argument("--offline-vt", action="store_true")
    parser.add_argument("--manual-draft", action="store_true")
    args = parser.parse_args()
    if args.manual_draft and (args.offline_vt or args.draft_view or args.review_actions):
        parser.error("--manual-draft is a separate browser journey")
    if args.offline_vt and (args.draft_view or args.review_actions):
        parser.error("--offline-vt is a separate browser journey")
    args.draft_view = args.draft_view or args.review_actions or args.offline_vt or args.manual_draft
    if (
        os.environ.get("ANALYSIS_TEST_DB_ACK") != "fixture-only"
        or os.environ.get("ANALYSIS_BOOTSTRAP_TLS_ACK") != "fixture-only"
        or not os.environ.get("ANALYSIS_TEST_DSN")
        or args.artifacts.exists()
    ):
        print("Explicit owned TLS fixture and fresh artifact directory required.", file=sys.stderr)
        return 2
    import uvicorn
    from core.malware_analysis.http_boundary.app import create_app
    from core.malware_analysis.http_boundary.config import HTTPBoundaryConfig
    from core.malware_analysis.http_boundary.dependencies import (
        CaseCreationHTTPDependencies,
        CitationSourceHTTPDependencies,
        EvidenceHTTPDependencies,
        ManualEvidenceHTTPDependencies,
        OfflineProviderHTTPDependencies,
        OfflineSelectionHTTPDependencies,
        ReviewHTTPDependencies,
        WorkspaceDiscoveryHTTPDependencies,
    )
    from core.malware_analysis.http_boundary.workspace_ui import parse_workspace_ui
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    from tests import test_malware_analysis_bootstrap_connections_tls as fixture

    raw = args.ui_manifest.read_bytes()
    if hashlib.sha256(raw).hexdigest() != args.ui_sha256:
        print("UI manifest pin refused.", file=sys.stderr)
        return 2
    # Bind this local qualification to the exact current frontend compiler inputs.
    observation_path = Path(str(args.ui_manifest.parent) + ".observation.json")
    observation_raw = observation_path.read_bytes()
    observation = json.loads(observation_raw)
    from core.malware_analysis.reporting.paired_payload_builder import WORKSPACE_UI_SOURCE_FILES

    expected_sources = {path.removeprefix("apps/frontend/") for path in WORKSPACE_UI_SOURCE_FILES}
    if (
        observation.get("manifest_sha256") != args.ui_sha256
        or {row["path"] for row in observation["sources"]} != expected_sources
        or any(
            hashlib.sha256((ROOT / "apps/frontend" / row["path"]).read_bytes()).hexdigest()
            != row["sha256"]
            for row in observation["sources"]
        )
    ):
        print("Current UI build observation refused.", file=sys.stderr)
        return 2
    pinned_paths = [
        *(ROOT / "apps/backend/core/malware_analysis").rglob("*.py"),
        *(ROOT / name for name in WORKSPACE_UI_SOURCE_FILES),
        Path(__file__).resolve(),
        ROOT / "apps/frontend/scripts/verify-workspace-browser.mjs",
        ROOT / "tests/test_malware_analysis_bootstrap_connections_tls.py",
        ROOT / "tests/test_malware_analysis_evidence_discovery.py",
        ROOT / "tests/test_malware_analysis_workspace_browser_cleanup.py",
    ]

    def pins():
        return {
            path.relative_to(ROOT).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(set(pinned_paths))
        }

    args.artifacts.mkdir(parents=True)
    from core.malware_analysis.evidence.store import ScopedEvidenceStore

    from tests import test_malware_analysis_evidence_discovery as evidence_fixture

    fixture_type = evidence_fixture.EvidenceDiscoveryPostgresTests
    draft_holder = seeded = None
    browser_script = ROOT / "apps/frontend/scripts/verify-workspace-browser.mjs"
    if args.draft_view:
        from tests.test_malware_analysis_draft_discovery_http import DraftIndexTLSFixture

        fixture_type = DraftIndexTLSFixture
        browser_script = ROOT / "apps/frontend/scripts/verify-workspace-draft-browser.mjs"
        if args.review_actions:
            from tests.test_malware_analysis_review_actions_workspace import ReviewActionsTLSFixture

            fixture_type = ReviewActionsTLSFixture
            browser_script = ROOT / "apps/frontend/scripts/verify-workspace-review-actions.mjs"
            pinned_paths.append(ROOT / "tests/test_malware_analysis_review_actions_workspace.py")
        if args.offline_vt:
            from tests.test_malware_analysis_offline_workspace import OfflineVtWorkspaceFixture

            fixture_type = OfflineVtWorkspaceFixture
            browser_script = ROOT / "apps/frontend/scripts/verify-workspace-offline-vt.mjs"
            pinned_paths.extend(
                [
                    ROOT / "tests/test_malware_analysis_offline_workspace.py",
                    ROOT / "tests/test_malware_analysis_offline_vt.py",
                    ROOT / "tests/test_malware_analysis_review_actions_workspace.py",
                    ROOT / "tests/fixtures/malware_analysis/bootstrap_lanes.py",
                ]
            )
        if args.manual_draft:
            from tests.test_malware_analysis_manual_draft_workspace import (
                ManualDraftWorkspaceFixture,
            )

            fixture_type = ManualDraftWorkspaceFixture
            browser_script = ROOT / "apps/frontend/scripts/verify-workspace-manual-draft.mjs"
            pinned_paths.extend(
                [
                    ROOT / "tests/test_malware_analysis_manual_draft_workspace.py",
                    ROOT / "tests/test_malware_analysis_offline_workspace.py",
                    ROOT / "tests/test_malware_analysis_offline_vt.py",
                    ROOT / "tests/test_malware_analysis_review_actions_workspace.py",
                    ROOT / "tests/fixtures/malware_analysis/bootstrap_lanes.py",
                ]
            )
        pinned_paths.extend(
            [
                browser_script,
                ROOT / "tests/test_malware_analysis_draft_discovery_http.py",
                ROOT / "tests/fixtures/malware_analysis/factory.py",
            ]
        )
    before = pins()
    holder = None
    cleanups = unittest.TestCase()
    server = thread = listener = None
    result = None
    roles = ()
    error = None
    try:
        fixture_type.setUpClass()
        roles = fixture.InstalledBootstrapTLSPostgresTests.role_names
        if args.draft_view:
            draft_holder = fixture_type()
            draft_holder.addCleanup = cleanups.addCleanup
            draft_holder.setUp()
            holder = draft_holder.h
            if args.offline_vt or args.manual_draft:
                seeded = asyncio.run(draft_holder.make_offline_case())
            else:
                seeded = asyncio.run(draft_holder.make_draft())
            if args.review_actions or args.offline_vt or args.manual_draft:
                reviewer_id, reviewer_subject = draft_holder.provision_reviewer(seeded["case"])
            if args.review_actions:
                second = draft_holder.seed_draft(seeded["case"])
                draft_holder.submit(second)
        else:
            holder = fixture.InstalledBootstrapTLSPostgresTests()
            holder.addCleanup = cleanups.addCleanup
            holder.setUp()
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen(128)
        port = listener.getsockname()[1]
        origin = f"https://reporter.example.invalid:{port}"
        holder.config = holder.config.model_copy(update={"redirect_uri": origin + "/auth/callback"})
        holder.browser.config = holder.config
        boundary = HTTPBoundaryConfig(
            public_origin=origin,
            workspace_id=holder.workspace,
            oidc=holder.config,
            absolute_ttl_seconds=300,
            idle_ttl_seconds=120,
        )
        ui = parse_workspace_ui(
            raw,
            workspace_id=holder.workspace,
            read_asset=lambda relative, digest, maximum: (
                args.ui_manifest.parent / relative
            ).read_bytes(),
        )
        evidence_store = (
            draft_holder.store
            if args.draft_view
            else ScopedEvidenceStore(holder.fixture.root / "browser-inert-evidence")
        )
        app = create_app(
            config=boundary,
            connection_provider=holder.host.provider,
            identity_adapter_factory=holder.host.identity,
            workspace_login_enabled=True,
            case_intake_enabled=True,
            case_subjects_enabled=True,
            evidence_discovery_enabled=True,
            draft_discovery_enabled=args.draft_view,
            review_dependencies=ReviewHTTPDependencies(evidence_store) if args.draft_view else None,
            offline_provider_dependencies=(
                OfflineProviderHTTPDependencies(evidence_store) if args.offline_vt else None
            ),
            offline_selection_dependencies=(
                OfflineSelectionHTTPDependencies(evidence_store) if args.offline_vt else None
            ),
            citation_source_dependencies=(
                CitationSourceHTTPDependencies(evidence_store) if args.manual_draft else None
            ),
            manual_bases_enabled=True,
            manual_capture_v2_enabled=True,
            evidence_dependencies=EvidenceHTTPDependencies(evidence_store),
            manual_evidence_dependencies=ManualEvidenceHTTPDependencies(evidence_store),
            workspace_ui=ui,
            case_creation_dependencies=CaseCreationHTTPDependencies(holder.host.case_creator),
            workspace_discovery_dependencies=WorkspaceDiscoveryHTTPDependencies(
                holder.host.workspace_reader
            ),
        )
        if args.draft_view and not (args.review_actions or args.offline_vt or args.manual_draft):
            original_app = app
            content_path = f"/cases/{seeded['case']['case_id']}/drafts/{seeded['draft'].draft_id}"
            content_reads = 0

            async def revoke_before_final_content(scope, receive, send):
                nonlocal content_reads
                if scope.get("type") == "http" and scope.get("path") == content_path:
                    content_reads += 1
                    if content_reads == 3:
                        # Mutate actual owned evidence state; original source/authority
                        # validators determine the response. No mocked allow decision.
                        holder.admin.execute(
                            "UPDATE malware_analysis.evidence_artifact SET availability='quarantined',custody_revision=custody_revision+1 WHERE id=%s",
                            (seeded["evidence_id"],),
                        )
                await original_app(scope, receive, send)

            app = revoke_before_final_content
        if args.review_actions or args.offline_vt or args.manual_draft:
            original_app = app
            switched = quarantined = False
            reject_path = (
                f"/cases/{seeded['case']['case_id']}/drafts/{second['draft'].draft_id}/decisions"
                if args.review_actions
                else None
            )

            manual_save_path = f"/cases/{seeded['case']['case_id']}/drafts"
            manual_source_path = (
                f"/cases/{seeded['case']['case_id']}/analysis-units/{seeded.get('analysis_unit_id')}"
                f"/evidence/{seeded['evidence_id']}/citation-source"
            )
            approval_observed = False
            post_approval_source_reads = 0
            original_source_grant = None
            stale_observations = []

            async def observe_review_flow(scope, receive, send):
                nonlocal switched, quarantined, approval_observed
                nonlocal post_approval_source_reads, original_source_grant
                status = None

                async def observed_send(message):
                    nonlocal status
                    if message["type"] == "http.response.start":
                        status = message["status"]
                    await send(message)

                if (
                    scope.get("type") == "http"
                    and scope.get("method") == "POST"
                    and scope.get("path") == reject_path
                    and not quarantined
                ):
                    holder.admin.execute(
                        "UPDATE malware_analysis.evidence_artifact SET availability='quarantined',custody_revision=custody_revision+1 WHERE id=%s",
                        (second["evidence_id"],),
                    )
                    quarantined = True
                if (
                    args.manual_draft
                    and approval_observed
                    and scope.get("type") == "http"
                    and scope.get("method") == "GET"
                    and scope.get("path") == manual_source_path
                ):
                    if holder.browser.subject != reviewer_subject:
                        raise RuntimeError("Expected the provisioned reviewer fixture identity")
                    post_approval_source_reads += 1
                    grant_scope = (
                        holder.workspace,
                        holder.customer,
                        seeded["case"]["case_id"],
                        reviewer_id,
                    )
                    if post_approval_source_reads == 2:
                        # Remove only this signed reviewer's exact fixture action grant.
                        removed = holder.admin.execute(
                            "DELETE FROM malware_analysis.case_action_grant WHERE workspace_id=%s "
                            "AND customer_id=%s AND case_id=%s AND principal_id=%s AND action='retain_raw' "
                            "RETURNING expires_at",
                            grant_scope,
                        ).fetchall()
                        if len(removed) != 1:
                            raise RuntimeError("Expected one original source grant")
                        original_source_grant = removed[0][0]
                    elif post_approval_source_reads == 3:
                        if original_source_grant is None:
                            raise RuntimeError("Original source grant missing")
                        holder.admin.execute(
                            "INSERT INTO malware_analysis.case_action_grant "
                            "(workspace_id,customer_id,case_id,principal_id,action,expires_at) "
                            "VALUES(%s,%s,%s,%s,'retain_raw',%s)",
                            (*grant_scope, original_source_grant),
                        )
                await original_app(scope, receive, observed_send)
                if (
                    args.manual_draft
                    and scope.get("type") == "http"
                    and scope.get("method") == "POST"
                ):
                    if scope.get("path") == manual_save_path and status == 409:
                        counts = holder.admin.execute(
                            "SELECT (SELECT count(*) FROM malware_analysis.draft_revision "
                            "WHERE workspace_id=%s AND customer_id=%s AND case_id=%s),"
                            "(SELECT count(*) FROM malware_analysis.derived_retention_record "
                            "WHERE workspace_id=%s AND customer_id=%s AND case_id=%s AND draft_id IS NOT NULL)",
                            (holder.workspace, holder.customer, seeded["case"]["case_id"]) * 2,
                        ).fetchone()
                        stale_observations.append(tuple(counts))
                    if scope.get("path", "").endswith("/decisions") and status == 200:
                        approval_observed = True
                if scope.get("path") == "/session/logout" and status == 204 and not switched:
                    # Synthetic IdP changes subject only after confirmed author logout.
                    # Next signed login resolves the different provisioned DB HUMAN.
                    holder.browser.subject = reviewer_subject
                    switched = True

            app = observe_review_flow
        with tempfile.TemporaryDirectory(
            prefix="workspace-local-tls-", dir=args.artifacts.parent
        ) as temporary:
            directory = Path(temporary)
            key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            now = datetime.now(timezone.utc)
            name = x509.Name(
                [x509.NameAttribute(NameOID.COMMON_NAME, "Owned workspace browser fixture")]
            )
            certificate = (
                x509.CertificateBuilder()
                .subject_name(name)
                .issuer_name(name)
                .public_key(key.public_key())
                .serial_number(x509.random_serial_number())
                .not_valid_before(now - timedelta(minutes=1))
                .not_valid_after(now + timedelta(hours=1))
                .add_extension(
                    x509.SubjectAlternativeName([x509.DNSName("reporter.example.invalid")]),
                    critical=False,
                )
                .sign(key, hashes.SHA256())
            )
            cert, private = directory / "certificate.pem", directory / "private.pem"
            cert.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
            private.write_bytes(
                key.private_bytes(
                    serialization.Encoding.PEM,
                    serialization.PrivateFormat.PKCS8,
                    serialization.NoEncryption(),
                )
            )
            server = uvicorn.Server(
                uvicorn.Config(
                    app,
                    host="127.0.0.1",
                    port=port,
                    ssl_certfile=str(cert),
                    ssl_keyfile=str(private),
                    log_config=None,
                    access_log=False,
                    proxy_headers=False,
                    lifespan="off",
                    ws="none",
                    # Fixture-only explicit loop: aborting TLS requests can leave
                    # CPython3.12 Proactor transports attached after WinError10054.
                    # Product/installed listener qualification remains separate.
                    loop="asyncio:SelectorEventLoop",
                )
            )
            thread = threading.Thread(
                target=server.run, kwargs={"sockets": [listener]}, daemon=True
            )
            thread.start()
            deadline = time.monotonic() + 20
            while not server.started:
                if not thread.is_alive() or time.monotonic() >= deadline:
                    raise RuntimeError("Owned HTTPS listener startup failed")
                time.sleep(0.05)
            data = dict(
                origin=origin,
                authorization_endpoint=holder.config.authorization_endpoint,
                dependency_root=str(args.dependency_root),
                artifacts=str(args.artifacts),
            )
            if args.offline_vt or args.manual_draft:
                data["expected"] = {
                    **{
                        key: seeded[key]
                        for key in ("sample_id", "analysis_unit_id", "evidence_id", "source_name")
                    },
                    "case_id": seeded["case"]["case_id"],
                    "author_principal_id": holder.grantee,
                    "reviewer_principal_id": reviewer_id,
                }
            elif args.draft_view:
                data["expected"] = dict(
                    case_id=seeded["case"]["case_id"],
                    draft_id=seeded["draft"].draft_id,
                    draft_digest=seeded["draft"].draft_digest,
                    evidence_set_digest=seeded["draft"].evidence_set_digest,
                    analysis_unit_id=seeded["content"].analysis_unit_id,
                    analysis_revision_decimal=str(seeded["draft"].analysis_revision),
                    summary=seeded["content"].summary.text,
                )
            if args.review_actions:
                data["expected"].update(
                    second_draft_id=second["draft"].draft_id,
                    author_principal_id=holder.grantee,
                    reviewer_principal_id=reviewer_id,
                )
            input_path = args.artifacts / "browser-input.json"
            input_path.write_text(json.dumps(data), encoding="utf-8")
            permitted = {
                "PATH",
                "PATHEXT",
                "SYSTEMROOT",
                "WINDIR",
                "COMSPEC",
                "TEMP",
                "TMP",
                "LOCALAPPDATA",
                "APPDATA",
                "USERPROFILE",
                "HOMEDRIVE",
                "HOMEPATH",
                "PROGRAMFILES",
                "PROGRAMFILES(X86)",
                "COMMONPROGRAMFILES",
                "PLAYWRIGHT_BROWSERS_PATH",
            }
            environment = {k: v for k, v in os.environ.items() if k.upper() in permitted}
            with (
                (args.artifacts / "browser.stdout.log").open("w", encoding="utf-8") as out,
                (args.artifacts / "browser.stderr.log").open("w", encoding="utf-8") as err,
            ):
                child = subprocess.run(
                    [
                        str(args.node),
                        str(browser_script),
                        str(input_path),
                    ],
                    env=environment,
                    stdout=out,
                    stderr=err,
                    timeout=150,
                )
            if child.returncode:
                raise RuntimeError(
                    "Browser fixture journey failed; inspect bounded local diagnostics"
                )
            result = json.loads(
                (args.artifacts / "browser-result.json").read_text(encoding="utf-8")
            )
            result.update(
                actual_pg_tls=True,
                analysis_case_count=holder.count("analysis_case"),
                creation_origin_count=holder.count("case_creation_origin"),
                sample_count=holder.count("case_sample"),
                analysis_unit_count=holder.count("analysis_unit"),
                evidence_count=holder.count("evidence_artifact"),
                ui_manifest_sha256=args.ui_sha256,
                actual_windows_service=False,
                external_idp=False,
                synthetic_native_identity_adapters=True,
                synthetic_local_https_certificate=True,
                mvp_ready=False,
            )
            if args.draft_view and not (
                args.review_actions or args.offline_vt or args.manual_draft
            ):
                result.update(
                    actual_service_created_draft=True,
                    draft_count=holder.admin.execute(
                        "SELECT count(*) FROM malware_analysis.draft_revision WHERE workspace_id=%s AND customer_id=%s AND case_id=%s",
                        (holder.workspace, holder.customer, seeded["case"]["case_id"]),
                    ).fetchone()[0],
                    derived_retention_count=holder.admin.execute(
                        "SELECT count(*) FROM malware_analysis.derived_retention_record WHERE workspace_id=%s AND customer_id=%s AND case_id=%s",
                        (holder.workspace, holder.customer, seeded["case"]["case_id"]),
                    ).fetchone()[0],
                    content_reads=content_reads,
                )
                if (
                    result["draft_count"] != 1
                    or result["derived_retention_count"] != 1
                    or content_reads != 3
                ):
                    raise RuntimeError(
                        "Exactly one genuine draft/ledger and three explicit reads required"
                    )
            if args.review_actions:
                approved = holder.admin.execute(
                    "SELECT body_json,content_digest FROM malware_analysis.approved_analysis_snapshot WHERE workspace_id=%s AND customer_id=%s AND case_id=%s AND id=%s",
                    (
                        holder.workspace,
                        holder.customer,
                        seeded["case"]["case_id"],
                        result["accepted_snapshot_id"],
                    ),
                ).fetchone()
                decisions = holder.admin.execute(
                    "SELECT draft_revision_id::text,reviewer_id::text,decision FROM malware_analysis.approval_decision WHERE workspace_id=%s AND customer_id=%s AND case_id=%s ORDER BY decision",
                    (holder.workspace, holder.customer, seeded["case"]["case_id"]),
                ).fetchall()
                expected_decisions = [
                    (seeded["draft"].draft_id, reviewer_id, "accepted"),
                    (second["draft"].draft_id, reviewer_id, "rejected"),
                ]
                if (
                    decisions != expected_decisions
                    or approved is None
                    or approved[1] != result["accepted_content_digest"]
                    or approved[0]["review"]["reviewer_id"] != reviewer_id
                    or approved[0]["review"]["contributor_principal_ids"] != [holder.grantee]
                    or not switched
                    or not quarantined
                ):
                    raise RuntimeError("Actual independent approval/rejection proof refused")
                from core.malware_analysis.domain import canonical_digest

                if canonical_digest(approved[0]) != approved[1]:
                    raise RuntimeError("Actual snapshot digest mismatch")
                result.update(
                    actual_independent_humans=True,
                    actual_approval_snapshot_verified=True,
                    actual_metadata_rejection_after_quarantine=True,
                )
            if args.offline_vt or args.manual_draft:
                from core.malware_analysis.domain import canonical_digest
                from core.malware_analysis.domain.dispatch import load_any_snapshot

                drafts = draft_holder.verify_created_drafts(
                    seeded,
                    result["first_draft_id"],
                    result["appended_draft_id"],
                    final_state="approved",
                    **({"contender_id": result["contender_draft_id"]} if args.manual_draft else {}),
                )
                approved = holder.admin.execute(
                    "SELECT body_json,content_digest FROM malware_analysis.approved_analysis_snapshot "
                    "WHERE workspace_id=%s AND customer_id=%s AND case_id=%s AND id=%s",
                    (
                        holder.workspace,
                        holder.customer,
                        seeded["case"]["case_id"],
                        result["accepted_snapshot_id"],
                    ),
                ).fetchone()
                decisions = holder.admin.execute(
                    "SELECT draft_revision_id::text,reviewer_id::text,decision "
                    "FROM malware_analysis.approval_decision WHERE workspace_id=%s "
                    "AND customer_id=%s AND case_id=%s",
                    (holder.workspace, holder.customer, seeded["case"]["case_id"]),
                ).fetchall()
                if (
                    not switched
                    or decisions != [(drafts[-1]["draft_id"], reviewer_id, "accepted")]
                    or approved is None
                    or canonical_digest(approved[0]) != approved[1]
                    or approved[1] != result["accepted_content_digest"]
                    or drafts[0]["draft_digest"] != result["first_draft_digest"]
                    or drafts[-1]["draft_digest"] != result["appended_draft_digest"]
                ):
                    raise RuntimeError("Actual offline selection/review evidence refused")
                snapshot = load_any_snapshot(approved[0])
                if (
                    snapshot.schema_version != "1.1"
                    or snapshot.analysis_revision != (3 if args.manual_draft else 2)
                    or snapshot.review.reviewer_id != reviewer_id
                    or list(snapshot.review.contributor_principal_ids) != [holder.grantee]
                    or [item.original.decode() for item in snapshot.indicators]
                    != drafts[-1]["originals"]
                ):
                    raise RuntimeError("Actual offline snapshot lineage/literals refused")
                if args.manual_draft:
                    restored = holder.admin.execute(
                        "SELECT expires_at FROM malware_analysis.case_action_grant WHERE workspace_id=%s "
                        "AND customer_id=%s AND case_id=%s AND principal_id=%s AND action='retain_raw'",
                        (holder.workspace, holder.customer, seeded["case"]["case_id"], reviewer_id),
                    ).fetchone()
                    if (
                        stale_observations != [(2, 2), (2, 2)]
                        or post_approval_source_reads != 3
                        or restored != (original_source_grant,)
                        or drafts[1]["draft_digest"] != result["contender_draft_digest"]
                        or result["stale_attempts"] != 2
                        or result["actual_source_refusal_status"] != 403
                    ):
                        raise RuntimeError("Actual manual conflict/source refusal proof refused")
                    result.update(
                        actual_conflict_no_extra_draft_or_ledger=True,
                        actual_original_source_grant_restored=True,
                    )
                result.update(
                    actual_offline_drafts_and_retention_verified=bool(args.offline_vt),
                    actual_offline_snapshot_verified=bool(args.offline_vt),
                    actual_manual_drafts_and_retention_verified=bool(args.manual_draft),
                    actual_manual_snapshot_verified=bool(args.manual_draft),
                    actual_independent_humans=True,
                )
            if result["analysis_case_count"] != 1 or result["creation_origin_count"] != 1:
                raise RuntimeError("Exactly one committed case required")
            expected_subjects = 2 if args.review_actions else 1
            if (
                result["sample_count"] != expected_subjects
                or result["analysis_unit_count"] != expected_subjects
                or result["evidence_count"] != expected_subjects
            ):
                raise RuntimeError("One asserted sample/unit and one actual inert capture required")

    except Exception as caught:
        error = type(caught).__name__
    finally:
        cleanup_error, drained = _cleanup_fixture(
            server, thread, listener, cleanups, fixture_type, args.artifacts
        )
        if cleanup_error:
            error = cleanup_error
        elif result is not None and drained:
            result.update(listener_drained=True, listener_loop_profile="selector_fixture_only")
        if fixture.InstalledBootstrapTLSPostgresTests.tearDown_exceptions:
            error = "FixtureClassCleanupFailed"
    if error:
        failure = {"passed": False, "error_type": error, "mvp_ready": False}
        (args.artifacts / "qualification-failure.json").write_text(
            json.dumps(failure, indent=2) + "\n", encoding="utf-8"
        )
        print(json.dumps(failure))
        return 1
    import psycopg
    from psycopg.conninfo import make_conninfo

    with psycopg.connect(
        make_conninfo(os.environ["ANALYSIS_TEST_DSN"], dbname="postgres")
    ) as audit:
        records = audit.execute(
            "SELECT rolcanlogin,rolpassword IS NULL FROM pg_authid WHERE rolname=ANY(%s)",
            (list(roles),),
        ).fetchall()
    unchanged = before == pins()
    cleaned = len(records) == len(roles) and all(not active and empty for active, empty in records)
    if not unchanged or not cleaned:
        print(
            json.dumps(
                {"passed": False, "pins_unchanged": unchanged, "generated_logins_disabled": cleaned}
            )
        )
        return 1
    result.update(
        source_pins=before,
        pins_unchanged=True,
        generated_logins_disabled=True,
        ui_build_observation_sha256=hashlib.sha256(observation_raw).hexdigest(),
    )
    (args.artifacts / "qualification.json").write_text(
        json.dumps(result, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps({key: value for key, value in result.items() if key != "source_pins"}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
