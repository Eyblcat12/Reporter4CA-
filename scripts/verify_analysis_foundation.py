"""Run bounded enterprise foundation checks against an explicitly disposable PG fixture.

This validates contracts/identity/persistence/storage/jobs/report seams. It does
not certify W00-W14 completion, vendor entitlement, real IdP/lab or release.
"""

from __future__ import annotations

import json
import os
import platform
import sys
import unicodedata
import unittest
from importlib.metadata import version
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "apps/backend")]
MODULES = (
    "tests.test_report_factual_recommendations_policy",
    "tests.test_report_presentation_tables",
    "tests.test_report_presentation_body",
    "tests.test_report_template_facts",
    "tests.test_report_template_facts_review",
    "tests.test_report_static_story_mutation",
    "tests.test_report_baseline_ledger",
    "tests.test_malware_analysis_integrated_complete_presentation_v2",
    "tests.test_malware_analysis_integrated_complete_renderer_v2",
    "tests.test_malware_analysis_integrated_complete_verifier_v2",
    "tests.test_malware_analysis_integrated_render_context",
    "tests.test_malware_analysis_integrated_candidate_pair_store",
    "tests.test_malware_analysis_render_context_sql",
    "tests.test_report_installed_template_facts",
    "tests.test_report_consumer_release",
    "tests.test_malware_analysis_integrated_exact_configuration",
    "tests.test_malware_analysis_integrated_exact_admission",
    "tests.test_report_baseline_ledger_review",
    "tests.test_report_static_story_mutation_review",
    "tests.test_rule_engine_pinned_pack",
    "tests.test_report_display_values",
    "tests.test_report_presentation_body_review",
    "tests.test_report_presentation_tables_review",
    "tests.test_malware_analysis_identity_optional_imports",
    "tests.test_malware_analysis_contracts",
    "tests.test_malware_analysis_policy",
    "tests.test_malware_analysis_rights_constraints",
    "tests.test_malware_analysis_rights_constraints_review",
    "tests.test_malware_analysis_report_owner_runtime.OwnerRuntimePureBoundaryTests",
    "tests.test_malware_analysis_context_edit_policy",
    "tests.test_malware_analysis_integrated_context",
    "tests.test_malware_analysis_integrated_context_migration",
    "tests.test_malware_analysis_integrated_context_sql",
    "tests.test_malware_analysis_integrated_context_review",
    "tests.test_malware_analysis_integrated_binding",
    "tests.test_malware_analysis_integrated_binding_v2",
    "tests.test_malware_analysis_integrated_binding_v2_sql",
    "tests.test_malware_analysis_integrated_artifact_family",
    "tests.test_malware_analysis_integrated_artifact_family_review",
    "tests.test_malware_analysis_integrated_binding_v2_sql_review",
    "tests.test_malware_analysis_integrated_artifact_v2_sql",
    "tests.test_malware_analysis_integrated_artifact_v2_sql_review",
    "tests.test_malware_analysis_integrated_binding_v2_service",
    "tests.test_malware_analysis_integrated_binding_v2_service_review",
    "tests.test_malware_analysis_integrated_binding_v2_full_sources",
    "tests.test_malware_analysis_selected_payload_v2",
    "tests.test_malware_analysis_integrated_projection_v2",
    "tests.test_malware_analysis_integrated_preparation_v2",
    "tests.test_malware_analysis_integrated_owned_presentation_v2",
    "tests.test_malware_analysis_integrated_owned_presentation_v2_review",
    "tests.test_malware_analysis_integrated_generator_v2",
    "tests.test_malware_analysis_integrated_renderer_v2",
    "tests.test_malware_analysis_integrated_renderer_v2_review",
    "tests.test_malware_analysis_integrated_docx_profile_v2",
    "tests.test_malware_analysis_integrated_docx_profile_v2_review",
    "tests.test_malware_analysis_integrated_owned_layout_v2",
    "tests.test_malware_analysis_integrated_artifact_models_v2",
    "tests.test_malware_analysis_integrated_artifact_models_v2_review",
    "tests.test_malware_analysis_integrated_preview_ack_models_v2",
    "tests.test_malware_analysis_integrated_source_bytes",
    "tests.test_malware_analysis_integrated_source_bytes_review",
    "tests.test_malware_analysis_integrated_blob_store_v2",
    "tests.test_malware_analysis_integrated_blob_store_v2_review",
    "tests.test_malware_analysis_integrated_registration_models_v2",
    "tests.test_malware_analysis_integrated_template_catalog_v2",
    "tests.test_malware_analysis_integrated_template_catalog_v2_review",
    "tests.test_malware_analysis_integrated_docx_archive_names_v2",
    "tests.test_malware_analysis_integrated_docx_archive_names_v2_review",
    "tests.test_malware_analysis_integrated_actual_templates_v2",
    "tests.test_malware_analysis_integrated_binding_review",
    "tests.test_malware_analysis_integrated_admission",
    "tests.test_malware_analysis_integrated_admission_review",
    "tests.test_malware_analysis_evidence",
    "tests.test_malware_analysis_envelope",
    "tests.test_malware_analysis_retention",
    "tests.test_malware_analysis_custody",
    "tests.test_malware_analysis_derived_retention",
    "tests.test_malware_analysis_reporting",
    "tests.test_malware_analysis_docx_safety",
    "tests.test_malware_analysis_pack_admission",
    "tests.test_malware_analysis_native_preparation",
    "tests.test_malware_analysis_native_render",
    "tests.test_malware_analysis_artifact_admission",
    "tests.test_malware_analysis_artifact_store",
    "tests.test_malware_analysis_integrated_artifact_models",
    "tests.test_malware_analysis_integrated_artifact_models_review",
    "tests.test_malware_analysis_integrated_export_models",
    "tests.test_malware_analysis_integrated_export_models_review",
    "tests.test_malware_analysis_integrated_export_wire",
    "tests.test_malware_analysis_report_owner_schema_checkout",
    "tests.test_malware_analysis_integrated_artifact_store",
    "tests.test_malware_analysis_integrated_artifact_store_review",
    "tests.test_malware_analysis_native_store_durability_review",
    "tests.test_malware_analysis_integrated_artifact_sql",
    "tests.test_malware_analysis_integrated_artifact_sql_review",
    "tests.test_malware_analysis_integrated_export_sql",
    "tests.test_malware_analysis_integrated_export_sql_review",
    "tests.test_malware_analysis_integrated_export_migration",
    "tests.test_malware_analysis_integrated_export_migration_review",
    "tests.test_malware_analysis_integrated_export_authorization",
    "tests.test_malware_analysis_integrated_export_authorization_review",
    "tests.test_malware_analysis_owner_role",
    "tests.test_malware_analysis_owner_role_review",
    "tests.test_malware_analysis_integrated_export_admission",
    "tests.test_malware_analysis_integrated_export_admission_review",
    "tests.test_malware_analysis_integrated_artifact_ledger",
    "tests.test_malware_analysis_integrated_artifact_ledger_review",
    "tests.test_malware_analysis_integrated_artifact_access",
    "tests.test_malware_analysis_integrated_artifact_access_review",
    "tests.test_malware_analysis_integrated_candidate_delivery",
    "tests.test_malware_analysis_integrated_candidate_delivery_review",
    "tests.test_malware_analysis_integrated_artifact_custody",
    "tests.test_malware_analysis_integrated_artifact_custody_review",
    "tests.test_malware_analysis_integrated_artifact_migration",
    "tests.test_malware_analysis_artifact_custody",
    "tests.test_malware_analysis_artifact_preview",
    "tests.test_malware_analysis_pack_resolver",
    "tests.test_malware_analysis_resolved_preview",
    "tests.test_malware_analysis_native_preview_protocol",
    "tests.test_malware_analysis_native_ack_protocol",
    "tests.test_malware_analysis_native_ack_protocol_v2",
    "tests.test_malware_analysis_native_http_v2",
    "tests.test_malware_analysis_artifact_custody_v2_full_sources",
    "tests.test_malware_analysis_integrated_projection",
    "tests.test_malware_analysis_integrated_projection_review",
    "tests.test_malware_analysis_integrated_generator",
    "tests.test_malware_analysis_integrated_renderer",
    "tests.test_malware_analysis_integrated_renderer_review",
    "tests.test_reviewed_generator_seam_gate",
    "tests.test_malware_analysis_native_response",
    "tests.test_malware_analysis_native_http_security",
    "tests.test_malware_analysis_native_http_routes",
    "tests.test_malware_analysis_native_metadata",
    "tests.test_malware_analysis_native_http",
    "tests.test_malware_analysis_native_http_delivery",
    "tests.test_malware_analysis_artifact_migration",
    "tests.test_malware_analysis_artifact_sql",
    "tests.test_malware_analysis_preview_ack",
    "tests.test_malware_analysis_preview_ack_migration",
    "tests.test_malware_analysis_preview_ack_sql",
    "tests.test_malware_analysis_preview_ack_races",
    "tests.test_malware_analysis_preview_ack_completion",
    "tests.test_malware_analysis_preview_ack_delivery",
    "tests.test_malware_analysis_native_ack_http_review",
    "tests.test_malware_analysis_native_ack_http",
    "tests.test_malware_analysis_native_ack_http_routes",
    "tests.test_malware_analysis_identity",
    "tests.test_malware_analysis_state_cipher",
    "tests.test_malware_analysis_authorization_state",
    "tests.test_malware_analysis_login_state_flow",
    "tests.test_malware_analysis_browser_session",
    "tests.test_malware_analysis_session_schema",
    "tests.test_malware_analysis_session_authority",
    "tests.test_malware_analysis_current_session",
    "tests.test_malware_analysis_metadata_delivery",
    "tests.test_malware_analysis_http_metadata",
    "tests.test_malware_analysis_binding_lifecycle",
    "tests.test_malware_analysis_content_access",
    "tests.test_malware_analysis_retention_identity",
    "tests.test_malware_analysis_registry_identity",
    "tests.test_malware_analysis_snapshot_access",
    "tests.test_malware_analysis_standalone_binding",
    "tests.test_malware_analysis_idempotency_clock",
    "tests.test_malware_analysis_http_boundary",
    "tests.test_malware_analysis_http_security",
    "tests.test_malware_analysis_persistence",
    "tests.test_malware_analysis_jobs",
    "tests.test_malware_analysis_authority",
    "tests.test_malware_analysis_review",
    "tests.test_malware_analysis_review_http_protocol",
    "tests.test_malware_analysis_observables",
    "tests.test_malware_analysis_offline_vt",
    "tests.test_malware_analysis_offline_vt_review",
    "tests.test_malware_analysis_lossless_successor",
    "tests.test_malware_analysis_lossless_binding",
    "tests.test_malware_analysis_lossless_binding_review",
    "tests.test_malware_analysis_lossless_projection",
    "tests.test_malware_analysis_lossless_projection_review",
    "tests.test_malware_analysis_exact_display",
    "tests.test_malware_analysis_exact_display_review",
    "tests.test_malware_analysis_lossless_pack",
    "tests.test_malware_analysis_lossless_pack_review",
    "tests.test_malware_analysis_native_preparation_v2",
    "tests.test_malware_analysis_native_preparation_v2_review",
    "tests.test_malware_analysis_native_render_v2",
    "tests.test_malware_analysis_native_render_v2_review",
    "tests.test_malware_analysis_artifact_identity_v2",
    "tests.test_malware_analysis_artifact_identity_v2_review",
    "tests.test_malware_analysis_pack_resolver_v2",
    "tests.test_malware_analysis_pack_resolver_v2_review",
    "tests.test_malware_analysis_preview_ack_v2",
    "tests.test_malware_analysis_preview_ack_v2_review",
    "tests.test_malware_analysis_artifact_custody_v2",
    "tests.test_malware_analysis_artifact_custody_v2_review",
    "tests.test_malware_analysis_native_admission_v2",
    "tests.test_malware_analysis_native_admission_v2_review",
    "tests.test_malware_analysis_native_admission_v2_security",
    "tests.test_malware_analysis_lossless_native_sql",
    "tests.test_malware_analysis_lossless_native_sql_review",
    "tests.test_malware_analysis_artifact_ledger_v2",
    "tests.test_malware_analysis_lossless_binding_service",
    "tests.test_malware_analysis_lossless_binding_sql",
    "tests.test_malware_analysis_lossless_binding_service_review",
    "tests.test_malware_analysis_lossless_binding_sql_review",
    "tests.test_malware_analysis_lossless_binding_revocation",
    "tests.test_malware_analysis_lossless_snapshot_access",
    "tests.test_malware_analysis_exact_citation_batch",
    "tests.test_malware_analysis_exact_citation_batch_review",
    "tests.test_malware_analysis_exact_citation_fallback",
    "tests.test_malware_analysis_offline_selection_models",
    "tests.test_malware_analysis_offline_selection_builder",
    "tests.test_malware_analysis_offline_selection",
    "tests.test_malware_analysis_offline_selection_review",
    "tests.test_malware_analysis_offline_selection_http",
    "tests.test_malware_analysis_offline_selection_protocol",
    "tests.test_malware_analysis_offline_selection_protocol_review",
    "tests.test_malware_analysis_draft_persistence_helper",
    "tests.test_malware_analysis_lossless_boundary_contracts",
    "tests.test_malware_analysis_lossless_independent",
    "tests.test_malware_analysis_lossless_review",
    "tests.test_malware_analysis_offline_inspection_protocol",
    "tests.test_malware_analysis_offline_inspection",
    "tests.test_malware_analysis_offline_inspection_review",
    "tests.test_malware_analysis_review_http",
    "tests.test_malware_analysis_custody_revocation_http",
)


