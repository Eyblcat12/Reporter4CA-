"""Qualify installed case composition against an explicitly disposable TLS fixture.

Real PostgreSQL/TLS and signed browser sessions; synthetic native credential,
identity transport, resource loader and HTTPS listener adapters. Not an installed
Windows-service, external IdP or usable-MVP acceptance gate. Never provisions a
seed database, credentials, service, profile or application deployment.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "apps/backend")]
MODULE = "tests.test_malware_analysis_bootstrap_connections_tls"


def source_pins() -> dict[str, str]:
    paths = set((ROOT / "apps/backend/core/malware_analysis").rglob("*.py"))
    paths.update((ROOT / "apps/backend/core/malware_analysis").rglob("*.sql"))
    paths.update((ROOT / "apps/backend/core/malware_analysis").rglob("*.json"))
    paths.update((ROOT / "tests").glob("test_malware_analysis_*.py"))
    paths.update((ROOT / "tests/fixtures/malware_analysis").rglob("*.py"))
    paths.update((ROOT / "tests").glob("test_report_template_facts.py"))
    paths.add(Path(__file__).resolve())
    return {
        path.relative_to(ROOT).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(paths)
    }


def main() -> int:
    if sys.argv[1:] not in (
        [],
        ["--browser-login"],
        ["--case-subjects"],
        ["--evidence-discovery"],
        ["--manual-bases"],
        ["--reviewed-manual"],
        ["--draft-index"],
        ["--review-actions"],
        ["--offline-vt"],
        ["--citation-source"],
    ):
        print(
            "Usage: verify_bootstrap_tls.py [--browser-login|--case-subjects|--evidence-discovery|--manual-bases|--reviewed-manual|--draft-index|--review-actions|--offline-vt|--citation-source]",
            file=sys.stderr,
        )
        return 2
    browser_login = sys.argv[1:] == ["--browser-login"]
    case_subjects = sys.argv[1:] == ["--case-subjects"]
    evidence_discovery = sys.argv[1:] == ["--evidence-discovery"]
    manual_bases = sys.argv[1:] == ["--manual-bases"]
    reviewed_manual = sys.argv[1:] == ["--reviewed-manual"]
    draft_index = sys.argv[1:] == ["--draft-index"]
    review_actions = sys.argv[1:] == ["--review-actions"]
    offline_vt = sys.argv[1:] == ["--offline-vt"]
    citation_source = sys.argv[1:] == ["--citation-source"]
    selected_module = (
        "tests.test_malware_analysis_citation_source_workspace"
        if citation_source
        else "tests.test_malware_analysis_offline_workspace"
        if offline_vt
        else "tests.test_malware_analysis_review_actions_workspace"
        if review_actions
        else "tests.test_malware_analysis_draft_discovery_http"
        if draft_index
        else "tests.test_malware_analysis_reviewed_manual_http"
        if reviewed_manual
        else "tests.test_malware_analysis_manual_bases_http"
        if manual_bases
        else "tests.test_malware_analysis_evidence_discovery_http"
        if evidence_discovery
        else "tests.test_malware_analysis_case_subjects_http"
        if case_subjects
        else "tests.test_malware_analysis_browser_login_tls"
        if browser_login
        else MODULE
    )
    selected_modules = [selected_module]
    if draft_index:
        selected_modules.append("tests.test_malware_analysis_draft_discovery")
    if reviewed_manual:
        selected_modules.append("tests.test_malware_analysis_reviewed_manual_capture")
    if manual_bases:
        selected_modules.append("tests.test_malware_analysis_manual_bases")
    if evidence_discovery:
        # Register the SELECT-only core fixture as well as the signed HTTP lane.
        # Both require the same explicit owned TLS acknowledgments.
        selected_modules.append("tests.test_malware_analysis_evidence_discovery")
    if (
        os.environ.get("ANALYSIS_TEST_DB_ACK") != "fixture-only"
        or os.environ.get("ANALYSIS_BOOTSTRAP_TLS_ACK") != "fixture-only"
        or not os.environ.get("ANALYSIS_TEST_DSN")
    ):
        print(
            "Requires ANALYSIS_TEST_DSN and both ANALYSIS_TEST_DB_ACK and "
            "ANALYSIS_BOOTSTRAP_TLS_ACK=fixture-only for an owned loopback TLS fixture.",
            file=sys.stderr,
        )
        return 2
    try:
        from psycopg.conninfo import conninfo_to_dict

        parameters = conninfo_to_dict(os.environ["ANALYSIS_TEST_DSN"])
        port = parameters.get("port", "5432")
        if (
            parameters.get("host") != "127.0.0.1"
            or parameters.get("hostaddr") not in (None, "127.0.0.1")
            or parameters.get("sslmode") != "verify-full"
            or not parameters.get("dbname", "").startswith("analysis_fixture_")
            or not parameters.get("sslrootcert")
            or not port.isdecimal()
            or not 1 <= int(port) <= 65535
            or os.environ.get("ANALYSIS_TEST_LOCAL_PORT") != port
            or "service" in parameters
            or parameters.get("user") != "analysis_fixture"
            or any(key.upper().startswith("PG") for key in os.environ)
        ):
            raise ValueError("Fixture parameters invalid")
    except Exception as error:
        # Never print the exception or connection string: libpq can include secrets.
        print(f"Owned TLS fixture preflight refused ({type(error).__name__}).", file=sys.stderr)
        return 2

    before = source_pins()
    started = time.monotonic()
    log = io.StringIO()
    suite = unittest.defaultTestLoader.loadTestsFromNames(selected_modules)
    expected = suite.countTestCases()
    result = unittest.TextTestRunner(stream=log, verbosity=2).run(suite)
    unchanged = before == source_pins()
    passed = (
        expected > 0
        and result.testsRun == expected
        and result.wasSuccessful()
        and not result.skipped
        and unchanged
    )
    receipt = {
        "suite": "citation-source-workspace-tls"
        if citation_source
        else "offline-vt-workspace-tls"
        if offline_vt
        else "review-actions-workspace-tls"
        if review_actions
        else "draft-index-tls"
        if draft_index
        else "reviewed-manual-tls"
        if reviewed_manual
        else "manual-bases-tls"
        if manual_bases
        else "evidence-discovery-tls"
        if evidence_discovery
        else "case-subjects-tls"
        if case_subjects
        else "browser-login-tls"
        if browser_login
        else "installed-bootstrap-tls-composition",
        "selectors": selected_modules,
        "tests": result.testsRun,
        "expected_tests": expected,
        "failures": len(result.failures),
        "errors": len(result.errors),
        "skipped": len(result.skipped),
        "passed": passed,
        "seconds": round(time.monotonic() - started, 3),
        "source_pins": before,
        "pins_unchanged": unchanged,
        "qualification_scope": "real PostgreSQL TLS with signed browser sessions",
        "synthetic_native_identity_resource_listener_adapters": True,
        "actual_windows_service": False,
        "mvp_ready": False,
    }
    directory = ROOT / ".verification/malware-analysis"
    directory.mkdir(parents=True, exist_ok=True)
    stem = directory / (
        "citation-source-workspace-tls-qualification"
        if citation_source
        else "offline-vt-workspace-tls-qualification"
        if offline_vt
        else "review-actions-workspace-tls-qualification"
        if review_actions
        else "draft-index-tls-qualification"
        if draft_index
        else "reviewed-manual-tls-qualification"
        if reviewed_manual
        else "manual-bases-tls-qualification"
        if manual_bases
        else "evidence-discovery-tls-qualification"
        if evidence_discovery
        else "case-subjects-tls-qualification"
        if case_subjects
        else "browser-login-tls-qualification"
        if browser_login
        else "bootstrap-tls-qualification"
    )
    # Tracebacks remain diagnostic, but redact the known fixture DSN and password.
    output = log.getvalue().replace(os.environ["ANALYSIS_TEST_DSN"], "[REDACTED]")
    fixture = sys.modules.get(MODULE)
    fixture_class = getattr(fixture, "InstalledBootstrapTLSPostgresTests", None)
    generated = getattr(fixture_class, "credentials", {})
    secrets = [parameters.get("password"), parameters.get("sslpassword")]
    if type(generated) is dict:
        secrets.extend(generated.values())
    for secret in secrets:
        if type(secret) is str and secret:
            output = output.replace(secret, "[REDACTED]")
    stem.with_suffix(".log").write_text(output, encoding="utf-8")
    stem.with_suffix(".json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in receipt.items() if k != "source_pins"}))
    print(f"Receipt: {stem.with_suffix('.json')}")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
