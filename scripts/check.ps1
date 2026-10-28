param(
    [switch]$SkipBackend,
    [switch]$SkipFrontend,
    [switch]$IncludeEnterpriseAnalysis,
    [switch]$IncludeOwnerFixtureQualification
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root "apps\backend"
$Frontend = Join-Path $Root "apps\frontend"
$Verification = Join-Path $Root ".verification"

function Write-Step([string]$Message) {
    Write-Host "[Reporter Pro Check] $Message" -ForegroundColor Cyan
}

if (-not $SkipBackend) {
    $VenvPython = Join-Path $Backend ".venv\Scripts\python.exe"
    $Python = if (Test-Path $VenvPython) { $VenvPython } else { "python" }
    Write-Step "Running Ruff static analysis and format check..."
    & $Python -m ruff check $Backend (Join-Path $Root "scripts") (Join-Path $Root "tests")
    if ($LASTEXITCODE -ne 0) {
        throw "Python static analysis failed with exit code $LASTEXITCODE."
    }
    & $Python -m ruff format --check $Backend (Join-Path $Root "scripts") (Join-Path $Root "tests")
    if ($LASTEXITCODE -ne 0) {
        throw "Python format check failed with exit code $LASTEXITCODE."
    }
    Write-Step "Checking Template Studio merge boundary..."
    & $Python (Join-Path $Root "scripts\check_template_studio_merge.py")
    if ($LASTEXITCODE -ne 0) {
        throw "Template Studio merge boundary failed with exit code $LASTEXITCODE."
    }
    $BaselineTestModules = @(
        "tests.test_api_import"
        "tests.test_api_integration"
        "tests.test_api_errors"
        "tests.test_dashboard_summary"
        "tests.test_data_quality"
        "tests.test_database_migrations"
        "tests.test_docx_field_updater"
        "tests.test_docx_golden"
        "tests.test_fast_cell_path"
        "tests.test_incident_validation"
        "tests.test_plugin_manager"
        "tests.test_performance_harness"
        "tests.test_prepared_template"
        "tests.test_preview_benchmark_summary"
        "tests.test_preview_artifacts"
        "tests.test_profile_renderer_benchmark"
        "tests.test_profile_renderer"
        "tests.test_report_jobs"
        "tests.test_report_generator"
        "tests.test_report_factual_recommendations_policy"
        "tests.test_report_presentation_tables.TablePresentationSpecTests"
        "tests.test_report_presentation_body.StandardBodyPresentationTests"
        "tests.test_report_template_facts.StaticTemplateFactsShapeTests"
        "tests.test_report_presentation_body_review"
        "tests.test_report_presentation_tables_review"
        "tests.test_report_integrity"
        "tests.test_report_snapshot"
        "tests.test_malware_analysis_identity_optional_imports"
        "tests.test_malware_analysis_contracts"
        "tests.test_malware_analysis_policy"
        "tests.test_malware_analysis_rights_constraints"
        "tests.test_malware_analysis_rights_constraints_review"
        "tests.test_malware_analysis_report_owner_runtime.OwnerRuntimePureBoundaryTests"
        "tests.test_malware_analysis_export_execution_binding"
        "tests.test_malware_analysis_export_phase.ExportPhasePureBoundaryTests"
        "tests.test_malware_analysis_export_artifact_metadata.ExportArtifactMetadataBoundaryTests"
        "tests.test_malware_analysis_export_source_history.ExportSourceHistoryBoundaryTests"
        "tests.test_malware_analysis_export_source_terms.ExportSourceTermsBoundaryTests"
        "tests.test_malware_analysis_export_binding_inputs.ExportBindingInputsBoundaryTests"
        "tests.test_malware_analysis_export_source_bytes.ExportSourceBytesBoundaryTests"
        "tests.test_malware_analysis_export_packet.ExportPacketBoundaryTests"
        "tests.test_malware_analysis_export_saved_pair.ExportSavedPairBoundaryTests"
        "tests.test_malware_analysis_export_claim.ExportClaimBoundaryTests"
        "tests.test_malware_analysis_export_claim_phase.ExportClaimPhaseBoundaryTests"
        "tests.test_malware_analysis_export_delivery.ExportDeliveryBoundaryTests"
        "tests.test_malware_analysis_export_attempt_store.ExportAttemptStoreBoundaryTests"
        "tests.test_malware_analysis_export_origin_object.StrictOriginObjectTests"
        "tests.test_malware_analysis_export_adoption_transfer.ExportAdoptionTransferBoundaryTests"
        "tests.test_malware_analysis_export_attempt_transfer.ExportAttemptTransferBoundaryTests"
        "tests.test_malware_analysis_export_receipt_pending.ExportReceiptPendingBoundaryTests"
        "tests.test_malware_analysis_export_local_receipt.ExportLocalReceiptBoundaryTests"
        "tests.test_malware_analysis_export_local_adoption.ExportLocalAdoptionBoundaryTests"
        "tests.test_malware_analysis_export_completion_deadline_sql.CompletionDeadlineSourceTests"
        "tests.test_malware_analysis_export_completion.ExportCompletionBoundaryTests"
        "tests.test_malware_analysis_export_adopted_completion.ExportAdoptedCompletionBoundaryTests"
        "tests.test_malware_analysis_export_completion_replay.ExportCompletionReplayBoundaryTests"
        "tests.test_malware_analysis_export_adopted_completion_replay.ExportAdoptedCompletionReplayBoundaryTests"
        "tests.test_malware_analysis_export_worker_discovery.ExportWorkerDiscoveryBoundaryTests"
        "tests.test_malware_analysis_export_worker.ExportWorkerBoundaryTests"
        "tests.test_malware_analysis_export_recovery.ExportRecoveryBoundaryTests"
        "tests.test_malware_analysis_context_edit_policy"
        "tests.test_malware_analysis_integrated_context.IntegratedContextCommandTests"
        "tests.test_malware_analysis_integrated_binding.IntegratedBindingCommandTests"
        "tests.test_malware_analysis_integrated_binding_v2"
        "tests.test_malware_analysis_integrated_binding_v2_sql.IntegratedBindingV2SqlSourceTests"
        "tests.test_malware_analysis_integrated_artifact_family.IntegratedArtifactRowFamilyPureTests"
        "tests.test_malware_analysis_integrated_artifact_family_review"
        "tests.test_malware_analysis_integrated_artifact_v2_sql.IntegratedArtifactV2SqlSourceTests"
        "tests.test_malware_analysis_integrated_artifact_v2_sql_review.IndependentExactArtifactSQLSourceReview"
        "tests.test_malware_analysis_integrated_binding_v2_service.IntegratedBindingV2ServicePureTests"
        "tests.test_malware_analysis_integrated_binding_v2_service_review.IntegratedBindingV2ServiceIndependentPureTests"
        "tests.test_malware_analysis_selected_payload_v2"
        "tests.test_malware_analysis_integrated_projection_v2"
        "tests.test_malware_analysis_integrated_preparation_v2"
        "tests.test_malware_analysis_integrated_owned_presentation_v2.IntegratedOwnedPresentationPureTests"
        "tests.test_malware_analysis_integrated_owned_presentation_v2_review"
        "tests.test_malware_analysis_integrated_generator_v2"
        "tests.test_malware_analysis_integrated_renderer_v2"
        "tests.test_malware_analysis_integrated_renderer_v2_review"
        "tests.test_malware_analysis_integrated_docx_profile_v2"
        "tests.test_malware_analysis_integrated_docx_profile_v2_review"
        "tests.test_malware_analysis_integrated_owned_layout_v2"
        "tests.test_malware_analysis_integrated_artifact_models_v2"
        "tests.test_malware_analysis_integrated_artifact_models_v2_review"
        "tests.test_malware_analysis_integrated_preview_ack_models_v2"
        "tests.test_malware_analysis_integrated_source_bytes.IntegratedSourceBytesPureTests"
        "tests.test_malware_analysis_integrated_source_bytes_review.IndependentSourceObservationPureReview"
        "tests.test_malware_analysis_integrated_blob_store_v2"
        "tests.test_malware_analysis_integrated_blob_store_v2_review"
        "tests.test_malware_analysis_integrated_registration_models_v2"
        "tests.test_malware_analysis_integrated_template_catalog_v2"
        "tests.test_malware_analysis_integrated_template_catalog_v2_review"
        "tests.test_malware_analysis_integrated_docx_archive_names_v2"
        "tests.test_malware_analysis_integrated_docx_archive_names_v2_review"
        "tests.test_malware_analysis_evidence"
        "tests.test_malware_analysis_envelope"
        "tests.test_malware_analysis_retention"
        "tests.test_malware_analysis_reporting"
        "tests.test_malware_analysis_docx_safety"
        "tests.test_malware_analysis_pack_admission"
        "tests.test_malware_analysis_native_preparation"
        "tests.test_malware_analysis_native_render"
        "tests.test_malware_analysis_artifact_store"
        "tests.test_malware_analysis_integrated_artifact_models"
        "tests.test_malware_analysis_integrated_artifact_models_review"
        "tests.test_malware_analysis_integrated_export_models"
        "tests.test_malware_analysis_integrated_exact_export_admission_models"
        "tests.test_malware_analysis_integrated_exact_export_models"
        "tests.test_malware_analysis_integrated_exact_export_ack"
        "tests.test_malware_analysis_integrated_export_models_review"
        "tests.test_malware_analysis_integrated_export_wire"
        "tests.test_malware_analysis_report_owner_schema_checkout"
        "tests.test_malware_analysis_integrated_artifact_store"
        "tests.test_malware_analysis_integrated_artifact_store_review"
        "tests.test_malware_analysis_native_store_durability_review"
        "tests.test_legacy_workspace_guard"
        "tests.test_legacy_workspace_guard_review"
        "tests.test_malware_analysis_pack_resolver"
        "tests.test_malware_analysis_preview_ack.PreviewAcknowledgementContractTests"
        "tests.test_malware_analysis_native_ack_protocol"
        "tests.test_malware_analysis_native_ack_protocol_v2"
        "tests.test_malware_analysis_integrated_projection"
        "tests.test_malware_analysis_integrated_projection_review"
        "tests.test_malware_analysis_integrated_generator"
        "tests.test_malware_analysis_integrated_renderer"
        "tests.test_malware_analysis_integrated_renderer_review"
        "tests.test_reviewed_generator_seam_gate"
        "tests.test_malware_analysis_review.ReviewCommandTests"
        "tests.test_malware_analysis_review_http_protocol"
        "tests.test_malware_analysis_offline_inspection_protocol"
        "tests.test_malware_analysis_observables"
        "tests.test_malware_analysis_offline_vt"
        "tests.test_malware_analysis_offline_vt_review"
        "tests.test_malware_analysis_lossless_successor"
        "tests.test_malware_analysis_lossless_binding"
        "tests.test_malware_analysis_lossless_binding_review"
        "tests.test_malware_analysis_lossless_projection"
        "tests.test_malware_analysis_lossless_projection_review"
        "tests.test_malware_analysis_exact_display"
        "tests.test_malware_analysis_exact_display_review"
        "tests.test_malware_analysis_lossless_pack"
        "tests.test_malware_analysis_lossless_pack_review"
        "tests.test_malware_analysis_native_preparation_v2"
        "tests.test_malware_analysis_native_preparation_v2_review"
        "tests.test_malware_analysis_native_render_v2"
        "tests.test_malware_analysis_native_render_v2_review"
        "tests.test_malware_analysis_artifact_identity_v2"
        "tests.test_malware_analysis_artifact_identity_v2_review"
        "tests.test_malware_analysis_pack_resolver_v2"
        "tests.test_malware_analysis_pack_resolver_v2_review"
        "tests.test_malware_analysis_preview_ack_v2"
        "tests.test_malware_analysis_preview_ack_v2_review"
        "tests.test_malware_analysis_artifact_custody_v2.NativeArtifactCustodyV2PureTests"
        "tests.test_malware_analysis_artifact_custody_v2_review.CustodyV2IndependentPureTests"
        "tests.test_malware_analysis_native_admission_v2.NativeAdmissionV2PureTests"
        "tests.test_malware_analysis_native_admission_v2_review"
        "tests.test_malware_analysis_lossless_native_sql.LosslessNativeMigrationTests"
        "tests.test_malware_analysis_lossless_binding_service.LosslessBindingServicePureTests"
        "tests.test_malware_analysis_lossless_binding_sql.LosslessBindingMigrationTests"
        "tests.test_malware_analysis_lossless_binding_service_review"
        "tests.test_malware_analysis_exact_citation_batch"
        "tests.test_malware_analysis_offline_selection_models"
        "tests.test_malware_analysis_offline_selection_builder"
        "tests.test_malware_analysis_offline_selection_http.SelectionRawASGITests"
        "tests.test_malware_analysis_offline_selection_http.SelectionFactoryTests"
        "tests.test_malware_analysis_offline_selection_protocol"
        "tests.test_malware_analysis_offline_selection_protocol_review"
        "tests.test_malware_analysis_lossless_boundary_contracts"
        "tests.test_malware_analysis_lossless_independent.LosslessIndependentTests"
        "tests.test_rule_engine"
        "tests.test_rule_engine_pinned_pack"
        "tests.test_report_display_values"
        "tests.test_runtime_lifecycle"
        "tests.test_scheduled_backup"
        "tests.test_system_health"
        "tests.test_soak_harness"
        "tests.test_synthetic_template_pilot"
        "tests.test_template_categories"
        "tests.test_template_blueprint"
        "tests.test_template_mapping_workspace"
        "tests.test_template_library"
        "tests.test_template_editor_drafts"
        "tests.test_template_pack_catalog"
        "tests.test_template_pack_fuzz_harness"
        "tests.test_template_pilot"
        "tests.test_template_pilot_matrix"
        "tests.test_template_pilot_preflight"
        "tests.test_template_pack_preview"
        "tests.test_template_pack_publish"
        "tests.test_template_pack_validation"
        "tests.test_template_packs"
        "tests.test_template_pack_runtime"
        "tests.test_template_studio_prototype"
        "tests.test_template_studio_workbench_v2"
        "tests.test_template_workspace_retention"
        "tests.test_template_workspace_transfer"
        "tests.test_compact_prototype_integration"
        "tests.test_clean_source_validator"
        "tests.test_template_schema"
        "tests.test_template_studio_documentation"
        "tests.test_template_studio_merge_gate"
        "tests.test_threat_intelligence"
        "tests.test_tracking_import"
        "tests.test_upload_limits"
        "tests.test_workspace_backup"
    )
    $EnterpriseTestModules = @(
        "tests.test_malware_analysis_native_http_v2"
        "tests.test_malware_analysis_artifact_custody_v2_full_sources"
        "tests.test_malware_analysis_artifact_custody_v2.NativeArtifactCustodyV2SqlBoundaryTests"
        "tests.test_malware_analysis_artifact_custody_v2.NativeArtifactCustodyV2PostgresTests"
        "tests.test_malware_analysis_artifact_custody_v2_review.CustodyV2IndependentPostgresTests"
        "tests.test_malware_analysis_native_admission_v2.NativeAdmissionV2PostgresTests"
        "tests.test_malware_analysis_native_admission_v2_security"
        "tests.test_malware_analysis_lossless_native_sql.LosslessNativeSqlPostgresTests"
        "tests.test_malware_analysis_lossless_native_sql.LosslessNativeLegacySqlPostgresTests"
        "tests.test_malware_analysis_lossless_native_sql_review"
        "tests.test_malware_analysis_artifact_ledger_v2"
        "tests.test_malware_analysis_lossless_binding_service.LosslessBindingServicePostgresTests"
        "tests.test_malware_analysis_lossless_binding_sql.LosslessBindingSqlPostgresTests"
        "tests.test_malware_analysis_lossless_binding_sql_review"
        "tests.test_malware_analysis_lossless_binding_revocation"
        "tests.test_malware_analysis_lossless_snapshot_access"
        "tests.test_malware_analysis_exact_citation_batch_review"
        "tests.test_malware_analysis_exact_citation_fallback"
        "tests.test_malware_analysis_offline_selection"
        "tests.test_malware_analysis_offline_selection_review"
        "tests.test_malware_analysis_offline_selection_http.SelectionHTTPPostgresTests"
        "tests.test_malware_analysis_draft_persistence_helper"
        "tests.test_malware_analysis_lossless_review"
        "tests.test_malware_analysis_lossless_independent.LosslessIndependentPostgresTests"
        "tests.test_malware_analysis_offline_inspection"
        "tests.test_malware_analysis_offline_inspection_review"
        "tests.test_malware_analysis_review_http"
        "tests.test_malware_analysis_custody_revocation_http"
        "tests.test_malware_analysis_review.ReviewClockFixturePostgresTests"
        "tests.test_malware_analysis_integrated_context.IntegratedContextPostgresTests"
        "tests.test_malware_analysis_integrated_context_migration"
        "tests.test_malware_analysis_integrated_context_sql"
        "tests.test_malware_analysis_integrated_context_review"
        "tests.test_malware_analysis_integrated_binding.IntegratedBindingPostgresTests"
        "tests.test_malware_analysis_integrated_binding_v2_sql.IntegratedBindingV2SqlPostgresTests"
        "tests.test_malware_analysis_integrated_artifact_family.IntegratedArtifactRowFamilyPostgresTests"
        "tests.test_report_presentation_tables.TablePresentationActualTemplateTests"
        "tests.test_report_presentation_body.StandardBodyActualTemplateTests"
        "tests.test_report_template_facts.StaticTemplateFactsActualSourceTests"
        "tests.test_report_template_facts_review"
        "tests.test_report_template_trim"
        "tests.test_report_static_story_mutation"
        "tests.test_report_baseline_ledger"
        "tests.test_malware_analysis_integrated_complete_presentation_v2"
        "tests.test_malware_analysis_integrated_complete_renderer_v2"
        "tests.test_malware_analysis_integrated_complete_verifier_v2"
        "tests.test_malware_analysis_integrated_render_context"
        "tests.test_malware_analysis_integrated_render_context_models"
        "tests.test_malware_analysis_integrated_exact_staging"
        "tests.test_malware_analysis_integrated_exact_custody"
        "tests.test_malware_analysis_integrated_saved_exact"
        "tests.test_malware_analysis_integrated_exact_custody_recovery_review"
        "tests.test_malware_analysis_integrated_preview_ack_row_v2"
        "tests.test_malware_analysis_integrated_exact_delivery"
        "tests.test_malware_analysis_integrated_exact_delivery_review"
        "tests.test_malware_analysis_integrated_exact_protocol"
        "tests.test_malware_analysis_integrated_http_configuration"
        "tests.test_malware_analysis_integrated_exact_http_security"
        "tests.test_malware_analysis_integrated_exact_http"
        "tests.test_malware_analysis_integrated_candidate_pair_store"
        "tests.test_malware_analysis_render_context_sql"
        "tests.test_report_installed_template_facts"
        "tests.test_report_consumer_release"
        "tests.test_malware_analysis_integrated_exact_configuration"
        "tests.test_malware_analysis_integrated_exact_admission"
        "tests.test_report_baseline_ledger_review"
        "tests.test_report_static_story_mutation_review"
        "tests.test_malware_analysis_integrated_owned_presentation_v2.IntegratedOwnedPresentationParityTests"
        "tests.test_malware_analysis_integrated_source_bytes.IntegratedSourceBytesPostgresTests"
        "tests.test_malware_analysis_integrated_source_bytes_review.IndependentSourceObservationPostgresReview"
        "tests.test_malware_analysis_integrated_binding_v2_sql_review"
        "tests.test_malware_analysis_integrated_artifact_v2_sql.IntegratedArtifactV2SqlPostgresTests"
        "tests.test_malware_analysis_integrated_artifact_v2_sql_review.IndependentExactArtifactSQLPostgresReview"
        "tests.test_malware_analysis_integrated_artifact_v2_sql_review.IndependentExactArtifactGenuineGraphReview"
        "tests.test_malware_analysis_integrated_binding_v2_service.IntegratedBindingV2ServicePostgresTests"
        "tests.test_malware_analysis_integrated_binding_v2_service_review.IntegratedBindingV2ServiceIndependentPostgresTests"
        "tests.test_malware_analysis_integrated_binding_v2_full_sources"
        "tests.test_malware_analysis_integrated_actual_templates_v2"
        "tests.test_malware_analysis_integrated_binding_review"
        "tests.test_malware_analysis_integrated_admission"
        "tests.test_malware_analysis_integrated_admission_review"
        "tests.test_malware_analysis_integrated_artifact_sql"
        "tests.test_malware_analysis_integrated_artifact_sql_review"
        "tests.test_malware_analysis_integrated_artifact_ledger"
        "tests.test_malware_analysis_integrated_artifact_ledger_review"
        "tests.test_malware_analysis_integrated_artifact_access"
        "tests.test_malware_analysis_integrated_artifact_access_review"
        "tests.test_malware_analysis_integrated_candidate_delivery"
        "tests.test_malware_analysis_integrated_candidate_delivery_review"
        "tests.test_malware_analysis_integrated_artifact_custody"
        "tests.test_malware_analysis_integrated_artifact_custody_review"
        "tests.test_malware_analysis_integrated_artifact_migration"
        "tests.test_malware_analysis_artifact_admission"
        "tests.test_malware_analysis_artifact_custody"
        "tests.test_malware_analysis_artifact_preview"
        "tests.test_malware_analysis_resolved_preview"
        "tests.test_malware_analysis_native_preview_protocol"
        "tests.test_malware_analysis_native_response"
        "tests.test_malware_analysis_native_http_security"
        "tests.test_malware_analysis_native_http_routes"
        "tests.test_malware_analysis_native_metadata"
        "tests.test_malware_analysis_native_http"
        "tests.test_malware_analysis_native_http_delivery"
        "tests.test_malware_analysis_artifact_migration"
        "tests.test_malware_analysis_artifact_sql"
        "tests.test_malware_analysis_preview_ack.PreviewAcknowledgementPostgresTests"
        "tests.test_malware_analysis_preview_ack_migration"
        "tests.test_malware_analysis_preview_ack_sql"
        "tests.test_malware_analysis_preview_ack_races"
        "tests.test_malware_analysis_preview_ack_completion"
        "tests.test_malware_analysis_preview_ack_delivery"
        "tests.test_malware_analysis_native_ack_http_review"
        "tests.test_malware_analysis_native_ack_http"
        "tests.test_malware_analysis_native_ack_http_routes"
        "tests.test_malware_analysis_integrated_exact_export_admission"
        "tests.test_malware_analysis_integrated_exact_export_admission_review"
        "tests.test_malware_analysis_integrated_exact_export_access"
        "tests.test_malware_analysis_export_completion_deadline_sql"
        "tests.test_malware_analysis_export_completion_deadline_migration"
        "tests.test_malware_analysis_export_session_mapping_sql"
        "tests.test_malware_analysis_export_session_mapping_sql_review"
        "tests.test_malware_analysis_export_session_configuration_sql"
        "tests.test_malware_analysis_export_session_configuration_login"
        "tests.test_malware_analysis_export_session_configuration_completion"
        "tests.test_malware_analysis_integrated_exact_export_sql"
        "tests.test_malware_analysis_integrated_exact_export_sql_review"
        "tests.test_malware_analysis_integrated_exact_export_receipt_sql"
        "tests.test_malware_analysis_integrated_export_sql"
        "tests.test_malware_analysis_integrated_export_sql_review"
        "tests.test_malware_analysis_integrated_export_migration"
        "tests.test_malware_analysis_integrated_export_migration_review"
        "tests.test_malware_analysis_integrated_export_authorization"
        "tests.test_malware_analysis_integrated_export_authorization_review"
        "tests.test_malware_analysis_owner_role"
        "tests.test_malware_analysis_owner_role_review"
        "tests.test_malware_analysis_integrated_export_admission"
        "tests.test_malware_analysis_integrated_export_admission_review"
    )

    if ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT) {
        # These suites prove OS-specific behavior and must run on qualified NTFS.
        # Keep them out of Linux foundation/desktop profiles where they are skipped.
        $BaselineTestModules += @(
            "tests.test_malware_analysis_report_owner_lock"
            "tests.test_malware_analysis_report_owner_lock_review"
            "tests.test_malware_analysis_report_owner_history_exact"
            "tests.test_malware_analysis_report_owner_history"
            "tests.test_malware_analysis_report_owner_history_review"
            "tests.test_malware_analysis_owner_platform_windows"
            "tests.test_malware_analysis_owner_platform_windows_review"
            "tests.test_malware_analysis_owner_platform_security_review"
            "tests.test_malware_analysis_report_owner_runtime_review.OwnerRuntimeIndependentLocalTests"
            "tests.test_malware_analysis_export_attempt_store.ExportAttemptStoreWindowsTests"
            "tests.test_malware_analysis_report_owner_service_entry"
            "tests.test_malware_analysis_owner_deployment_plan"
            "tests.test_malware_analysis_owner_deployment_plan_review"
            "tests.test_malware_analysis_owner_deployment_plan_entry"
            "tests.test_malware_analysis_owner_credential_canary"
            "tests.test_malware_analysis_owner_credential_canary_entry"
            "tests.test_malware_analysis_owner_credential_canary_cleanup"
            "tests.test_malware_analysis_owner_credential_canary_review"
            "tests.test_malware_analysis_owner_canary_observation"
            "tests.test_malware_analysis_owner_canary_observation_review"
            "tests.test_malware_analysis_owner_fixture_bundle_entry.FixtureBundleEntryTests"
            "tests.test_malware_analysis_owner_fixture_ledger"
            "tests.test_malware_analysis_owner_fixture_ledger_review"
            "tests.test_malware_analysis_owner_fixture_installer"
            "tests.test_malware_analysis_owner_fixture_installer_review"
            "tests.test_malware_analysis_owner_fixture_installer_entry"
        )
        $EnterpriseTestModules += @(
            "tests.test_malware_analysis_report_owner_read_barrier"
            "tests.test_malware_analysis_export_execution_observation"
            "tests.test_malware_analysis_export_phase.ExportPhasePolicyPostgresTests"
            "tests.test_malware_analysis_export_artifact_metadata.ExportArtifactMetadataPostgresTests"
            "tests.test_malware_analysis_export_source_history.ExportSourceHistoryPostgresTests"
            "tests.test_malware_analysis_export_source_terms.ExportSourceTermsPostgresTests"
            "tests.test_malware_analysis_export_binding_inputs.ExportBindingInputsPostgresTests"
            "tests.test_malware_analysis_export_source_bytes.ExportSourceBytesPostgresTests"
            "tests.test_malware_analysis_export_packet.ExportPacketPostgresTests"
            "tests.test_malware_analysis_export_saved_pair.ExportSavedPairPostgresTests"
            "tests.test_malware_analysis_export_claim.ExportClaimPostgresTests"
            "tests.test_malware_analysis_export_claim_phase.ExportClaimPhasePostgresTests"
            "tests.test_malware_analysis_export_delivery.ExportDeliveryPostgresTests"
            "tests.test_malware_analysis_export_attempt_transfer.ExportAttemptRegistrationPostgresTests"
            "tests.test_malware_analysis_export_adoption_transfer.ExportAdoptionOriginPostgresTests"
            "tests.test_malware_analysis_export_receipt_pending.ExportReceiptPendingPostgresTests"
            "tests.test_malware_analysis_export_local_receipt.ExportLocalReceiptPostgresTests"
            "tests.test_malware_analysis_export_local_adoption.ExportLocalAdoptionPostgresTests"
            "tests.test_malware_analysis_export_completion.ExportCompletionPostgresTests"
            "tests.test_malware_analysis_export_adopted_completion.ExportAdoptedCompletionPostgresTests"
            "tests.test_malware_analysis_export_completion_replay.ExportCompletionReplayPostgresTests"
            "tests.test_malware_analysis_export_adopted_completion_replay.ExportAdoptedCompletionReplayPostgresTests"
            "tests.test_malware_analysis_export_worker_discovery.ExportWorkerDiscoveryPostgresTests"
            "tests.test_malware_analysis_export_worker.ExportWorkerResumePostgresTests"
            "tests.test_malware_analysis_export_recovery.ExportRecoveryPostgresTests"
            "tests.test_malware_analysis_report_owner_runtime.OwnerRuntimeLeaseProtocolTests"
            "tests.test_malware_analysis_report_owner_runtime_review.OwnerRuntimeIndependentFactoryTests"
            "tests.test_malware_analysis_report_owner_service"
            "tests.test_malware_analysis_report_owner_service_review"
        )
    }

    $SelectedTestModules = $BaselineTestModules
    if ($IncludeEnterpriseAnalysis) {
        if ([string]::IsNullOrWhiteSpace($env:ANALYSIS_TEST_DSN) -or $env:ANALYSIS_TEST_DB_ACK -cne "fixture-only") {
            throw "Enterprise analysis checks require ANALYSIS_TEST_DSN and ANALYSIS_TEST_DB_ACK=fixture-only."
        }
        & $Python -c "import psycopg, jwt, cryptography"
        if ($LASTEXITCODE -ne 0) {
            throw "Install the hashed development and enterprise dependency locks before enterprise checks."
        }
        $SelectedTestModules += $EnterpriseTestModules
    }
    $OwnerFixtureTestModules = @(
        "tests.test_malware_analysis_owner_fixture_bundle"
        "tests.test_malware_analysis_owner_fixture_bundle_review"
        "tests.test_malware_analysis_owner_fixture_bundle_entry.FixtureBundleEntryPositiveTests"
    )
    if ($IncludeOwnerFixtureQualification) {
        if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
            throw "Owner fixture qualification requires Windows."
        }
        if ([string]::IsNullOrWhiteSpace($env:OWNER_BUNDLE_TEST_ROOT) -or
            $env:OWNER_BUNDLE_TEST_ROOT -cnotmatch '^C:\\ReporterBundleQualification-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
            -not (Test-Path -LiteralPath $env:OWNER_BUNDLE_TEST_ROOT -PathType Container)) {
            throw "Owner fixture qualification requires an existing explicit C:\ReporterBundleQualification-UUID synthetic root."
        }
        $FixtureRootItem = Get-Item -LiteralPath $env:OWNER_BUNDLE_TEST_ROOT -Force
        if (($FixtureRootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Owner fixture qualification rejects a linked fixture root."
        }
        $SelectedTestModules += $OwnerFixtureTestModules
    }
    if ($IncludeEnterpriseAnalysis -or $IncludeOwnerFixtureQualification) {
        Write-Step "Running selected qualification suites; every skip fails qualification..."
        $QualificationTestRunner = @'
import sys
import unittest
suite = unittest.defaultTestLoader.loadTestsFromNames(sys.argv[1:])
result = unittest.TextTestRunner(verbosity=2).run(suite)
if result.skipped:
    print("Qualification rejects skipped tests.", file=sys.stderr)
raise SystemExit(0 if result.wasSuccessful() and not result.skipped else 1)
'@
        & $Python -c $QualificationTestRunner @SelectedTestModules
    } else {
        Write-Step "Running desktop/offline regression suite; extra qualifications require explicit switches..."
        & $Python -m unittest -v @SelectedTestModules
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Backend checks failed with exit code $LASTEXITCODE."
    }
}