def main() -> int:
    if (
        not os.environ.get("ANALYSIS_TEST_DSN")
        or os.environ.get("ANALYSIS_TEST_DB_ACK") != "fixture-only"
    ):
        print(
            "Requires ANALYSIS_TEST_DSN and ANALYSIS_TEST_DB_ACK=fixture-only for a disposable database.",
            file=sys.stderr,
        )
        return 2
    suite = unittest.defaultTestLoader.loadTestsFromNames(MODULES)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    # A skipped PG suite would silently turn a fixture-only green into a false DB proof.
    required_skips = [
        test.id()
        for test, _ in result.skipped
        if any(
            name in test.id()
            for name in (
                "persistence",
                "jobs",
                "identity",
                "authorization_state",
                "login_state_flow",
                "browser_session",
                "session_schema",
                "session_authority",
                "current_session",
                "metadata_delivery",
                "http_metadata",
                "review_http",
                "offline_inspection",
                "lossless",
                "exact_citation",
                "draft_persistence_helper",
                "offline_selection",
                "custody_revocation_http",
                "binding_lifecycle",
                "content_access",
                "retention_identity",
                "registry_identity",
                "snapshot_access",
                "standalone_binding",
                "integrated_binding",
                "artifact_admission",
                "native_admission",
                "artifact_ledger_v2",
                "artifact_custody",
                "artifact_preview",
                "resolved_preview",
                "native_metadata",
                "native_http",
                "native_ack_http",
                "artifact_migration",
                "integrated_artifact",
                "integrated_export",
                "owner_role",
                "integrated_candidate_delivery",
                "artifact_sql",
                "preview_ack",
                "idempotency_clock",
                "http_boundary",
                "http_security",
                "authority",
                "review",
                "custody",
                "derived_retention",
            )
        )
    ]
    from core.malware_analysis.persistence import connect, load_migrations, verify_schema

    # Capture the actual canonicalization runtimes, never a DSN or account secret.
    # A runtime upgrade still requires historical-corpus requalification.
    fingerprint_verified = False
    try:
        with connect(os.environ["ANALYSIS_TEST_DSN"]) as connection:
            server_version, sql_unicode, session_timezone = connection.execute(
                "SELECT current_setting('server_version'),unicode_version(),current_setting('TimeZone')"
            ).fetchone()
            schema_version = verify_schema(connection)
        runtime_fingerprint = {
            "python": platform.python_version(),
            "python_unicode": unicodedata.unidata_version,
            "pydantic": version("pydantic"),
            "psycopg": version("psycopg"),
            "cryptography": version("cryptography"),
            "pyjwt": version("PyJWT"),
            "postgresql": server_version,
            "postgresql_unicode": sql_unicode,
            "postgresql_session_timezone": session_timezone,
            "schema_version": schema_version,
            "migration_checksums": {str(item.version): item.sha256 for item in load_migrations()},
            "unicode_parity_certified": False,
        }
        fingerprint_verified = True
    except Exception as error:
        # Still emit the failed test receipt when the fixture/runtime probe fails.
        # Exception text may contain connection details, so record only its type.
        runtime_fingerprint = {"probe_failed": True, "error_type": type(error).__name__}
    receipt = {
        "suite": "enterprise-foundation",
        "python": platform.python_version(),
        "runtime_fingerprint": runtime_fingerprint,
        "checks_run": result.testsRun,
        "failures": len(result.failures),
        "errors": len(result.errors),
        "skipped": [{"test": test.id(), "reason": reason} for test, reason in result.skipped],
        "required_skips": required_skips,
        "passed": result.wasSuccessful() and not required_skips and fingerprint_verified,
        "qualification_scope": "synthetic foundation with real fixture PostgreSQL",
        "release_certified": False,
        "vendor_calls": False,
        "sample_executed": False,
    }
    directory = ROOT / ".verification/malware-analysis"
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "foundation-results.json"
    path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps({"receipt": str(path), "passed": receipt["passed"], "checks": result.testsRun})
    )
    return 0 if receipt["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