if (-not $SkipFrontend) {
    $Npm = if (Get-Command "npm.cmd" -ErrorAction SilentlyContinue) { "npm.cmd" } else { "npm" }
    $FrontendOutput = Join-Path $Verification "frontend-dist"
    try {
        Push-Location $Frontend
        Write-Step "Running frontend static analysis..."
        & $Npm run lint
        if ($LASTEXITCODE -ne 0) {
            throw "Frontend lint failed with exit code $LASTEXITCODE."
        }
        & $Npm run format:check
        if ($LASTEXITCODE -ne 0) {
            throw "Frontend format check failed with exit code $LASTEXITCODE."
        }
        Write-Step "Running frontend component tests..."
        & $Npm test
        if ($LASTEXITCODE -ne 0) {
            throw "Frontend tests failed with exit code $LASTEXITCODE."
        }
        Write-Step "Building frontend into an isolated verification directory..."
        & $Npm run build -- --outDir $FrontendOutput --emptyOutDir
        if ($LASTEXITCODE -ne 0) {
            throw "Frontend checks failed with exit code $LASTEXITCODE."
        }
    } finally {
        Pop-Location
        if (Test-Path -LiteralPath $Verification) {
            $ResolvedRoot = [System.IO.Path]::GetFullPath($Root)
            $ResolvedVerification = [System.IO.Path]::GetFullPath($Verification)
            if (-not $ResolvedVerification.StartsWith($ResolvedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "Refusing to clean unsafe verification path: $ResolvedVerification"
            }
            Remove-Item -LiteralPath $Verification -Recurse -Force
        }
    }
}

Write-Host ""
Write-Host "All requested checks passed." -ForegroundColor Green
