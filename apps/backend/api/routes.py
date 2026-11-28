"""FastAPI routes — toan bo REST API endpoints cho Reporter Pro."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time
import uuid
from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from core.column_mapper import auto_detect_mapping
from core.config import (
    APP_NAME,
    APP_VERSION,
    allow_custom_runtime_paths,
    job_memory_limit_mib,
    job_resource_poll_seconds,
    job_timeout_seconds,
    max_import_bytes,
    max_report_rows,
    performance_metrics_enabled,
    preview_artifact_cache_bytes,
    preview_artifact_cache_entries,
    preview_artifact_ttl_seconds,
    preview_cache_enabled,
    preview_jobs_enabled,
    template_packs_enabled,
    unified_report_scheduler_enabled,
    word_field_update_timeout_seconds,
)
from core.data_quality import assess_rows
from core.database import file_sha256, get_db, legacy_database_path
from core.docx_field_updater import FieldUpdateResult, refresh_docx_fields
from core.gui_state import build_payload_from_rows, normalized_payload_to_rows, summarize_rows
from core.incident_validation import assess_incident_metadata
from core.input_parser import normalize_payload, parse_input
from core.input_preprocessor import DEFAULT_SECTION, parse_delimited_text
from core.legacy_workspace_guard import require_legacy_installation
from core.performance_metrics import PerformanceMetrics, emit_performance_metrics
from core.preview_artifacts import (
    ArtifactCorrupt,
    ArtifactExpired,
    ArtifactStale,
    PreviewArtifactError,
    PreviewArtifactRegistry,
)
from core.report_generator import (
    generate_report,
    render_preview_text,
    save_report,
    warm_prepared_template_safely,
)
from core.report_integrity import verify_report_document
from core.report_jobs import JobCancelled, ReportJob, ReportJobManager
from core.report_orchestrator import ReportOrchestrator
from core.report_snapshot import AcceptedReportSnapshot, PreparedReportSnapshot
from core.rule_engine import (
    assess_asset,
    evaluate_asset,
    evaluate_payload,
    find_rule_conflicts,
    load_rule_pack,
    validate_rule,
)
from core.runtime_lifecycle import runtime_lifecycle
from core.template_analyzer import (
    MAX_TEMPLATE_SIZE,
    analyze_template,
    sanitize_filename,
    validate_docx_bytes,
)
from core.template_editor_drafts import EditorDraftConflict
from core.template_mapping_workspace import (
    WORKSPACE_CURSOR_MAX_LENGTH,
    WORKSPACE_LIST_DEFAULT_LIMIT,
    WORKSPACE_LIST_MAX_LIMIT,
    WORKSPACE_QUERY_MAX_LENGTH,
    TemplateMappingRevisionConflict,
    TemplateMappingWorkspaceError,
    TemplateMappingWorkspaceIndexChanged,
    TemplateStudioService,
)
from core.template_normalization import normalize_template_source, structure_blocks
from core.template_pack import MAX_PACK_SIZE, TemplatePackError, inspect_template_pack
from core.template_pack_catalog import (
    TemplatePackCatalog,
    TemplatePackCatalogError,
    TemplatePackCatalogRevisionConflict,
)
from core.template_pack_publish import (
    TemplatePackPublishConflict,
    TemplatePackPublishError,
    TemplatePackPublishService,
)
from core.template_pack_runtime import (
    PACK_PREFIX,
    build_published_document,
    prepare_profile_payload,
    published_templates,
    resolve_pack,
)
from core.template_profile_analyzer import analyze_profile_template
from core.template_schema import compare_template_analysis
from core.template_workspace_retention import (
    MAX_RETENTION_DAYS,
    MIN_RETENTION_DAYS,
    TemplateWorkspaceRetention,
    TemplateWorkspaceRetentionError,
)
from core.template_workspace_transfer import (
    MAX_DRAFT_ARCHIVE_SIZE,
    TemplateWorkspaceTransferError,
    export_template_workspace,
    inspect_template_workspace_archive,
)
from core.workspace_backup import (
    MAX_BACKUP_BYTES,
    WorkspaceBackupError,
    create_workspace_backup,
    inspect_workspace_backup,
    restore_workspace_backup,
)
from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from api.models import (
    ColumnPreviewRequest,
    ColumnPreviewResponse,
    DataQualitySummary,
    DetectionRuleRequest,
    EvaluateRuleRequest,
    GenerateRequest,
    ImportFileRequest,
    ImportRulesRequest,
    NormalizeRawRequest,
    PreviewDocxRequest,
    PreviewRequest,
    ReportType,
    SaveAsTemplateRequest,
    SavePresetRequest,
    SheetSelectRequest,
    TemplatePackBaselineApprovalRequest,
    TemplatePackInspectRequest,
    TemplatePackInstallRequest,
    TemplatePackPublishRequest,
    TemplatePackRecoveryRequest,
    TemplatePackSelectRequest,
    TemplatePackValidationRequest,
    TemplateProfileAnalyzeRequest,
    TemplateVersionRequest,
    TemplateWorkspaceArchiveRequest,
    TemplateWorkspaceCloneRequest,
    TemplateWorkspaceCreateRequest,
    TemplateWorkspaceImportRequest,
    TemplateWorkspaceMappingRequest,
    TemplateWorkspaceRenameRequest,
    TemplateWorkspaceRetentionApplyRequest,
    TemplateWorkspaceRevisionRequest,
    UpdateTemplateRequest,
    UploadTemplateRequest,
    ValidateIncidentRequest,
    ValidateRowsRequest,
    ValidateRowsResponse,
    ValidationIssue,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", PROJECT_ROOT))
DEFAULT_PLUGINS_DIR = BUNDLE_ROOT / "plugins"
SAMPLES_DIR = BUNDLE_ROOT / "samples"
TEMPLATES_DIR = BUNDLE_ROOT / "templates"
GENERATED_REPORTS_DIR = BUNDLE_ROOT / "data" / "generated"

# Also protect direct router assembly before preview cache startup_sweep runs.
require_legacy_installation(
    legacy_database_path(), project_root=PROJECT_ROOT, bundle_root=BUNDLE_ROOT
)

router = APIRouter(prefix="/api")


class TemplatePlacement(BaseModel):
    semantic: str = Field(max_length=128)
    blockIndex: int = Field(ge=0)
    mode: str = Field(pattern="^(after|replace)$")


class TemplateNormalizeRequest(BaseModel):
    expectedRevision: int = Field(ge=1)
    placements: list[TemplatePlacement] = Field(min_length=1, max_length=100)


@router.get("/template-packs/workspaces/{workspace_id}/structure")
async def template_workspace_structure(workspace_id: str):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Studio đang tắt.")
    try:
        workspace = _template_studio.get(workspace_id)
        return {
            "revision": workspace["revision"],
            "blocks": structure_blocks(
                _template_studio.source_bytes(workspace_id), workspace["reportType"]
            ),
        }
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/template-packs/workspaces/{workspace_id}/normalize", status_code=201)
async def normalize_template_workspace(workspace_id: str, req: TemplateNormalizeRequest):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Studio đang tắt.")
    try:
        workspace = _template_studio.get(workspace_id)
        if workspace["revision"] != req.expectedRevision:
            raise HTTPException(409, "Workspace đã thay đổi. Hãy tải lại cấu trúc.")
        normalized = normalize_template_source(
            _template_studio.source_bytes(workspace_id),
            workspace["reportType"],
            [item.model_dump() for item in req.placements],
        )
        return _template_studio.create(
            normalized,
            report_type=workspace["reportType"],
            profile_id=workspace["profileId"][:100] + "-normalized-" + uuid.uuid4().hex[:8],
            display_name=workspace["displayName"][:180] + " (chuẩn hóa)",
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


# Store last generated report path for save-as-template
_last_generated: dict[str, Path] = {}
_report_jobs = ReportJobManager(
    max_workers=1,
    max_pending=2,
    memory_limit_mib=job_memory_limit_mib(),
    timeout_seconds=job_timeout_seconds(),
    resource_poll_seconds=job_resource_poll_seconds(),
)
_report_orchestrator = ReportOrchestrator()
_preview_artifacts = PreviewArtifactRegistry(
    PROJECT_ROOT / "data" / "cache" / "previews",
    ttl_seconds=preview_artifact_ttl_seconds(),
    max_artifacts=preview_artifact_cache_entries(),
    max_bytes=preview_artifact_cache_bytes(),
)
_template_studio = TemplateStudioService(PROJECT_ROOT / "data" / "template_studio")
_template_pack_catalog = TemplatePackCatalog(PROJECT_ROOT / "data" / "template_studio" / "catalog")
_template_pack_publisher = TemplatePackPublishService(
    PROJECT_ROOT / "data" / "template_studio" / "validation",
    _template_studio,
    _template_pack_catalog,
)
_template_workspace_retention = TemplateWorkspaceRetention(_template_studio)
_REPORT_TYPES = {item.value for item in ReportType}
_PERFORMANCE_FEATURE_FLAGS = (
    "AUTO_REPORT_PERF_METRICS",
    "AUTO_REPORT_COMPACT_PROTOTYPE",
    "AUTO_REPORT_PREPARED_TEMPLATE",
    "AUTO_REPORT_FAST_CELL",
    "AUTO_REPORT_UNIFIED_SCHEDULER",
    "AUTO_REPORT_PREVIEW_JOBS",
    "AUTO_REPORT_PREVIEW_CACHE",
)
_TEMPLATE_WORKSPACE_SUMMARY_FIELDS = (
    "workspaceId",
    "profileId",
    "displayName",
    "version",
    "reportType",
    "status",
    "archived",
    "revision",
    "coveragePercent",
    "mappedCount",
    "requiredCount",
    "missingCount",
    "createdAt",
    "updatedAt",
)


def shutdown_report_scheduler(*, wait: bool = True) -> None:
    """Drain/cancel the bounded document scheduler during backend shutdown."""

    _report_jobs.shutdown(wait=wait)
    _preview_artifacts.shutdown()


class LauncherSessionRequest(BaseModel):
    launcher_id: str = Field(min_length=8, max_length=128, alias="launcherId")
    pid: int = Field(default=0, ge=0)
    instance_id: str = Field(min_length=16, max_length=128, alias="instanceId")
    workspace_fingerprint: str = Field(
        min_length=16,
        max_length=128,
        alias="workspaceFingerprint",
    )


class BrowserSessionRequest(BaseModel):
    session_id: str = Field(min_length=8, max_length=128, alias="sessionId")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _new_runtime_metrics(
    req: GenerateRequest | PreviewDocxRequest,
    *,
    operation: str,
) -> PerformanceMetrics | None:
    if not performance_metrics_enabled():
        return None
    rows = req.rows
    return PerformanceMetrics(
        metadata={
            "operation": operation,
            "reportType": req.report_type.value,
            "assetCount": len(rows),
            "serverCount": sum(1 for row in rows if row.get("type") == "server"),
            "clientCount": sum(1 for row in rows if row.get("type") == "client"),
            "cacheState": "runtime/no-prepared-cache",
            "auditMode": "runtime",
            "wordFieldUpdater": "requested",
            "featureFlags": {
                name: os.getenv(
                    name,
                    "1"
                    if name
                    in {
                        "AUTO_REPORT_PREPARED_TEMPLATE",
                        "AUTO_REPORT_FAST_CELL",
                        "AUTO_REPORT_UNIFIED_SCHEDULER",
                    }
                    else "0",
                )
                for name in _PERFORMANCE_FEATURE_FLAGS
            },
        }
    )


def _metric_phase(
    metrics: PerformanceMetrics | None,
    name: str,
    *,
    attributes: dict[str, Any] | None = None,
) -> Any:
    return metrics.phase(name, attributes=attributes) if metrics is not None else nullcontext()


def _record_queue_wait(
    metrics: PerformanceMetrics | None,
    queued_at_ns: int | None,
) -> None:
    if metrics is not None and queued_at_ns is not None:
        metrics.record(
            "queueWait",
            max(0, time.perf_counter_ns() - queued_at_ns) / 1_000_000,
        )


def _emit_runtime_metrics(
    metrics: PerformanceMetrics | None,
    *,
    outcome: str,
) -> None:
    """Metrics must never change the result of a report operation."""

    if metrics is None:
        return
    try:
        emit_performance_metrics(metrics, outcome=outcome)
    except Exception:
        pass


def _template_report_type(file_path: Path) -> str:
    try:
        relative = file_path.relative_to(TEMPLATES_DIR)
    except ValueError:
        return ReportType.FULL.value
    if len(relative.parts) > 1 and relative.parts[0] in _REPORT_TYPES:
        return relative.parts[0]
    return ReportType.FULL.value


def _metadata_with_custom_rules(metadata: dict[str, Any] | None) -> dict[str, Any]:
    """Snapshot active custom rules so preview and background jobs are reproducible."""
    result = dict(metadata or {})
    settings = dict(result.get("ruleSettings") or {})
    custom_rules = get_db().list_detection_rules()
    settings["customRules"] = custom_rules if isinstance(custom_rules, list) else []
    result["ruleSettings"] = settings
    return result


def _managed_template_path(value: str | Path) -> Path:
    """Resolve a database-backed template path inside the managed template root."""
    root = TEMPLATES_DIR.resolve()
    candidate = Path(value).expanduser().resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise HTTPException(409, "Template path is outside the managed directory.") from exc
    if candidate.suffix.lower() != ".docx":
        raise HTTPException(409, "Managed template must be a DOCX file.")
    return candidate


def _default_template_path(report_type: ReportType | str) -> str | None:
    report_type_value = (
        report_type.value if isinstance(report_type, ReportType) else str(report_type)
    )
    db = get_db()
    registered = db.get_default_template(report_type_value)
    if registered:
        try:
            registered_path = _managed_template_path(registered["file_path"])
            if registered_path.exists():
                return str(registered_path)
        except HTTPException:
            pass

    category_dir = TEMPLATES_DIR / report_type_value
    if category_dir.exists():
        candidates = sorted(
            path for path in category_dir.glob("*.docx") if not path.name.startswith("~")
        )
        if candidates:
            return str(candidates[0])

    fallback = TEMPLATES_DIR / "report_template.docx"
    return str(fallback) if fallback.exists() else None


def _load_plugins(plugins_dir: str | Path = "", disable: bool = False) -> list[Any]:
    if disable:
        return []
    try:
        from plugins.manager import load_plugins

        target = Path(str(plugins_dir or "")).expanduser()
        if str(target) in {"", "."}:
            target = DEFAULT_PLUGINS_DIR
        elif not allow_custom_runtime_paths():
            return []
        return load_plugins(target)
    except Exception:
        return []


def _apply_input_plugins(data: dict, plugins: list) -> dict:
    try:
        from plugins.manager import apply_input_plugins

        return apply_input_plugins(data, plugins)
    except Exception:
        return data


def _apply_document_plugins(document: Any, data: dict, plugins: list) -> Any:
    try:
        from plugins.manager import apply_document_plugins

        return apply_document_plugins(document, data, plugins)
    except Exception:
        return document


def _build_web_bundle(data: dict[str, Any]) -> dict[str, Any]:
    evaluated = evaluate_payload(data)
    rows = normalized_payload_to_rows(evaluated)
    counts = summarize_rows(rows)
    return {
        "payload": evaluated,
        "rows": rows,
        "counts": counts,
        "analysis": evaluated.get("metadata", {}).get("ruleEngine", {}),
        "previewText": render_preview_text(evaluated),
    }


def _decode_base64(content_base64: str, *, max_bytes: int | None = None) -> bytes:
    """Decode an upload with strict validation and an optional size ceiling."""
    payload = content_base64.strip()
    if "," in payload and ";base64" in payload:
        payload = payload.split(",", 1)[1]
    payload = re.sub(r"\s+", "", payload)
    if not payload:
        raise HTTPException(400, "Dữ liệu base64 trống hoặc không hợp lệ.")

    if max_bytes is not None:
        encoded_limit = ((max_bytes + 2) // 3) * 4
        if len(payload) > encoded_limit + 4:
            raise HTTPException(413, f"File vượt quá giới hạn {max_bytes // 1024 // 1024} MB.")

    try:
        decoded = base64.b64decode(payload, validate=True)
    except (ValueError, base64.binascii.Error) as exc:
        raise HTTPException(400, "Dữ liệu base64 không hợp lệ.") from exc

    if max_bytes is not None and len(decoded) > max_bytes:
        raise HTTPException(413, f"File vượt quá giới hạn {max_bytes // 1024 // 1024} MB.")
    return decoded


def _payload_from_rows(rows: list[dict], metadata: dict | None = None) -> dict:
    payload = build_payload_from_rows(rows)
    payload["metadata"] = metadata if isinstance(metadata, dict) else {}
    return normalize_payload(payload, source="web_rows")


def _accept_report_snapshot(
    req: GenerateRequest | PreviewDocxRequest,
    *,
    metrics: PerformanceMetrics | None = None,
) -> tuple[AcceptedReportSnapshot, list[Any]]:
    """Pin every mutable input before a report enters execution or a queue."""

    _assert_report_size(req.rows)
    if not req.rows:
        raise HTTPException(400, "Khong co du lieu de tao bao cao.")
    metadata = _metadata_with_custom_rules(req.metadata)
    with _metric_phase(metrics, "pluginLoad"):
        plugins = _load_plugins(req.plugins_dir, req.disable_plugins)
    from plugins.manager import plugin_manifest

    plugin_settings = metadata.get("pluginSettings", {})
    plugins_manifest = plugin_manifest(
        plugins,
        plugin_settings if isinstance(plugin_settings, dict) else {},
    )
    with _metric_phase(metrics, "templatePreparation"):
        template_path = req.template_path or _default_template_path(req.report_type)
        if template_path and str(template_path).startswith(PACK_PREFIX):
            if not template_packs_enabled():
                raise HTTPException(409, "Template Studio đang tắt. Hãy chọn template mặc định.")
            if plugins:
                raise HTTPException(422, "Hãy tắt plugin khi sử dụng Template Pack đã kiểm duyệt.")
            try:
                pack_bytes, inspection = resolve_pack(
                    _template_pack_catalog, template_path, req.report_type.value
                )
            except (ValueError, OSError) as exc:
                raise HTTPException(
                    422, "Template Pack không hợp lệ, không đúng loại report hoặc đã thay đổi."
                ) from exc
            return AcceptedReportSnapshot.create(
                rows=req.rows,
                metadata=metadata,
                title=req.title,
                organization=req.organization,
                assessment_date=req.assessment_date,
                report_type=req.report_type.value,
                template_bytes=inspection.template_bytes,
                template_key=f"{template_path}:{hashlib.sha256(pack_bytes).hexdigest()}",
                template_source_path="",
                plugin_manifest=plugins_manifest,
                plugins_dir=req.plugins_dir,
                disable_plugins=req.disable_plugins,
            ), plugins
        _assert_template_compatible(template_path)
        template_bytes = (
            Path(template_path).read_bytes()
            if template_path and Path(template_path).is_file()
            else b""
        )
        template_record = (
            get_db().get_template_by_path(str(Path(template_path))) if template_path else None
        )
        template_key = (
            f"template:{template_record.get('id', '')}:{template_record.get('file_hash', '')}"
            if template_record
            else str(Path(template_path).resolve())
            if template_path
            else ""
        )
    snapshot = AcceptedReportSnapshot.create(
        rows=req.rows,
        metadata=metadata,
        title=req.title,
        organization=req.organization,
        assessment_date=req.assessment_date,
        report_type=req.report_type.value,
        template_bytes=template_bytes,
        template_key=template_key,
        template_source_path=str(Path(template_path).resolve()) if template_path else "",
        plugin_manifest=plugins_manifest,
        plugins_dir=req.plugins_dir,
        disable_plugins=req.disable_plugins,
    )
    if metrics is not None:
        metrics.update_metadata(
            {
                "pluginCount": len(plugins),
                "templateHash": snapshot.template_hash,
            }
        )
    return snapshot, plugins


def _validate_and_normalize_snapshot(
    rows: list[dict[str, Any]],
    metadata: dict[str, Any],
    report_type: str,
) -> tuple[dict[str, Any], dict[str, Any], list[Any]]:
    quality = assess_rows(rows)
    if not quality["valid"]:
        raise HTTPException(
            422,
            {
                "message": "Dữ liệu còn lỗi nghiêm trọng. Hãy sửa trước khi tạo báo cáo.",
                "quality": quality,
            },
        )
    effective_metadata = {**metadata, "dataQuality": quality["summary"]}
    if report_type == ReportType.INCIDENT_RESPONSE.value:
        incident_quality = assess_incident_metadata(effective_metadata)
        if not incident_quality["valid"]:
            raise HTTPException(
                422,
                {
                    "message": "Thông tin Incident Response còn lỗi nghiêm trọng.",
                    "incidentQuality": incident_quality,
                },
            )
        effective_metadata["incidentQuality"] = incident_quality["summary"]
    warnings = [
        issue for issue in quality.get("issues", []) if str(issue.get("level", "")) == "warning"
    ]
    return _payload_from_rows(rows, effective_metadata), quality, warnings


def _orchestrate_report_document(
    accepted: AcceptedReportSnapshot,
    plugins: list[Any],
    *,
    metrics: PerformanceMetrics | None,
    check_cancelled: Any | None = None,
    on_build_progress: Any | None = None,
) -> Any:
    def apply_input(payload: dict[str, Any], active_plugins: list[Any]) -> dict[str, Any]:
        with _metric_phase(metrics, "pluginInput", attributes={"count": len(active_plugins)}):
            if accepted.template_key.startswith(PACK_PREFIX):
                return prepare_profile_payload(payload, accepted.report_type)
            return _apply_input_plugins(payload, active_plugins)

    with _metric_phase(metrics, "snapshotValidation"):
        prepared = _report_orchestrator.prepare(
            accepted,
            plugins=plugins,
            validate_and_normalize=_validate_and_normalize_snapshot,
            apply_input_plugins=apply_input,
        )

    if accepted.template_key.startswith(PACK_PREFIX):
        if not template_packs_enabled():
            raise HTTPException(
                409, "Template Studio đã tắt; job Template Pack không thể tiếp tục."
            )
        return build_published_document(
            _template_pack_catalog,
            prepared,
            check_cancelled=check_cancelled,
            on_progress=(
                lambda value, semantic: on_build_progress(45 + round(value * 0.2), semantic)
            )
            if on_build_progress
            else None,
        )

    def apply_document(document: Any, payload: dict[str, Any], active_plugins: list[Any]) -> Any:
        with _metric_phase(metrics, "pluginDocument", attributes={"count": len(active_plugins)}):
            return _apply_document_plugins(document, payload, active_plugins)

    def verify_document(document: Any, manifest: dict[str, Any]) -> dict[str, Any]:
        with _metric_phase(metrics, "postPluginIntegrityVerify"):
            return verify_report_document(document, manifest)

    return _report_orchestrator.build(
        prepared,
        plugins=plugins,
        build_document=generate_report,
        apply_document_plugins=apply_document,
        verify_document=verify_document,
        metrics=metrics,
        check_cancelled=check_cancelled,
        on_build_progress=on_build_progress,
    )


def _suggest_filename(body_name: str) -> str:
    raw = (body_name or "").strip()
    if raw:
        sanitized = "".join(c if c.isalnum() or c in {"-", "_", "."} else "-" for c in raw)
        return sanitized if sanitized.lower().endswith(".docx") else f"{sanitized}.docx"
    return "reporter-output.docx"


def _compatibility_fields(analysis: dict[str, Any]) -> dict[str, str]:
    compatibility = analysis.get("compatibility", {})
    return {
        "compatibility_status": compatibility.get("status", "unknown"),
        "compatibility_version": compatibility.get("version", ""),
        "compatibility_json": json.dumps(compatibility, ensure_ascii=False),
    }


def _assert_template_compatible(template_path: str | None) -> None:
    if not template_path:
        return
    template = get_db().get_template_by_path(str(Path(template_path)))
    resolved = Path(template_path).expanduser().resolve()
    managed_root = TEMPLATES_DIR.resolve()
    if (
        not template
        and not allow_custom_runtime_paths()
        and not resolved.is_relative_to(managed_root)
    ):
        raise HTTPException(403, "Custom template paths are disabled in local/team safe mode.")
    if template and template.get("compatibility_status") == "incompatible":
        raise HTTPException(
            422, "Template is incompatible. Review its compatibility report before generating."
        )


def _assert_report_size(rows: list[dict[str, Any]]) -> None:
    limit = max_report_rows()
    if len(rows) > limit:
        raise HTTPException(413, f"Report contains {len(rows)} rows; local limit is {limit}.")


def _word_wait_label(seconds: int) -> str:
    """Upper bound of the Word step for progress messages, e.g. "54 giây", "4 phút"."""

    return f"{seconds} giây" if seconds < 120 else f"{math.ceil(seconds / 60)} phút"


def _save_finalized_report(
    document: Any,
    output_path: str | Path,
    *,
    metrics: PerformanceMetrics | None = None,
    check_cancelled: Any | None = None,
    word_timeout_seconds: int | None = None,
) -> tuple[Path, FieldUpdateResult]:
    """Save a report, then refresh calculated fields without risking the file."""
    save_attributes: dict[str, Any] = {"outcome": "failed"}
    with _metric_phase(metrics, "saveZip", attributes=save_attributes):
        saved_path = save_report(document, output_path)
        if metrics is not None:
            save_attributes["bytes"] = saved_path.stat().st_size
        save_attributes["outcome"] = "passed"

    field_attributes: dict[str, Any] = {"outcome": "failed"}
    refresh_options: dict[str, Any] = {"check_cancelled": check_cancelled}
    if word_timeout_seconds is not None:
        refresh_options["timeout_seconds"] = word_timeout_seconds
    with _metric_phase(metrics, "wordFieldUpdate", attributes=field_attributes):
        field_update = refresh_docx_fields(saved_path, **refresh_options)
        field_attributes["outcome"] = "passed" if field_update.updated else "deferred"
    if metrics is not None:
        metrics.update_metadata({"wordFieldUpdater": field_update.engine})
    if not field_update.updated:
        print(
            f"[Reporter Pro] DOCX field update deferred: {field_update.detail}",
            flush=True,
        )
    return saved_path, field_update


def _create_report_artifact(
    req: GenerateRequest,
    *,
    accepted: AcceptedReportSnapshot | None = None,
    plugins: list[Any] | None = None,
    on_progress: Any | None = None,
    check_cancelled: Any | None = None,
    metrics: PerformanceMetrics | None = None,
    queued_at_ns: int | None = None,
    history_id: str = "",
) -> dict[str, Any]:
    """Measure and emit one complete report-artifact operation."""

    _record_queue_wait(metrics, queued_at_ns)
    outcome = "failed"
    try:
        with _metric_phase(metrics, "artifactBuildTotal"):
            result = _create_report_artifact_impl(
                req,
                accepted=accepted,
                plugins=plugins,
                on_progress=on_progress,
                check_cancelled=check_cancelled,
                metrics=metrics,
                history_id=history_id,
            )
        outcome = "passed"
        return result
    except JobCancelled:
        outcome = "cancelled"
        raise
    finally:
        _emit_runtime_metrics(metrics, outcome=outcome)


def _create_report_artifact_impl(
    req: GenerateRequest,
    *,
    accepted: AcceptedReportSnapshot | None = None,
    plugins: list[Any] | None = None,
    on_progress: Any | None = None,
    check_cancelled: Any | None = None,
    metrics: PerformanceMetrics | None = None,
    history_id: str = "",
) -> dict[str, Any]:
    """Generate one DOCX and record exactly one terminal history entry."""
    started_at = time.perf_counter()
    template_path = ""
    output_path: Path | None = None
    temporary_path: Path | None = None
    history_recorded = False

    def progress(phase: str, value: int, message: str) -> None:
        if check_cancelled:
            check_cancelled()
        if on_progress:
            on_progress(phase, value, message)

    def record(status: str, *, filename: str = "", error_code: str = "") -> str:
        nonlocal history_recorded
        try:
            db = get_db()
            template_record = (
                db.get_template_by_path(str(Path(template_path))) if template_path else None
            )
            if history_id:
                db.update_report_execution(
                    history_id,
                    status=status,
                    output_filename=filename,
                    output_path=str(output_path) if output_path else "",
                    file_size=output_path.stat().st_size
                    if output_path and output_path.exists()
                    else 0,
                    duration_ms=round((time.perf_counter() - started_at) * 1000),
                    error_code=error_code,
                    cache_status="cold_generate",
                )
                history_recorded = True
                return history_id
            report_id = db.add_report(
                title=accepted.title if accepted is not None else req.title,
                organization=accepted.organization if accepted is not None else req.organization,
                report_type=accepted.report_type if accepted is not None else req.report_type.value,
                row_count=len(accepted.rows) if accepted is not None else len(req.rows),
                server_count=sum(
                    1
                    for row in (accepted.rows if accepted is not None else req.rows)
                    if row.get("type") == "server"
                ),
                client_count=sum(
                    1
                    for row in (accepted.rows if accepted is not None else req.rows)
                    if row.get("type") == "client"
                ),
                output_filename=filename,
                output_path=str(output_path) if output_path else "",
                file_size=output_path.stat().st_size if output_path and output_path.exists() else 0,
                status=status,
                duration_ms=round((time.perf_counter() - started_at) * 1000),
                error_code=error_code,
                template_id=template_record["id"] if template_record else None,
            )
            history_recorded = True
            return report_id
        except Exception:
            if history_id:
                raise
            return ""

    try:
        if accepted is None or plugins is None:
            accepted, plugins = _accept_report_snapshot(req, metrics=metrics)
        template_path = accepted.template_source_path
        progress("validating", 10, "Đang kiểm tra snapshot và chất lượng dữ liệu")
        progress("processing", 25, "Đang chuẩn hóa dữ liệu và chạy plugin")
        progress("generating", 45, "Đang tạo nội dung DOCX")
        orchestrated = _orchestrate_report_document(
            accepted,
            plugins,
            metrics=metrics,
            check_cancelled=check_cancelled,
            on_build_progress=lambda value, rows: progress(
                "generating",
                value,
                f"Đang dựng nội dung DOCX ({rows} dòng đã xử lý)",
            ),
        )
        document = orchestrated.document
        integrity = orchestrated.integrity
        progress("plugins", 68, "Đã hoàn thiện nội dung và plugin")

        with tempfile.NamedTemporaryFile(delete=False, suffix=".docx") as temporary:
            temporary_path = Path(temporary.name)
        word_timeout = word_field_update_timeout_seconds(len(accepted.rows))
        progress(
            "finalizing",
            82,
            f"Word đang cập nhật mục lục và số trang (tối đa {_word_wait_label(word_timeout)})",
        )
        output_path, field_update = _save_finalized_report(
            document,
            temporary_path,
            metrics=metrics,
            check_cancelled=check_cancelled,
            word_timeout_seconds=word_timeout,
        )
        progress("recording", 94, "Đang lưu lịch sử")
        filename = _suggest_filename(req.output_name)
        report_id = record("success", filename=filename)
        if report_id:
            _last_generated[report_id] = output_path
        return {
            "outputPath": str(output_path),
            "filename": filename,
            "reportId": report_id,
            "fieldEngine": field_update.engine,
            "integrity": integrity,
            "requestSignature": accepted.request_signature,
            "contentSignature": orchestrated.prepared.content_signature,
        }
    except JobCancelled as exc:
        if not history_recorded:
            record("cancelled", error_code=exc.code)
        (output_path or temporary_path) and (output_path or temporary_path).unlink(missing_ok=True)
        raise
    except HTTPException as exc:
        if not history_recorded and history_id:
            record("failed", error_code=f"HTTP_{exc.status_code}")
        (output_path or temporary_path) and (output_path or temporary_path).unlink(missing_ok=True)
        raise
    except Exception as exc:
        if not history_recorded:
            record("failed", error_code=type(exc).__name__)
        (output_path or temporary_path) and (output_path or temporary_path).unlink(missing_ok=True)
        raise


def _create_preview_artifact(
    req: PreviewDocxRequest,
    metadata: dict[str, Any] | None = None,
    *,
    accepted: AcceptedReportSnapshot | None = None,
    plugins: list[Any] | None = None,
    on_progress: Any | None = None,
    check_cancelled: Any | None = None,
    metrics: PerformanceMetrics | None = None,
    queued_at_ns: int | None = None,
) -> dict[str, Any]:
    """Measure and emit one complete preview-artifact operation."""

    _record_queue_wait(metrics, queued_at_ns)
    outcome = "failed"
    try:
        with _metric_phase(metrics, "artifactBuildTotal"):
            result = _create_preview_artifact_impl(
                req,
                metadata,
                accepted=accepted,
                plugins=plugins,
                on_progress=on_progress,
                check_cancelled=check_cancelled,
                metrics=metrics,
            )
        outcome = "passed"
        return result
    finally:
        _emit_runtime_metrics(metrics, outcome=outcome)


def _create_preview_artifact_impl(
    req: PreviewDocxRequest,
    metadata: dict[str, Any] | None = None,
    *,
    accepted: AcceptedReportSnapshot | None = None,
    plugins: list[Any] | None = None,
    on_progress: Any | None = None,
    check_cancelled: Any | None = None,
    metrics: PerformanceMetrics | None = None,
) -> dict[str, Any]:
    """Generate preview off the API event loop so lifecycle/status stays responsive."""
    if accepted is None or plugins is None:
        accepted, plugins = _accept_report_snapshot(req, metrics=metrics)

    def progress(value: int, rows: int) -> None:
        if check_cancelled is not None:
            check_cancelled()
        if on_progress is not None:
            on_progress("generating", value, f"Đang dựng Preview ({rows} dòng đã xử lý)")

    orchestrated = _orchestrate_report_document(
        accepted,
        plugins,
        metrics=metrics,
        check_cancelled=check_cancelled,
        on_build_progress=progress,
    )
    document = orchestrated.document
    integrity = orchestrated.integrity
    with tempfile.NamedTemporaryFile(delete=False, suffix=".docx") as temporary:
        preview_path = Path(temporary.name)

    try:
        word_timeout = word_field_update_timeout_seconds(len(accepted.rows))
        if on_progress is not None:
            on_progress(
                "finalizing",
                85,
                f"Word đang cập nhật mục lục và số trang (tối đa {_word_wait_label(word_timeout)})",
            )
        _, field_update = _save_finalized_report(
            document,
            preview_path,
            metrics=metrics,
            check_cancelled=check_cancelled,
            word_timeout_seconds=word_timeout,
        )
        return {
            "path": preview_path,
            "fieldEngine": field_update.engine,
            "integrity": integrity,
            "requestSignature": accepted.request_signature,
            "contentSignature": orchestrated.prepared.content_signature,
            "templateHash": accepted.template_hash,
            "cacheMode": orchestrated.prepared.cache_policy,
            "pluginManifest": orchestrated.prepared.plugin_manifest,
        }
    except Exception:
        preview_path.unlink(missing_ok=True)
        raise


def _run_runtime_operation(function: Any, *args: Any, **kwargs: Any) -> Any:
    with runtime_lifecycle.operation():
        return function(*args, **kwargs)


# ---------------------------------------------------------------------------
# GET endpoints
# ---------------------------------------------------------------------------


@router.get("/health")
async def health():
    plugins = _load_plugins()
    return {
        "status": "ok",
        "app": APP_NAME,
        "version": APP_VERSION,
        "databaseSchema": get_db().schema_version,
        "plugins": [{"name": p.name(), "version": getattr(p, "version", "0.0.0")} for p in plugins],
    }


@router.post("/runtime/launcher/attach")
async def attach_runtime_launcher(body: LauncherSessionRequest):
    try:
        return runtime_lifecycle.attach_launcher(
            body.launcher_id,
            body.pid,
            instance_id=body.instance_id,
            workspace_id=body.workspace_fingerprint,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/runtime/launcher/heartbeat")
async def heartbeat_runtime_launcher(body: LauncherSessionRequest):
    try:
        return runtime_lifecycle.launcher_heartbeat(
            body.launcher_id,
            body.pid,
            instance_id=body.instance_id,
            workspace_id=body.workspace_fingerprint,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/runtime/launcher/detach")
async def detach_runtime_launcher(body: LauncherSessionRequest):
    try:
        detached = runtime_lifecycle.detach_launcher(
            body.launcher_id,
            body.pid,
            instance_id=body.instance_id,
            workspace_id=body.workspace_fingerprint,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"detached": detached}


@router.post("/runtime/browser/open")
async def open_runtime_browser(body: BrowserSessionRequest):
    return runtime_lifecycle.open_browser(body.session_id)


@router.post("/runtime/browser/heartbeat")
async def heartbeat_runtime_browser(body: BrowserSessionRequest):
    return runtime_lifecycle.browser_heartbeat(body.session_id)


@router.post("/runtime/browser/close")
async def close_runtime_browser(body: BrowserSessionRequest):
    return runtime_lifecycle.close_browser(body.session_id)


@router.get("/runtime/status")
async def runtime_status():
    return runtime_lifecycle.status()


@router.get("/system/backup")
async def download_workspace_backup():
    """Download a consistent local backup of SQLite state and DOCX templates."""
    with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as temporary:
        backup_path = Path(temporary.name)

    try:
        manifest = create_workspace_backup(
            get_db(),
            TEMPLATES_DIR,
            backup_path,
            app_version=APP_VERSION,
            studio_dir=_template_studio.root,
        )
    except Exception as exc:
        backup_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Không thể tạo backup: {exc}") from exc

    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return FileResponse(
        path=str(backup_path),
        media_type="application/zip",
        filename=f"reporter-pro-backup-{timestamp}.zip",
        headers={
            "X-Backup-Schema": str(manifest["schemaVersion"]),
            "X-Backup-Templates": str(len(manifest["templates"])),
        },
        background=BackgroundTask(backup_path.unlink, missing_ok=True),
    )


async def _save_backup_upload(upload: UploadFile) -> Path:
    suffix = Path(upload.filename or "backup.zip").suffix.lower()
    if suffix != ".zip":
        raise HTTPException(422, "Backup must be a .zip archive.")
    with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as temporary:
        target = Path(temporary.name)
        total = 0
        while chunk := await upload.read(1024 * 1024):
            total += len(chunk)
            if total > MAX_BACKUP_BYTES:
                target.unlink(missing_ok=True)
                raise HTTPException(413, "Backup exceeds the 512 MiB safety limit.")
            temporary.write(chunk)
    return target


@router.post("/system/restore/preview")
async def preview_workspace_restore(backup: UploadFile = File(...)):
    """Validate and describe a restore archive without mutating the workspace."""
    archive_path = await _save_backup_upload(backup)
    try:
        return inspect_workspace_backup(archive_path, get_db(), TEMPLATES_DIR)
    except WorkspaceBackupError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        archive_path.unlink(missing_ok=True)


@router.post("/system/restore")
async def restore_workspace(
    backup: UploadFile = File(...),
    confirmation_token: str = Form(..., alias="confirmationToken"),
):
    """Restore a previously dry-run archive, with automatic rollback on failure."""
    archive_path = await _save_backup_upload(backup)
    try:
        active_jobs = [
            job
            for job in _report_jobs.list(limit=100)
            if job["status"] not in {"completed", "failed", "cancelled"}
        ]
        if active_jobs:
            raise HTTPException(409, "Wait for active report jobs to finish before restoring.")
        return restore_workspace_backup(
            archive_path,
            get_db(),
            TEMPLATES_DIR,
            confirmation_token=confirmation_token,
            studio_dir=_template_studio.root,
        )
    except WorkspaceBackupError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        archive_path.unlink(missing_ok=True)


@router.get("/sample")
async def sample():
    sample_path = SAMPLES_DIR / "input.json"
    if not sample_path.exists():
        raise HTTPException(404, "Sample file not found.")
    data = parse_input(sample_path, default_section="servers")
    return _build_web_bundle(data)


@router.get("/rules")
async def list_detection_rules():
    """Return immutable built-ins plus editable local/team rules."""
    pack = load_rule_pack()
    builtins = [{**rule, "source": "builtin", "editable": False} for rule in pack["rules"]]
    return {
        "schemaVersion": pack.get("schemaVersion", "1.0"),
        "rules": [*builtins, *get_db().list_detection_rules()],
    }


@router.post("/rules", status_code=201)
async def create_detection_rule(req: DetectionRuleRequest):
    try:
        rule = validate_rule(req.model_dump())
        return get_db().save_detection_rule(rule)
    except (ValueError, re.error) as exc:
        raise HTTPException(422, str(exc))


@router.get("/rules/export")
async def export_detection_rules():
    rules = []
    for rule in get_db().list_detection_rules():
        rules.append(
            {
                key: value
                for key, value in rule.items()
                if key not in {"createdAt", "updatedAt", "source", "editable", "archived"}
            }
        )
    return {
        "schemaVersion": "1.0",
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "rules": rules,
    }


@router.post("/rules/import")
async def import_detection_rules(req: ImportRulesRequest):
    if not req.rules:
        raise HTTPException(422, "Gói import không có rule")
    if len(req.rules) > 100:
        raise HTTPException(422, "Mỗi lần chỉ được import tối đa 100 rule")
    db = get_db()
    existing_names = {rule["name"].casefold() for rule in db.list_detection_rules()}
    imported, skipped, errors = [], [], []
    for index, candidate in enumerate(req.rules):
        try:
            clean = {
                key: value
                for key, value in candidate.items()
                if key not in {"id", "createdAt", "updatedAt", "source", "editable", "archived"}
            }
            rule = validate_rule(clean)
            original_name = rule["name"]
            if original_name.casefold() in existing_names:
                if req.strategy == "skip":
                    skipped.append(
                        {"index": index, "name": original_name, "reason": "duplicate_name"}
                    )
                    continue
                suffix = 2
                renamed = f"{original_name} (imported)"
                while renamed.casefold() in existing_names:
                    renamed = f"{original_name} (imported {suffix})"
                    suffix += 1
                rule["name"] = renamed
            saved = db.save_detection_rule(rule)
            existing_names.add(saved["name"].casefold())
            imported.append(saved)
        except (ValueError, re.error, TypeError) as exc:
            errors.append(
                {"index": index, "name": str(candidate.get("name", "")), "reason": str(exc)}
            )
    return {"imported": imported, "skipped": skipped, "errors": errors}


@router.get("/rules/conflicts")
async def detection_rule_conflicts():
    pack = load_rule_pack()
    rules = [*pack["rules"], *get_db().list_detection_rules()]
    return {"conflicts": find_rule_conflicts(rules)}


@router.post("/rules/{rule_id}/clone", status_code=201)
async def clone_detection_rule(rule_id: str):
    source = get_db().get_detection_rule(rule_id)
    if not source:
        source = next(
            (rule for rule in load_rule_pack()["rules"] if rule.get("id") == rule_id), None
        )
    if not source:
        raise HTTPException(404, "Không tìm thấy rule")
    clone = {
        key: value
        for key, value in source.items()
        if key not in {"id", "createdAt", "updatedAt", "source", "editable", "archived"}
    }
    clone["name"] = f"{source['name']} (copy)"
    clone["version"] = "1"
    return get_db().save_detection_rule(validate_rule(clone))


@router.patch("/rules/{rule_id}")
async def update_detection_rule(rule_id: str, req: DetectionRuleRequest):
    if not rule_id.startswith("CUSTOM_"):
        raise HTTPException(403, "Rule mặc định không thể chỉnh sửa")
    try:
        rule = validate_rule({**req.model_dump(), "id": rule_id})
        updated = get_db().update_detection_rule(rule_id, rule)
        if not updated:
            raise HTTPException(404, "Không tìm thấy rule")
        return updated
    except (ValueError, re.error) as exc:
        raise HTTPException(422, str(exc))


@router.get("/rules/{rule_id}/versions")
async def list_detection_rule_versions(rule_id: str):
    if not get_db().get_detection_rule(rule_id):
        raise HTTPException(404, "Không tìm thấy rule")
    return {"versions": get_db().list_detection_rule_versions(rule_id)}


@router.post("/rules/{rule_id}/versions/{version_number}/rollback")
async def rollback_detection_rule(rule_id: str, version_number: int):
    if not rule_id.startswith("CUSTOM_"):
        raise HTTPException(403, "Rule mặc định không thể khôi phục phiên bản")
    restored = get_db().rollback_detection_rule(rule_id, version_number)
    if not restored:
        raise HTTPException(404, "Không tìm thấy phiên bản rule")
    return restored


@router.post("/rules/evaluate")
async def evaluate_detection_rule(req: EvaluateRuleRequest):
    """Dry-run a draft rule against current imported rows without persisting it."""
    try:
        rule = validate_rule({**req.rule.model_dump(), "id": "DRAFT_RULE", "source": "draft"})
    except (ValueError, re.error) as exc:
        raise HTTPException(422, str(exc))
    pack = load_rule_pack()
    existing_rules = [*pack["rules"], *get_db().list_detection_rules()]
    disabled = {*req.disabled_rule_ids, *([req.editing_rule_id] if req.editing_rule_id else [])}
    conflict_rules = [
        item for item in existing_rules if str(item.get("id", "")) != req.editing_rule_id
    ]
    matches = []
    changed_rows = 0
    impact = {
        "anomaly": 0,
        "needs_review": 0,
        "insufficient_data": 0,
        "informational": 0,
        "servers": 0,
        "clients": 0,
    }
    for index, row in enumerate(req.rows):
        baseline = evaluate_asset(row, existing_rules, disabled_rule_ids=disabled)
        draft_findings = evaluate_asset(row, [rule])
        if draft_findings:
            before = assess_asset(baseline)
            after = assess_asset([*baseline, *draft_findings])
            changed = before["classification"] != after["classification"]
            changed_rows += int(changed)
            impact[rule["classification"]] += 1
            impact["servers" if row.get("type") == "server" else "clients"] += 1
            matches.append(
                {
                    "row": index,
                    "hostname": row.get("hostname", ""),
                    "type": row.get("type", ""),
                    "result": row.get("result", ""),
                    "notes": row.get("notes", ""),
                    "classificationBefore": before["classification"],
                    "classificationAfter": after["classification"],
                    "assessmentBefore": before["label"],
                    "assessmentAfter": after["label"],
                    "changed": changed,
                    "evidence": draft_findings[0]["evidence"],
                }
            )
    conflicts = [
        item
        for item in find_rule_conflicts([*conflict_rules, rule])
        if "DRAFT_RULE" in item["ruleIds"]
    ]
    return {
        "matchedRows": len(matches),
        "changedRows": changed_rows,
        "totalRows": len(req.rows),
        "truncated": len(matches) > 100,
        "impact": impact,
        "conflicts": conflicts,
        "matches": matches[:100],
    }


@router.get("/templates")
async def list_templates():
    db = get_db()
    # Seed default template if not in DB yet
    default_tpl = TEMPLATES_DIR / "report_template.docx"
    db.seed_default_template(default_tpl)
    # Also scan for any DOCX in templates/ not yet in DB
    if TEMPLATES_DIR.exists():
        for f in TEMPLATES_DIR.rglob("*.docx"):
            if (
                f.suffix.lower() == ".docx"
                and not f.name.startswith("~")
                and "_versions" not in f.parts
            ):
                existing = db.get_template_by_filename(f.name)
                if not existing:
                    report_type = _template_report_type(f)
                    analysis = analyze_template(f, report_type)
                    tid = db.add_template(
                        name=f.stem.replace("_", " ").title(),
                        filename=f.name,
                        file_path=str(f),
                        file_size=f.stat().st_size,
                        file_hash=file_sha256(f),
                        has_tokens=analysis.get("has_tokens", False),
                        template_mode=analysis.get("template_mode", "cover"),
                        report_type=report_type,
                        table_count=analysis.get("table_count", 0),
                        heading_count=analysis.get("heading_count", 0),
                        **_compatibility_fields(analysis),
                    )
                    if analysis.get("compatibility", {}).get(
                        "status"
                    ) != "incompatible" and not db.get_default_template(report_type):
                        db.set_default_template(tid)
    rows = db.list_templates()
    templates = []
    for r in rows:
        templates.append(
            {
                "id": r["id"],
                "name": r["name"],
                "filename": r["filename"],
                "path": r["file_path"],
                "size": r["file_size"],
                "fileHash": r.get("file_hash", ""),
                "isDefault": bool(r["is_default"]),
                "isGenerated": bool(r.get("is_generated", 0)),
                "hasTokens": bool(r.get("has_tokens", 0)),
                "templateMode": r.get("template_mode", "cover"),
                "reportType": r.get("report_type", ReportType.FULL.value),
                "tableCount": r.get("table_count", 0),
                "headingCount": r.get("heading_count", 0),
                "compatibilityStatus": r.get("compatibility_status", "unknown"),
                "compatibilityVersion": r.get("compatibility_version", ""),
                "compatibility": json.loads(r.get("compatibility_json") or "{}"),
                "description": r.get("description", ""),
                "createdAt": r.get("created_at", ""),
            }
        )
    if template_packs_enabled():
        try:
            templates.extend(published_templates(_template_pack_catalog))
        except (ValueError, OSError):
            # Catalog damage must not disable the existing customer templates.
            pass
    return {"templates": templates}


# ---------------------------------------------------------------------------
# POST endpoints
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Smart header detection helpers
# ---------------------------------------------------------------------------


def _is_header_like(value: Any) -> bool:
    """Kiểm tra xem giá trị có giống tên cột (header) hay không.
    Header thường là chuỗi text, không phải số hay ngày tháng."""
    if value is None or (isinstance(value, float) and str(value) == "nan"):
        return False
    s = str(value).strip()
    if not s:
        return False
    # Loại bỏ các giá trị là số thuần tuý
    try:
        float(s.replace(",", ""))
        return False
    except ValueError:
        pass
    # Loại bỏ giá trị giống ngày tháng (yyyy-mm-dd, dd/mm/yyyy, ...)
    if re.match(r"^\d{1,4}[/\-.]\d{1,2}[/\-.]\d{1,4}", s):
        return False
    return True


def _detect_header_row(
    tmp_path: Path, suffix: str, sheet_name: str | None = None, max_scan: int = 10
) -> int:
    """Quét tối đa max_scan dòng đầu, chấm điểm mỗi dòng theo số ô
    trông giống header. Trả về chỉ số dòng (0-indexed) phù hợp nhất."""
    import pandas as pd

    read_kwargs: dict[str, Any] = {"header": None, "nrows": max_scan}
    if suffix in {".xlsx", ".xls"}:
        if sheet_name:
            read_kwargs["sheet_name"] = sheet_name
        raw_df = pd.read_excel(tmp_path, **read_kwargs)
    elif suffix == ".csv":
        raw_df = pd.read_csv(tmp_path, **read_kwargs)
    else:
        return 0

    if raw_df.empty:
        return 0

    best_row = 0
    best_score = 0
    for idx in range(len(raw_df)):
        row_values = raw_df.iloc[idx]
        score = sum(1 for v in row_values if _is_header_like(v))
        if score > best_score:
            best_score = score
            best_row = idx

    return best_row


def _read_with_header(
    tmp_path: Path, suffix: str, header_row: int, sheet_name: str | None = None, nrows: int = 50
) -> tuple[list[str], Any]:
    """Đọc file với header_row chỉ định, trả về (columns, DataFrame)."""
    import pandas as pd

    if suffix in {".xlsx", ".xls"}:
        kw: dict[str, Any] = {"header": header_row, "nrows": nrows}
        if sheet_name:
            kw["sheet_name"] = sheet_name
        df = pd.read_excel(tmp_path, **kw)
    elif suffix == ".csv":
        df = pd.read_csv(tmp_path, header=header_row, nrows=nrows)
    else:
        df = pd.DataFrame()

    columns = [str(c) for c in df.columns]
    return columns, df


@router.post("/column-preview")
async def column_preview(req: ColumnPreviewRequest):
    if not req.filename or not req.content_base64:
        raise HTTPException(400, "Filename va contentBase64 la bat buoc.")

    decoded = _decode_base64(req.content_base64, max_bytes=max_import_bytes())
    suffix_from_name = Path(req.filename).suffix.lower() or ".xlsx"

    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix_from_name) as tmp:
        tmp_path = Path(tmp.name)
        tmp.write(decoded)

    # Detect the real format from file content before selecting the parser.
    from core.input_parser import detect_real_format

    suffix = detect_real_format(tmp_path)

    try:
        import pandas as pd

        sheet_names: list[str] = []
        columns: list[str] = []
        sample_rows: list[dict] = []
        header_row = 0

        # --- Xử lý file text thô (không phải Excel / CSV chuẩn) ---
        if suffix not in {".xlsx", ".xls", ".csv"}:
            raw = tmp_path.read_text(encoding="utf-8-sig")
            import csv
            import io

            from core.input_preprocessor import detect_delimiter

            delimiter = detect_delimiter(raw)
            reader = csv.DictReader(io.StringIO(raw), delimiter=delimiter)
            records = [dict(row) for row in list(reader)[:50]]
            columns = list(records[0].keys()) if records else []
            sample_rows = records[:5]
            suggested = auto_detect_mapping(columns)
            return ColumnPreviewResponse(
                sheets=[],
                columns=columns,
                sampleRows=sample_rows,
                suggestedMapping=suggested,
                headerRow=0,
                sheetNames=[],
            ).model_dump(by_alias=True)

        # --- Lấy danh sách sheet (nếu là Excel) ---
        if suffix in {".xlsx", ".xls"}:
            workbook = pd.read_excel(tmp_path, sheet_name=None, nrows=0)
            sheet_names = list(workbook.keys())

        # --- Smart header detection: quét 10 dòng đầu ---
        header_row = _detect_header_row(tmp_path, suffix)

        # --- Đọc lại file với header row đã phát hiện ---
        columns, first_frame = _read_with_header(tmp_path, suffix, header_row)

        first_frame = first_frame.fillna("")
        sample_rows = first_frame.head(5).to_dict(orient="records")
        # Chuyển tất cả giá trị sang string cho JSON safety
        sample_rows = [
            {k: str(v) if v != "" else "" for k, v in row.items()} for row in sample_rows
        ]
        suggested = auto_detect_mapping(columns)

        return ColumnPreviewResponse(
            sheets=sheet_names,
            columns=columns,
            sampleRows=sample_rows,
            suggestedMapping=suggested,
            headerRow=header_row,
            sheetNames=sheet_names,
        ).model_dump(by_alias=True)

    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            400, f"Không đọc được file '{req.filename}': {exc}. Hãy kiểm tra định dạng file."
        )
    finally:
        tmp_path.unlink(missing_ok=True)


@router.post("/sheet-select")
async def sheet_select(req: SheetSelectRequest):
    """Cho phép frontend chọn sheet và header row cụ thể,
    trả về preview giống column-preview nhưng theo lựa chọn của user."""
    if not req.filename or not req.content_base64:
        raise HTTPException(400, "Filename va contentBase64 la bat buoc.")

    decoded = _decode_base64(req.content_base64, max_bytes=max_import_bytes())
    suffix = Path(req.filename).suffix.lower() or ".xlsx"

    if suffix not in {".xlsx", ".xls"}:
        raise HTTPException(400, "sheet-select chi ho tro file Excel (.xlsx, .xls).")

    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp_path = Path(tmp.name)
        tmp.write(decoded)

    try:
        import pandas as pd

        # Lấy danh sách sheet
        workbook = pd.read_excel(tmp_path, sheet_name=None, nrows=0)
        sheet_names = list(workbook.keys())

        target_sheet = req.sheet_name if req.sheet_name else None
        header_row = req.header_row

        columns, df = _read_with_header(
            tmp_path, suffix, header_row, sheet_name=target_sheet, nrows=50
        )

        df = df.fillna("")
        sample_rows = df.head(5).to_dict(orient="records")
        sample_rows = [
            {k: str(v) if v != "" else "" for k, v in row.items()} for row in sample_rows
        ]
        suggested = auto_detect_mapping(columns)

        return ColumnPreviewResponse(
            sheets=sheet_names,
            columns=columns,
            sampleRows=sample_rows,
            suggestedMapping=suggested,
            headerRow=header_row,
            sheetNames=sheet_names,
        ).model_dump(by_alias=True)

    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, f"Khong doc duoc file: {exc}")
    finally:
        tmp_path.unlink(missing_ok=True)


@router.post("/import-file")
async def import_file(req: ImportFileRequest):
    if not req.filename or not req.content_base64:
        raise HTTPException(400, "Filename va contentBase64 la bat buoc.")

    decoded = _decode_base64(req.content_base64, max_bytes=max_import_bytes())
    suffix_from_name = Path(req.filename).suffix.lower() or ".txt"
    default_section = "servers" if req.default_type == "server" else DEFAULT_SECTION

    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix_from_name) as tmp:
        tmp_path = Path(tmp.name)
        tmp.write(decoded)

    try:
        if req.column_mapping:
            # Use column mapping
            from core.input_parser import parse_with_column_mapping

            data = parse_with_column_mapping(
                tmp_path,
                req.column_mapping,
                default_section=default_section,
                sheet_name=req.sheet_name or None,
                header_row=req.header_row,
            )
        else:
            data = parse_input(tmp_path, default_section=default_section)
        return _build_web_bundle(data)
    except ValueError as exc:
        raise HTTPException(400, f"Lỗi dữ liệu: {exc}")
    except Exception as exc:
        raise HTTPException(400, f"Không thể import file '{req.filename}': {exc}")
    finally:
        tmp_path.unlink(missing_ok=True)


@router.post("/normalize-raw")
async def normalize_raw(req: NormalizeRawRequest):
    try:
        default_section = "servers" if req.default_type == "server" else DEFAULT_SECTION
        payload = parse_delimited_text(req.raw_text, default_section=default_section)
        data = normalize_payload(payload, source="web_raw_text")
        return _build_web_bundle(data)
    except Exception as exc:
        raise HTTPException(400, str(exc))


@router.post("/preview")
async def preview(req: PreviewRequest):
    try:
        metadata = _metadata_with_custom_rules(req.metadata)
        if req.rows:
            payload = _payload_from_rows(req.rows, metadata)
        else:
            raise HTTPException(400, "Khong co du lieu de preview.")

        plugins = _load_plugins(req.plugins_dir, req.disable_plugins)
        processed = _apply_input_plugins(payload, plugins)
        bundle = _build_web_bundle(processed)
        bundle["plugins"] = [p.name() for p in plugins]
        return bundle
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, str(exc))


@router.post("/generate")
async def generate(req: GenerateRequest):
    metrics = _new_runtime_metrics(req, operation="generate-direct")
    queued_at_ns = time.perf_counter_ns() if metrics is not None else None
    try:
        accepted, plugins = _accept_report_snapshot(req, metrics=metrics)
        if unified_report_scheduler_enabled():
            job, _deduplicated = _report_jobs.submit(
                req.model_dump(by_alias=True),
                _run_report_job,
                metrics=metrics,
                context=(accepted, plugins),
                fingerprint=f"report:{accepted.request_signature}",
                kind="report",
                requires_output=True,
                artifact_metadata={"requestSignature": accepted.request_signature},
            )
            artifact = await _await_document_job(job)
        else:
            artifact = await asyncio.to_thread(
                _run_runtime_operation,
                _create_report_artifact,
                req,
                accepted=accepted,
                plugins=plugins,
                metrics=metrics,
                queued_at_ns=queued_at_ns,
            )
        return FileResponse(
            path=artifact["outputPath"],
            filename=artifact["filename"],
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={
                "Content-Disposition": f'attachment; filename="{artifact["filename"]}"',
                "X-Report-Id": artifact["reportId"],
                "X-Docx-Fields": artifact["fieldEngine"],
                "X-Report-Integrity": "verified"
                if artifact["integrity"].get("valid")
                else "unknown",
                "X-Request-Signature": artifact["requestSignature"],
                "X-Content-Signature": artifact["contentSignature"],
            },
        )
    except HTTPException:
        raise
    except RuntimeError as exc:
        if "queue is full" in str(exc).casefold():
            raise HTTPException(429, str(exc)) from exc
        raise HTTPException(500, "Loi tao bao cao: REPORT_JOB_FAILED") from exc
    except Exception as exc:
        raise HTTPException(500, f"Loi tao bao cao: {exc}")


def _run_report_job(job: ReportJob) -> dict[str, Any]:
    request = GenerateRequest(**job.request)
    accepted = None
    plugins = None
    preview_id = ""
    history_id = ""
    if isinstance(job.context, dict):
        accepted = job.context.get("accepted")
        plugins = job.context.get("plugins")
        preview_id = str(job.context.get("previewId") or "")
        history_id = str(job.context.get("historyId") or "")
    elif isinstance(job.context, tuple) and len(job.context) == 2:
        accepted, plugins = job.context
    try:
        if preview_id and preview_cache_enabled() and accepted is not None:
            return _promote_preview_artifact(job, request, accepted, preview_id)
        if history_id:
            get_db().update_report_execution(history_id, status="running")
        return _run_runtime_operation(
            _create_report_artifact,
            request,
            accepted=accepted,
            plugins=plugins,
            on_progress=lambda phase, value, message: _report_jobs.update(
                job, phase=phase, progress=value, message=message
            ),
            check_cancelled=lambda: _report_jobs.check_cancelled(job),
            metrics=job.metrics,
            history_id=history_id,
        )
    except JobCancelled as exc:
        if history_id:
            current = get_db().get_report(history_id)
            if current and current.get("status") not in {"success", "failed", "cancelled"}:
                get_db().update_report_execution(
                    history_id, status="cancelled", error_code=exc.code
                )
        raise
    except Exception as exc:
        if history_id:
            current = get_db().get_report(history_id)
            if current and current.get("status") not in {"success", "failed", "cancelled"}:
                get_db().update_report_execution(
                    history_id, status="failed", error_code=type(exc).__name__
                )
        raise


def _promote_preview_artifact(
    job: ReportJob,
    request: GenerateRequest,
    accepted: AcceptedReportSnapshot,
    preview_id: str,
) -> dict[str, Any]:
    """Copy a verified Preview byte-for-byte into the published report area."""

    started_at = time.perf_counter()
    history_id = str(job.context.get("historyId") or "") if isinstance(job.context, dict) else ""
    if history_id:
        get_db().update_report_execution(
            history_id,
            status="running",
            source_artifact_id=preview_id,
            cache_status="preview_cache_hit",
        )
    _report_jobs.update(
        job, phase="promoting", progress=35, message="Đang dùng lại Preview đã xác minh"
    )
    GENERATED_REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    filename = _suggest_filename(request.output_name)
    final_path = GENERATED_REPORTS_DIR / f"{job.id}-{sanitize_filename(filename)}"
    temporary_path = GENERATED_REPORTS_DIR / f".{job.id}.promoting.tmp"
    published = False
    try:
        with _preview_artifacts.lease(
            preview_id,
            request_signature=accepted.request_signature,
            template_hash=accepted.template_hash,
            promoting=True,
        ) as artifact:
            if artifact.cache_mode == "no_store":
                raise ArtifactStale("This Preview plugin policy does not allow promotion.")
            _report_jobs.check_cancelled(job)
            shutil.copyfile(artifact.path, temporary_path)
            if file_sha256(temporary_path) != artifact.file_sha256:
                raise ArtifactCorrupt("Promoted file hash does not match Preview.")
            os.replace(temporary_path, final_path)
            if file_sha256(final_path) != artifact.file_sha256:
                final_path.unlink(missing_ok=True)
                raise ArtifactCorrupt("Published report hash does not match Preview.")
            _report_jobs.check_cancelled(job)
            if history_id:
                get_db().update_report_execution(
                    history_id,
                    status="success",
                    output_filename=filename,
                    output_path=str(final_path),
                    file_size=final_path.stat().st_size,
                    duration_ms=round((time.perf_counter() - started_at) * 1000),
                    source_artifact_id=preview_id,
                    cache_status="preview_cache_hit",
                )
                report_id = history_id
            else:
                report_id = get_db().add_report(
                    title=accepted.title,
                    organization=accepted.organization,
                    report_type=accepted.report_type,
                    row_count=len(accepted.rows),
                    server_count=sum(1 for row in accepted.rows if row.get("type") == "server"),
                    client_count=sum(1 for row in accepted.rows if row.get("type") == "client"),
                    output_filename=filename,
                    output_path=str(final_path),
                    file_size=final_path.stat().st_size,
                    status="success",
                    duration_ms=round((time.perf_counter() - started_at) * 1000),
                    source_artifact_id=preview_id,
                    cache_status="preview_cache_hit",
                )
            _last_generated[report_id] = final_path
            published = True
            return {
                "outputPath": str(final_path),
                "filename": filename,
                "reportId": report_id,
                # The published file is the Preview byte for byte, so it has the
                # same field state, including "deferred" if Word ran out of time.
                "fieldEngine": artifact.field_engine or "preview-promotion",
                "integrity": {"valid": True, "sourceArtifactId": preview_id},
                "requestSignature": artifact.request_signature,
                "contentSignature": artifact.content_signature,
                "previewId": preview_id,
                "cacheMode": "preview_cache_hit",
            }
    finally:
        temporary_path.unlink(missing_ok=True)
        if not published:
            final_path.unlink(missing_ok=True)


def _run_preview_job(job: ReportJob) -> dict[str, Any]:
    request = PreviewDocxRequest(**job.request)
    accepted = None
    plugins = None
    if isinstance(job.context, tuple) and len(job.context) == 2:
        accepted, plugins = job.context
    artifact = _run_runtime_operation(
        _create_preview_artifact,
        request,
        None,
        accepted=accepted,
        plugins=plugins,
        metrics=job.metrics,
        on_progress=lambda phase, value, message: _report_jobs.update(
            job, phase=phase, progress=value, message=message
        ),
        check_cancelled=lambda: _report_jobs.check_cancelled(job),
    )
    preview_id = str(job.artifact.get("previewId") or uuid.uuid4().hex[:16])
    managed = _preview_artifacts.register_ready(
        artifact["path"],
        artifact_id=preview_id,
        job_id=job.id,
        request_signature=artifact["requestSignature"],
        content_signature=artifact["contentSignature"],
        template_hash=artifact["templateHash"],
        cache_mode=artifact["cacheMode"],
        snapshot=accepted,
        plugin_manifest=tuple(artifact.get("pluginManifest") or ()),
        field_engine=str(artifact.get("fieldEngine") or ""),
    )
    return {
        **{key: value for key, value in artifact.items() if key != "pluginManifest"},
        "outputPath": str(managed.path),
        "filename": "reporter-preview.docx",
        "previewId": managed.id,
        "expiresAt": managed.public()["expiresAt"],
    }


async def _await_document_job(job: ReportJob) -> dict[str, Any]:
    """Wait for a compatibility endpoint without cancelling the shared worker."""

    if job.future is not None:
        await asyncio.shield(asyncio.wrap_future(job.future))
    if job.status == "completed" and job.output_path:
        return {
            "outputPath": job.output_path,
            "path": Path(job.output_path),
            "filename": job.filename,
            "reportId": job.report_id,
            "integrity": dict(job.integrity),
            **dict(job.artifact),
        }
    if isinstance(job.failure, HTTPException):
        raise job.failure
    if job.status == "cancelled":
        raise HTTPException(409, "Document job was cancelled.")
    raise RuntimeError(job.error_code or "REPORT_JOB_FAILED")


def _preview_job_by_artifact_id(preview_id: str) -> dict[str, Any] | None:
    for snapshot in _report_jobs.list(limit=100, kind="preview"):
        if snapshot.get("previewId") == preview_id:
            return snapshot
    return None


def _preview_error(exc: PreviewArtifactError) -> HTTPException:
    status = 410 if isinstance(exc, ArtifactExpired) else 409
    return HTTPException(status, {"code": exc.code, "message": str(exc)})


@router.post("/preview-jobs", status_code=202)
async def create_preview_job(req: PreviewDocxRequest):
    """Create an asynchronous Preview without changing the legacy Preview UI."""

    if not preview_jobs_enabled():
        raise HTTPException(404, "Preview Job prototype is disabled.")
    if not req.rows:
        raise HTTPException(400, "Khong co du lieu de tao Preview.")
    _assert_report_size(req.rows)
    try:
        metrics = _new_runtime_metrics(req, operation="preview-job")
        accepted, plugins = _accept_report_snapshot(req, metrics=metrics)
        cached = _preview_artifacts.find_ready(accepted.request_signature)
        if cached is not None:
            return {
                **cached.public(),
                "progress": 100,
                "phase": "completed",
                "deduplicated": True,
            }
        preview_id = uuid.uuid4().hex[:16]
        job, deduplicated = _report_jobs.submit(
            req.model_dump(by_alias=True),
            _run_preview_job,
            metrics=metrics,
            context=(accepted, plugins),
            fingerprint=f"preview:{accepted.request_signature}",
            kind="preview",
            requires_output=True,
            artifact_metadata={
                "previewId": preview_id,
                "requestSignature": accepted.request_signature,
                "templateHash": accepted.template_hash,
            },
        )
        snapshot = _report_jobs.snapshot(job.id) or {}
        return {
            "previewId": snapshot.get("previewId", preview_id),
            "jobId": job.id,
            "status": snapshot.get("status", "queued"),
            "signature": accepted.request_signature,
            "templateHash": accepted.template_hash,
            "expiresAt": snapshot.get("expiresAt", ""),
            "cacheMode": snapshot.get("cacheMode", "pending"),
            "progress": snapshot.get("progress", 0),
            "phase": snapshot.get("phase", "queued"),
            "deduplicated": deduplicated,
        }
    except RuntimeError as exc:
        if "queue is full" in str(exc).casefold():
            raise HTTPException(
                429, "Document queue is full.", headers={"Retry-After": "2"}
            ) from exc
        raise


@router.get("/preview-jobs/{preview_id}")
async def get_preview_job(preview_id: str):
    if not preview_jobs_enabled():
        raise HTTPException(404, "Preview Job prototype is disabled.")
    artifact = _preview_artifacts.snapshot(preview_id)
    job = _preview_job_by_artifact_id(preview_id)
    if artifact is None and job is None:
        raise HTTPException(404, "Preview job not found.")
    if artifact is not None:
        return {
            **artifact,
            "progress": 100,
            "phase": "completed",
            "job": job,
        }
    return {
        "previewId": preview_id,
        "jobId": job["id"],
        "status": job["status"],
        "signature": job.get("requestSignature", ""),
        "templateHash": job.get("templateHash", ""),
        "expiresAt": job.get("expiresAt", ""),
        "cacheMode": job.get("cacheMode", "pending"),
        "progress": job["progress"],
        "phase": job["phase"],
        "errorCode": job.get("errorCode", ""),
        "errorMessage": job.get("errorMessage", ""),
    }


@router.delete("/preview-jobs/{preview_id}")
async def cancel_preview_job(preview_id: str):
    if not preview_jobs_enabled():
        raise HTTPException(404, "Preview Job prototype is disabled.")
    snapshot = _preview_job_by_artifact_id(preview_id)
    if snapshot is None and _preview_artifacts.snapshot(preview_id) is None:
        raise HTTPException(404, "Preview job not found.")
    if snapshot is not None and snapshot["status"] in {"queued", "running"}:
        _report_jobs.cancel(snapshot["id"])
        snapshot = _report_jobs.snapshot(snapshot["id"])
    else:
        _preview_artifacts.mark_stale(preview_id)
    return {"previewId": preview_id, "job": snapshot, "status": "cancelled"}


@router.get("/preview-jobs/{preview_id}/content")
async def download_preview_artifact(preview_id: str):
    if not preview_jobs_enabled():
        raise HTTPException(404, "Preview Job prototype is disabled.")
    lease = _preview_artifacts.lease(preview_id)
    try:
        artifact = lease.__enter__()
    except PreviewArtifactError as exc:
        raise _preview_error(exc) from exc
    return FileResponse(
        path=artifact.path,
        filename="reporter-preview.docx",
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={
            "X-Preview-Id": artifact.id,
            "X-Request-Signature": artifact.request_signature,
            "X-Content-Signature": artifact.content_signature,
        },
        background=BackgroundTask(lease.__exit__, None, None, None),
    )


@router.post("/report-jobs", status_code=202)
async def create_report_job(req: GenerateRequest):
    if not req.rows:
        raise HTTPException(400, "Khong co du lieu de tao bao cao.")
    _assert_report_size(req.rows)
    try:
        metrics = _new_runtime_metrics(req, operation="generate-job")
        accepted, plugins = _accept_report_snapshot(req, metrics=metrics)
        promotion_id = req.preview_id if preview_cache_enabled() else ""
        fallback_reason = ""
        if req.preview_id and not promotion_id:
            fallback_reason = "PREVIEW_CACHE_DISABLED"
        if promotion_id:
            try:
                with _preview_artifacts.lease(
                    promotion_id,
                    request_signature=accepted.request_signature,
                    template_hash=accepted.template_hash,
                ) as artifact:
                    if artifact.cache_mode == "no_store":
                        raise ArtifactStale("This Preview plugin policy does not allow promotion.")
            except PreviewArtifactError as exc:
                # Preview promotion is an optimization, not a requirement for
                # generating a report. Fall back to a fresh build when the
                # artifact changed, expired, or cannot be promoted.
                promotion_id = ""
                fallback_reason = exc.code
        job_context = {
            "accepted": accepted,
            "plugins": plugins,
            "previewId": promotion_id,
            "historyId": "",
        }

        def create_queued_history(job: ReportJob) -> None:
            report_id = get_db().add_report(
                title=accepted.title,
                organization=accepted.organization,
                report_type=accepted.report_type,
                row_count=len(accepted.rows),
                server_count=sum(1 for row in accepted.rows if row.get("type") == "server"),
                client_count=sum(1 for row in accepted.rows if row.get("type") == "client"),
                status="queued",
                job_id=job.id,
                client_request_id=req.client_request_id,
                request_signature=accepted.request_signature,
                source_artifact_id=promotion_id,
                cache_status="preview_cache_hit" if promotion_id else "cold_generate",
            )
            job_context["historyId"] = report_id

        def cancel_queued_history(_job: ReportJob) -> None:
            report_id = str(job_context.get("historyId") or "")
            if not report_id:
                return
            current = get_db().get_report(report_id)
            if current and current.get("status") not in {"success", "failed", "cancelled"}:
                get_db().update_report_execution(
                    report_id, status="cancelled", error_code="CANCELLED"
                )

        job, deduplicated = _report_jobs.submit(
            req.model_dump(by_alias=True),
            _run_report_job,
            metrics=metrics,
            context=job_context,
            fingerprint=(
                f"report:{accepted.request_signature}:preview:{promotion_id}"
                if promotion_id
                else f"report:{accepted.request_signature}:cold"
            ),
            kind="report",
            requires_output=True,
            artifact_metadata={
                "requestSignature": accepted.request_signature,
                "previewId": promotion_id,
                "fallbackReason": fallback_reason,
            },
            on_accept=create_queued_history,
            on_cancel=cancel_queued_history,
        )
    except HTTPException:
        raise
    except RuntimeError as exc:
        if "queue is full" in str(exc).casefold():
            raise HTTPException(429, str(exc), headers={"Retry-After": "2"}) from exc
        raise HTTPException(500, "Could not persist or schedule report job.") from exc
    return {"job": _report_jobs.snapshot(job.id), "deduplicated": deduplicated}


@router.get("/report-jobs")
async def list_report_jobs():
    return {"jobs": _report_jobs.list(kind="report")}


@router.get("/report-jobs/{job_id}")
async def get_report_job(job_id: str):
    snapshot = _report_jobs.snapshot(job_id)
    if not snapshot or snapshot.get("kind") != "report":
        raise HTTPException(404, "Report job not found.")
    return {"job": snapshot}


@router.delete("/report-jobs/{job_id}")
async def cancel_report_job(job_id: str):
    job = _report_jobs.cancel(job_id)
    if not job:
        raise HTTPException(404, "Report job not found.")
    return {"job": _report_jobs.snapshot(job.id)}


@router.get("/report-jobs/{job_id}/download")
async def download_report_job(job_id: str):
    job = _report_jobs.get(job_id)
    if not job or job.kind != "report":
        raise HTTPException(404, "Report job not found.")
    if job.status != "completed" or not job.output_path or not Path(job.output_path).exists():
        raise HTTPException(409, "Report job output is not ready.")
    return FileResponse(
        path=job.output_path,
        filename=job.filename,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"X-Report-Id": job.report_id},
    )


# ---------------------------------------------------------------------------
# Validate rows
# ---------------------------------------------------------------------------


@router.post("/validate-rows")
async def validate_rows(req: ValidateRowsRequest):
    """Kiểm tra dữ liệu rows và trả về issue cùng thống kê có thể lọc."""
    result = assess_rows(req.rows)
    return ValidateRowsResponse(
        valid=result["valid"],
        issues=[ValidationIssue(**issue) for issue in result["issues"]],
        summary=DataQualitySummary(**result["summary"]),
    ).model_dump(by_alias=True)


@router.post("/validate-incident")
async def validate_incident(req: ValidateIncidentRequest):
    """Kiểm tra tính đầy đủ và khả năng truy vết của metadata IR."""
    return assess_incident_metadata(req.metadata)


@router.post("/template-packs/inspect")
async def inspect_uploaded_template_pack(req: TemplatePackInspectRequest):
    """Inspect an experimental pack without saving, installing or rendering it."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    if not req.content_base64:
        raise HTTPException(400, "Template Pack content is required.")
    if req.filename and not req.filename.lower().endswith((".zip", ".rptpack")):
        raise HTTPException(400, "Template Pack filename must end in .zip or .rptpack.")
    decoded = _decode_base64(req.content_base64, max_bytes=MAX_PACK_SIZE)
    try:
        inspection = inspect_template_pack(
            decoded,
            require_publishable=req.require_publishable,
        )
    except (TemplatePackError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc
    return inspection.public()


@router.get("/template-packs/catalog")
async def get_template_pack_catalog():
    """List Template Studio versions; never modifies the legacy template catalog."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_catalog.snapshot()
    except TemplatePackCatalogError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/template-packs/catalog/recovery")
async def preview_template_pack_catalog_recovery():
    """Inspect catalog/checkpoint integrity without changing either file."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    return _template_pack_catalog.recovery_preview()


@router.post("/template-packs/catalog/recovery")
async def recover_template_pack_catalog(req: TemplatePackRecoveryRequest):
    """Restore the exact checkpoint described by an unchanged preview token."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_catalog.recover(req.confirmation_token)
    except TemplatePackCatalogError as exc:
        status_code = 409 if "preview" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.post("/template-packs/catalog/install", status_code=201)
async def install_template_pack(req: TemplatePackInstallRequest):
    """Install a publishable immutable version into the isolated catalog."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    if not req.filename.lower().endswith(".rptpack") or not req.content_base64:
        raise HTTPException(400, "A .rptpack filename and content are required.")
    decoded = _decode_base64(req.content_base64, max_bytes=MAX_PACK_SIZE)
    try:
        return _template_pack_catalog.install(
            decoded,
            expected_revision=req.expected_revision,
        )
    except TemplatePackCatalogRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplatePackCatalogError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/template-packs/catalog/{pack_id}/activate")
async def activate_template_pack(pack_id: str, req: TemplatePackSelectRequest):
    """Select a candidate version in Template Studio only."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_catalog.activate(
            pack_id,
            req.version,
            expected_revision=req.expected_revision,
        )
    except TemplatePackCatalogRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplatePackCatalogError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status, str(exc)) from exc


@router.post("/template-packs/catalog/{pack_id}/rollback")
async def rollback_template_pack(pack_id: str, req: TemplatePackSelectRequest):
    """Roll Template Studio selection back without changing report generation."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_catalog.rollback(
            pack_id,
            req.version,
            expected_revision=req.expected_revision,
        )
    except TemplatePackCatalogRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplatePackCatalogError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status, str(exc)) from exc


@router.post("/template-packs/analyze-template")
async def analyze_uploaded_profile_template(req: TemplateProfileAnalyzeRequest):
    """Analyze a DOCX into facts and an explicitly unapproved mapping checklist."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    if not req.filename or not req.content_base64:
        raise HTTPException(400, "DOCX filename and content are required.")
    if not req.filename.lower().endswith(".docx"):
        raise HTTPException(400, "Template filename must end in .docx.")
    decoded = _decode_base64(req.content_base64, max_bytes=MAX_TEMPLATE_SIZE)
    try:
        analysis = analyze_profile_template(decoded, req.report_type.value)
        _template_studio.library.remember(decoded, req.filename, analysis)
        return analysis
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/template-packs/library")
async def list_template_library(q: str = "", limit: int = 50, offset: int = 0):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    skipped = _template_studio.library.backfill(_template_studio)
    return {
        **_template_studio.library.list(query=q, limit=limit, offset=offset),
        "backfillSkipped": skipped,
    }


@router.get("/template-packs/library/{digest}")
async def get_template_library_entry(digest: str):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        filename, source = _template_studio.library.source(digest)
        return {
            "sha256": digest,
            "filename": filename,
            "contentBase64": base64.b64encode(source).decode("ascii"),
            "analyses": _template_studio.library.analyses(digest),
        }
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/template-packs/workspaces/{workspace_id}/editor-drafts")
def list_template_editor_drafts(workspace_id: str, offset: int = 0, limit: int = 20):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        workspace = _template_studio.get(workspace_id)
        return _template_studio.editor_drafts.list(workspace, offset=offset, limit=limit)
    except FileNotFoundError as exc:
        raise HTTPException(404, "Workspace not found.") from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except (sqlite3.Error, OSError) as exc:
        raise HTTPException(503, "Không đọc được kho bản nháp. Thử lại sau.") from exc


@router.put("/template-packs/workspaces/{workspace_id}/editor-drafts/{draft_id}")
def save_template_editor_draft(workspace_id: str, draft_id: str, payload: dict[str, Any]):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        workspace = _template_studio.get(workspace_id)
        if workspace.get("archived") or workspace["status"] in {"test_passed", "published"}:
            raise EditorDraftConflict("Workspace is read-only; clone or restore it before editing.")
        return _template_studio.editor_drafts.save(workspace, draft_id, payload)
    except FileNotFoundError as exc:
        raise HTTPException(404, "Workspace not found.") from exc
    except EditorDraftConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except (sqlite3.Error, OSError) as exc:
        raise HTTPException(
            503, "Chưa xác nhận lưu bản nháp. Đọc lại trạng thái trước khi thử lại."
        ) from exc


@router.post("/template-packs/workspaces/{workspace_id}/editor-drafts/{draft_id}/retire")
def retire_template_editor_draft(workspace_id: str, draft_id: str, payload: dict[str, Any]):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        with _template_studio._lock_for(workspace_id):
            workspace = _template_studio.get(workspace_id)
            return _template_studio.editor_drafts.retire(workspace, draft_id, payload)
    except FileNotFoundError as exc:
        raise HTTPException(404, "Workspace or editor draft not found.") from exc
    except EditorDraftConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except (sqlite3.Error, OSError) as exc:
        raise HTTPException(
            503, "Chưa xác nhận đóng bản nháp. Đọc lại trạng thái trước khi thử lại."
        ) from exc


@router.post("/template-packs/workspaces", status_code=201)
async def create_template_mapping_workspace(req: TemplateWorkspaceCreateRequest):
    """Create an isolated mapping draft from a pinned DOCX source."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    if not req.filename.lower().endswith(".docx") or not req.content_base64:
        raise HTTPException(400, "A DOCX filename and content are required.")
    decoded = _decode_base64(req.content_base64, max_bytes=MAX_TEMPLATE_SIZE)
    try:
        return _template_studio.create(
            decoded,
            report_type=req.report_type.value,
            profile_id=req.profile_id,
            display_name=req.display_name,
            version=req.version,
        )
    except TemplateMappingWorkspaceError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/template-packs/workspaces/import", status_code=201)
async def import_template_mapping_workspace(req: TemplateWorkspaceImportRequest):
    """Import a data-only portable draft under a new workspace identity."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    if not req.filename.lower().endswith(".rptdraft") or not req.content_base64:
        raise HTTPException(400, "A .rptdraft filename and content are required.")
    decoded = _decode_base64(req.content_base64, max_bytes=MAX_DRAFT_ARCHIVE_SIZE)
    try:
        inspected = inspect_template_workspace_archive(decoded)
        saved = _template_studio.import_draft(
            inspected.workspace,
            inspected.template_bytes,
        )
    except (TemplateWorkspaceTransferError, TemplateMappingWorkspaceError) as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        **saved,
        "transfer": {
            "archiveSha256": inspected.archive_sha256,
            "legacyRendererUnchanged": True,
        },
    }


@router.get("/template-packs/workspaces")
async def list_template_mapping_workspaces(
    status: str | None = None,
    report_type: ReportType | None = Query(default=None, alias="reportType"),
    archived: bool | None = None,
    q: str | None = Query(default=None, max_length=WORKSPACE_QUERY_MAX_LENGTH),
    cursor: str | None = Query(default=None, max_length=WORKSPACE_CURSOR_MAX_LENGTH),
    limit: int = Query(
        default=WORKSPACE_LIST_DEFAULT_LIMIT,
        ge=1,
        le=WORKSPACE_LIST_MAX_LIMIT,
    ),
):
    """List metadata-only mapping drafts without exposing source or authoring payloads."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        result = _template_studio.list_workspaces(
            status=status,
            report_type=report_type.value if report_type is not None else None,
            archived=archived,
            q=q,
            cursor=cursor,
            limit=limit,
        )
    except TemplateMappingWorkspaceIndexChanged as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplateMappingWorkspaceError as exc:
        raise HTTPException(400, str(exc)) from exc

    # Keep a route-level allowlist so future domain additions cannot accidentally
    # expose analysis, mappings, audit records, local paths, or pinned DOCX bytes.
    return {
        "items": [
            {field: item[field] for field in _TEMPLATE_WORKSPACE_SUMMARY_FIELDS}
            for item in result["items"]
        ],
        "nextCursor": result["nextCursor"],
        "hasMore": result["hasMore"],
        "skippedCorrupt": result["skippedCorrupt"],
        "collectionFingerprint": result["collectionFingerprint"],
    }


def _installed_template_pack_source_hashes() -> set[str]:
    """Protect every source checksum referenced by the isolated pack catalog."""

    catalog = _template_pack_catalog.snapshot()
    hashes: set[str] = set()
    for pack in catalog.get("packs", {}).values():
        if not isinstance(pack, dict):
            raise TemplatePackCatalogError("Template Pack catalog schema is invalid.")
        for version in pack.get("versions", {}).values():
            checksum = version.get("templateSha256") if isinstance(version, dict) else None
            if not isinstance(checksum, str) or not re.fullmatch(r"[0-9a-f]{64}", checksum):
                raise TemplatePackCatalogError("Template Pack catalog checksum is invalid.")
            hashes.add(checksum)
    return hashes


@router.get("/template-packs/workspaces/retention/preview")
async def preview_template_workspace_retention(
    retention_days: int = Query(
        default=90,
        alias="retentionDays",
        ge=MIN_RETENTION_DAYS,
        le=MAX_RETENTION_DAYS,
    ),
):
    """Return an exact cleanup plan; this endpoint never moves or deletes files."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_workspace_retention.preview(
            retention_days=retention_days,
            protected_source_hashes=_installed_template_pack_source_hashes(),
        )
    except (TemplateWorkspaceRetentionError, TemplatePackCatalogError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/template-packs/workspaces/retention/apply")
async def apply_template_workspace_retention(req: TemplateWorkspaceRetentionApplyRequest):
    """Move only the previously previewed targets into recoverable quarantine."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_workspace_retention.apply(
            req.confirmation_token,
            protected_source_hashes=_installed_template_pack_source_hashes(),
        )
    except (TemplateWorkspaceRetentionError, TemplatePackCatalogError) as exc:
        status_code = 409 if "preview again" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.post("/template-packs/workspaces/retention/{quarantine_id}/restore")
async def restore_template_workspace_retention(quarantine_id: str):
    """Restore one quarantine batch; no permanent-delete endpoint exists."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_workspace_retention.restore(quarantine_id)
    except TemplateWorkspaceRetentionError as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


def _prepare_template_pack_fixture(
    workspace_id: str,
    req: TemplatePackValidationRequest,
) -> PreparedReportSnapshot:
    """Pin a fixture to the workspace DOCX without entering the legacy renderer."""

    _assert_report_size(req.rows)
    if not req.rows:
        raise HTTPException(400, "Validation fixture must contain at least one row.")
    workspace = _template_studio.get(workspace_id)
    template_bytes = _template_studio.source_bytes(workspace_id)
    metadata = _metadata_with_custom_rules(req.metadata)
    accepted = AcceptedReportSnapshot.create(
        rows=req.rows,
        metadata=metadata,
        title=req.title,
        organization=req.organization,
        assessment_date=req.assessment_date,
        report_type=workspace["reportType"],
        template_bytes=template_bytes,
        template_key=(
            f"template-studio:{workspace_id}:{workspace['revision']}:{workspace['templateSha256']}"
        ),
        plugin_manifest=(),
        disable_plugins=True,
    )
    payload, quality, warnings = _validate_and_normalize_snapshot(
        req.rows,
        metadata,
        workspace["reportType"],
    )
    payload = prepare_profile_payload(payload, workspace["reportType"])
    return PreparedReportSnapshot.create(
        accepted,
        payload=payload,
        quality=quality,
        warnings=warnings,
        plugin_manifest=(),
        cache_policy="deterministic",
    )


@router.post(
    "/template-packs/workspaces/{workspace_id}/validation-runs",
    status_code=201,
)
async def create_template_pack_validation_run(
    workspace_id: str,
    req: TemplatePackValidationRequest,
):
    """Create a backend-owned validation run and retain its exact DOCX artifact."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        prepared = _prepare_template_pack_fixture(workspace_id, req)
        return _template_pack_publisher.validate(
            workspace_id,
            prepared,
            fixture_id=req.fixture_id,
            expected_workspace_revision=req.expected_workspace_revision,
            baseline_run_id=req.baseline_run_id,
        )
    except TemplatePackPublishConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (TemplatePackPublishError, TemplateMappingWorkspaceError, ValueError) as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.get("/template-packs/workspaces/{workspace_id}/validation-runs")
async def list_template_pack_validation_runs(
    workspace_id: str,
    limit: int = Query(default=100, ge=1, le=100),
):
    """List checksum-verified validation records so the UI can resume safely."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_publisher.list_runs(workspace_id, limit=limit)
    except (TemplatePackPublishError, TemplateMappingWorkspaceError) as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.get("/template-packs/workspaces/{workspace_id}/validation-runs/{run_id}/artifact")
async def download_template_pack_validation_artifact(workspace_id: str, run_id: str):
    """Download the exact checksum-bound DOCX that a reviewer must inspect."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        artifact, run = _template_pack_publisher.artifact(workspace_id, run_id)
    except TemplatePackPublishConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (TemplatePackPublishError, TemplateMappingWorkspaceError) as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc
    return Response(
        artifact,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={
            "Content-Disposition": f'attachment; filename="validation-{run_id[:12]}.docx"',
            "X-Artifact-SHA256": run["validation"]["artifactSha256"],
        },
    )


@router.post("/template-packs/workspaces/{workspace_id}/validation-runs/{run_id}/approve-baseline")
async def approve_template_pack_structural_baseline(
    workspace_id: str,
    run_id: str,
    req: TemplatePackBaselineApprovalRequest,
):
    """Approve one exact first-pass artifact as the reviewed structural baseline."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_publisher.approve_baseline(
            workspace_id,
            run_id,
            expected_workspace_revision=req.expected_workspace_revision,
            reviewer=req.reviewer,
            artifact_sha256=req.artifact_sha256,
        )
    except TemplatePackPublishConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (TemplatePackPublishError, TemplateMappingWorkspaceError) as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.post(
    "/template-packs/workspaces/{workspace_id}/validation-runs/{run_id}/publish",
    status_code=201,
)
async def publish_template_pack_validation_run(
    workspace_id: str,
    run_id: str,
    req: TemplatePackPublishRequest,
):
    """Publish only the exact, reviewed second-pass artifact into the isolated catalog."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_pack_publisher.publish(
            workspace_id,
            run_id,
            expected_workspace_revision=req.expected_workspace_revision,
            expected_catalog_revision=req.expected_catalog_revision,
            reviewer=req.reviewer,
            artifact_sha256=req.artifact_sha256,
        )
    except (TemplatePackPublishConflict, TemplatePackCatalogRevisionConflict) as exc:
        raise HTTPException(409, str(exc)) from exc
    except (
        TemplatePackPublishError,
        TemplatePackCatalogError,
        TemplateMappingWorkspaceError,
        ValueError,
    ) as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.get("/template-packs/workspaces/{workspace_id}/export")
async def export_template_mapping_workspace(workspace_id: str):
    """Export a mapping draft without exposing local filesystem paths."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        workspace = _template_studio.get(workspace_id)
        data = export_template_workspace(
            workspace,
            _template_studio.source_bytes(workspace_id),
        )
    except (TemplateWorkspaceTransferError, TemplateMappingWorkspaceError) as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc
    return {
        "filename": f"{workspace['profileId']}-{workspace['revision']}.rptdraft",
        "contentBase64": base64.b64encode(data).decode("ascii"),
        "sha256": hashlib.sha256(data).hexdigest(),
        "sizeBytes": len(data),
        "workspaceId": workspace_id,
        "revision": workspace["revision"],
        "legacyRendererUnchanged": True,
    }


@router.patch("/template-packs/workspaces/{workspace_id}/rename")
async def rename_template_mapping_workspace(
    workspace_id: str,
    req: TemplateWorkspaceRenameRequest,
):
    """Rename an active draft without changing mappings or profile identity."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_studio.rename(
            workspace_id,
            display_name=req.display_name,
            expected_revision=req.expected_revision,
        )
    except TemplateMappingRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplateMappingWorkspaceError as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.post("/template-packs/workspaces/{workspace_id}/clone", status_code=201)
async def clone_template_mapping_workspace(
    workspace_id: str,
    req: TemplateWorkspaceCloneRequest,
):
    """Clone one draft into a new active workspace that shares immutable source bytes."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_studio.clone(
            workspace_id,
            profile_id=req.profile_id,
            display_name=req.display_name,
            version=req.version,
            expected_revision=req.expected_revision,
        )
    except TemplateMappingRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplateMappingWorkspaceError as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.post("/template-packs/workspaces/{workspace_id}/archive")
async def archive_template_mapping_workspace(
    workspace_id: str,
    req: TemplateWorkspaceArchiveRequest,
):
    """Archive or restore a draft without deleting its mappings or source."""

    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_studio.set_archived(
            workspace_id,
            archived=req.archived,
            expected_revision=req.expected_revision,
        )
    except TemplateMappingRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplateMappingWorkspaceError as exc:
        status_code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code, str(exc)) from exc


@router.get("/template-packs/workspaces/{workspace_id}")
async def get_template_mapping_workspace(workspace_id: str):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_studio.get(workspace_id)
    except TemplateMappingWorkspaceError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status, str(exc)) from exc


@router.put("/template-packs/workspaces/{workspace_id}/mappings/{semantic}")
async def approve_template_mapping(
    workspace_id: str,
    semantic: str,
    req: TemplateWorkspaceMappingRequest,
):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_studio.approve(
            workspace_id,
            semantic=semantic,
            anchor=req.anchor,
            fields=req.fields,
            expected_revision=req.expected_revision,
        )
    except TemplateMappingRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplateMappingWorkspaceError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status, str(exc)) from exc


@router.post("/template-packs/workspaces/{workspace_id}/mappings/{semantic}/remove")
async def remove_template_mapping(
    workspace_id: str,
    semantic: str,
    req: TemplateWorkspaceRevisionRequest,
):
    if not template_packs_enabled():
        raise HTTPException(404, "Template Pack API is not enabled.")
    try:
        return _template_studio.remove(
            workspace_id,
            semantic=semantic,
            expected_revision=req.expected_revision,
        )
    except TemplateMappingRevisionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except TemplateMappingWorkspaceError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status, str(exc)) from exc


# ---------------------------------------------------------------------------
# Template management endpoints
# ---------------------------------------------------------------------------


@router.post("/templates/upload")
async def upload_template(req: UploadTemplateRequest, background_tasks: BackgroundTasks):
    """Upload a new DOCX template file."""
    if not req.filename or not req.content_base64:
        raise HTTPException(400, "filename va contentBase64 la bat buoc.")

    decoded = _decode_base64(req.content_base64, max_bytes=MAX_TEMPLATE_SIZE)

    # Security: validate file
    try:
        validate_docx_bytes(decoded)
    except ValueError as e:
        raise HTTPException(400, str(e))

    safe_name = sanitize_filename(req.filename)

    # Don't overwrite existing files
    report_type = req.report_type.value
    category_dir = TEMPLATES_DIR / report_type
    target = category_dir / safe_name
    if target.exists():
        stem = Path(safe_name).stem
        counter = 1
        while target.exists():
            safe_name = f"{stem}_{counter}.docx"
            target = category_dir / safe_name
            counter += 1

    category_dir.mkdir(parents=True, exist_ok=True)
    target.write_bytes(decoded)

    # Analyze the template
    analysis = analyze_template(target, report_type)

    # Register in DB
    db = get_db()
    display_name = req.name.strip() if req.name.strip() else target.stem.replace("_", " ").title()
    tid = db.add_template(
        name=display_name,
        filename=safe_name,
        file_path=str(target),
        file_size=len(decoded),
        file_hash=file_sha256(target),
        has_tokens=analysis.get("has_tokens", False),
        template_mode=analysis.get("template_mode", "cover"),
        report_type=report_type,
        table_count=analysis.get("table_count", 0),
        heading_count=analysis.get("heading_count", 0),
        description=req.description,
        **_compatibility_fields(analysis),
    )
    compatible = analysis.get("compatibility", {}).get("status") != "incompatible"
    if compatible and (req.is_default or not db.get_default_template(report_type)):
        db.set_default_template(tid)
    if compatible:
        background_tasks.add_task(
            warm_prepared_template_safely,
            target,
            report_type,
        )

    return {
        "id": tid,
        "name": display_name,
        "filename": safe_name,
        "reportType": report_type,
        "analysis": analysis,
        "defaultRejected": bool(req.is_default and not compatible),
    }


@router.patch("/templates/{template_id}")
async def update_template(template_id: str, req: UpdateTemplateRequest):
    """Update template category/metadata and its per-category default flag."""
    db = get_db()
    template = db.get_template(template_id)
    if not template:
        raise HTTPException(404, "Template not found.")

    updates: dict[str, Any] = {}
    if req.name is not None:
        updates["name"] = req.name.strip() or template["name"]
    if req.description is not None:
        updates["description"] = req.description
    if req.report_type is not None:
        updates["report_type"] = req.report_type.value
        file_path = _managed_template_path(template["file_path"])
        analysis = analyze_template(file_path, req.report_type.value)
        updates.update(_compatibility_fields(analysis))
    if updates:
        db.update_template(template_id, **updates)

    updated = db.get_template(template_id)
    target_type = updated.get("report_type", ReportType.FULL.value)
    moved_default = bool(template.get("is_default")) and req.report_type is not None
    can_be_default = updated.get("compatibility_status") != "incompatible"
    if not can_be_default and updated.get("is_default"):
        db.unset_default_template(template_id)
        updated = db.get_template(template_id)
    if req.is_default is True and not can_be_default:
        raise HTTPException(422, "Incompatible template cannot be set as default.")
    if can_be_default and (
        req.is_default is True or moved_default or not db.get_default_template(target_type)
    ):
        db.set_default_template(template_id)
    return {"ok": True, "template": db.get_template(template_id)}


@router.delete("/templates/{template_id}")
async def delete_template(template_id: str):
    """Delete a template (cannot delete default)."""
    db = get_db()
    tpl = db.get_template(template_id)
    if not tpl:
        raise HTTPException(404, "Template khong ton tai.")
    if tpl["is_default"]:
        raise HTTPException(403, "Khong the xoa template mac dinh.")

    # Delete file from disk
    file_path = _managed_template_path(tpl["file_path"])
    if file_path.exists():
        file_path.unlink(missing_ok=True)

    db.delete_template(template_id)
    return {"ok": True, "deleted": template_id}


@router.get("/templates/{template_id}/content")
async def template_content(template_id: str):
    """Return template DOCX bytes for the lazy browser thumbnail renderer."""
    db = get_db()
    tpl = db.get_template(template_id)
    if not tpl:
        raise HTTPException(404, "Template khong ton tai.")
    file_path = _managed_template_path(tpl["file_path"])
    if not file_path.exists() or file_path.suffix.lower() != ".docx":
        raise HTTPException(404, "File template khong con tren disk.")
    return FileResponse(
        path=str(file_path),
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Cache-Control": "private, max-age=300"},
    )


@router.get("/templates/{template_id}/analyze")
async def analyze_template_endpoint(template_id: str):
    """Return detailed analysis of a template."""
    db = get_db()
    tpl = db.get_template(template_id)
    if not tpl:
        raise HTTPException(404, "Template khong ton tai.")

    file_path = _managed_template_path(tpl["file_path"])
    if not file_path.exists():
        raise HTTPException(404, "File template khong con tren disk.")

    report_type = tpl.get("report_type", ReportType.FULL.value)
    analysis = analyze_template(file_path, report_type)
    db.update_template(template_id, **_compatibility_fields(analysis))
    if analysis.get("compatibility", {}).get("status") == "incompatible" and tpl.get("is_default"):
        db.unset_default_template(template_id)
    return {"template": tpl, "analysis": analysis}


def _version_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "templateId": row["template_id"],
        "version": row["version_number"],
        "size": row["file_size"],
        "fileHash": row["file_hash"],
        "note": row.get("note", ""),
        "createdAt": row["created_at"],
        "analysis": json.loads(row.get("analysis_json") or "{}"),
    }


def _ensure_template_baseline_version(template: dict[str, Any]) -> None:
    db = get_db()
    if db.list_template_versions(template["id"]):
        return
    path = _managed_template_path(template["file_path"])
    analysis = analyze_template(path, template.get("report_type", ReportType.FULL.value))
    db.add_template_version(
        template["id"],
        file_path=str(path),
        file_size=path.stat().st_size,
        file_hash=file_sha256(path),
        analysis=analysis,
        note="Baseline",
    )


@router.get("/templates/{template_id}/versions")
async def list_template_versions(template_id: str):
    db = get_db()
    template = db.get_template(template_id)
    if not template:
        raise HTTPException(404, "Template not found.")
    _ensure_template_baseline_version(template)
    return {"versions": [_version_payload(row) for row in db.list_template_versions(template_id)]}


@router.post("/templates/{template_id}/versions")
async def create_template_version(template_id: str, req: TemplateVersionRequest):
    db = get_db()
    template = db.get_template(template_id)
    if not template:
        raise HTTPException(404, "Template not found.")
    decoded = _decode_base64(req.content_base64, max_bytes=MAX_TEMPLATE_SIZE)
    try:
        validate_docx_bytes(decoded)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    _ensure_template_baseline_version(template)
    next_version = max(row["version_number"] for row in db.list_template_versions(template_id)) + 1
    version_dir = TEMPLATES_DIR / "_versions" / template_id
    version_dir.mkdir(parents=True, exist_ok=True)
    target = version_dir / f"v{next_version}.docx"
    target.write_bytes(decoded)
    analysis = analyze_template(target, template.get("report_type", ReportType.FULL.value))
    version = db.add_template_version(
        template_id,
        file_path=str(target),
        file_size=len(decoded),
        file_hash=file_sha256(target),
        analysis=analysis,
        note=req.note.strip(),
    )
    compatible = analysis.get("compatibility", {}).get("status") != "incompatible"
    if compatible:
        db.update_template(
            template_id,
            file_path=str(target),
            file_size=len(decoded),
            file_hash=file_sha256(target),
            has_tokens=analysis.get("has_tokens", False),
            template_mode=analysis.get("template_mode", "cover"),
            table_count=analysis.get("table_count", 0),
            heading_count=analysis.get("heading_count", 0),
            **_compatibility_fields(analysis),
        )
    return {"version": _version_payload(version), "activated": compatible}


@router.post("/templates/{template_id}/versions/{version_number}/rollback")
async def rollback_template_version(template_id: str, version_number: int):
    db = get_db()
    template = db.get_template(template_id)
    version = db.get_template_version(template_id, version_number)
    if not template or not version:
        raise HTTPException(404, "Template version not found.")
    path = _managed_template_path(version["file_path"])
    analysis = json.loads(version.get("analysis_json") or "{}")
    if analysis.get("compatibility", {}).get("status") == "incompatible":
        raise HTTPException(422, "Cannot roll back to an incompatible template version.")
    db.update_template(
        template_id,
        file_path=str(path),
        file_size=version["file_size"],
        file_hash=version["file_hash"],
        has_tokens=analysis.get("has_tokens", False),
        template_mode=analysis.get("template_mode", "cover"),
        table_count=analysis.get("table_count", 0),
        heading_count=analysis.get("heading_count", 0),
        **_compatibility_fields(analysis),
    )
    return {"ok": True, "activeVersion": version_number, "template": db.get_template(template_id)}


@router.get("/templates/{template_id}/versions/compare")
async def compare_template_versions(template_id: str, fromVersion: int, toVersion: int):
    db = get_db()
    before = db.get_template_version(template_id, fromVersion)
    after = db.get_template_version(template_id, toVersion)
    if not before or not after:
        raise HTTPException(404, "Template version not found.")
    return {
        "fromVersion": fromVersion,
        "toVersion": toVersion,
        "diff": compare_template_analysis(
            json.loads(before.get("analysis_json") or "{}"),
            json.loads(after.get("analysis_json") or "{}"),
        ),
    }


# ---------------------------------------------------------------------------
# Preset endpoints
# ---------------------------------------------------------------------------


@router.get("/presets")
async def list_presets():
    db = get_db()
    return {"presets": db.list_presets()}


@router.post("/presets")
async def save_preset(req: SavePresetRequest):
    db = get_db()
    pid = db.save_preset(
        name=req.name,
        settings=req.settings,
        column_mapping=req.column_mapping,
        template_id=req.template_id,
        description=req.description,
        preset_id=req.id,
    )
    return {"id": pid, "ok": True}


@router.delete("/presets/{preset_id}")
async def delete_preset(preset_id: str):
    db = get_db()
    deleted = db.delete_preset(preset_id)
    if not deleted:
        raise HTTPException(404, "Preset khong ton tai.")
    return {"ok": True, "deleted": preset_id}


@router.get("/presets/{preset_id}")
async def get_preset(preset_id: str):
    db = get_db()
    preset = db.get_preset(preset_id)
    if not preset:
        raise HTTPException(404, "Preset khong ton tai.")
    return preset


# ---------------------------------------------------------------------------
# Preview DOCX (generate without saving)
# ---------------------------------------------------------------------------


@router.post("/preview-docx")
async def preview_docx(req: PreviewDocxRequest):
    """Generate a DOCX for preview — returns the file as blob."""
    metrics = _new_runtime_metrics(req, operation="preview-direct")
    queued_at_ns = time.perf_counter_ns() if metrics is not None else None
    try:
        accepted, plugins = _accept_report_snapshot(req, metrics=metrics)

        if unified_report_scheduler_enabled():
            job, _deduplicated = _report_jobs.submit(
                req.model_dump(by_alias=True),
                _run_preview_job,
                metrics=metrics,
                context=(accepted, plugins),
                fingerprint=f"preview:{accepted.request_signature}",
                kind="preview",
                requires_output=True,
                artifact_metadata={"requestSignature": accepted.request_signature},
            )
            artifact = await _await_document_job(job)
        else:
            artifact = await asyncio.to_thread(
                _run_runtime_operation,
                _create_preview_artifact,
                req,
                None,
                accepted=accepted,
                plugins=plugins,
                metrics=metrics,
                queued_at_ns=queued_at_ns,
            )
        preview_path = artifact["path"]

        return FileResponse(
            path=str(preview_path),
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={
                "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "X-Docx-Fields": artifact["fieldEngine"],
                "X-Report-Integrity": (
                    "verified" if artifact["integrity"].get("valid") else "unknown"
                ),
                "X-Request-Signature": artifact["requestSignature"],
                "X-Content-Signature": artifact["contentSignature"],
            },
            background=BackgroundTask(preview_path.unlink, missing_ok=True),
        )
    except HTTPException:
        raise
    except RuntimeError as exc:
        if "queue is full" in str(exc).casefold():
            raise HTTPException(429, str(exc)) from exc
        raise HTTPException(500, "Loi preview: PREVIEW_JOB_FAILED") from exc
    except Exception as exc:
        raise HTTPException(500, f"Loi preview: {exc}")


# ---------------------------------------------------------------------------
# Save generated report as template
# ---------------------------------------------------------------------------


@router.post("/reports/{report_id}/save-as-template")
async def save_report_as_template(report_id: str, req: SaveAsTemplateRequest):
    """Save a previously generated report DOCX as a reusable template."""
    # Check if we have the file path
    source_path = _last_generated.get(report_id)

    if not source_path or not source_path.exists():
        # Try from DB history
        db = get_db()
        report = db.get_report(report_id)
        if report and report.get("output_path"):
            source_path = Path(report["output_path"])

    if not source_path or not source_path.exists():
        raise HTTPException(404, "File bao cao khong ton tai hoac da bi xoa.")

    # Copy to templates directory
    safe_name = sanitize_filename(req.name or f"generated_{report_id}")
    report_type = req.report_type.value
    category_dir = TEMPLATES_DIR / report_type
    target = category_dir / safe_name
    counter = 1
    while target.exists():
        safe_name = f"{Path(safe_name).stem}_{counter}.docx"
        target = category_dir / safe_name
        counter += 1

    import shutil

    category_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(str(source_path), str(target))

    # Analyze
    analysis = analyze_template(target, report_type)

    # Register in DB
    db = get_db()
    tid = db.add_template(
        name=req.name.strip() or target.stem.replace("_", " ").title(),
        filename=safe_name,
        file_path=str(target),
        file_size=target.stat().st_size,
        file_hash=file_sha256(target),
        is_generated=True,
        has_tokens=analysis.get("has_tokens", False),
        template_mode=analysis.get("template_mode", "cover"),
        report_type=report_type,
        table_count=analysis.get("table_count", 0),
        heading_count=analysis.get("heading_count", 0),
        description=req.description,
        **_compatibility_fields(analysis),
    )
    if analysis.get("compatibility", {}).get(
        "status"
    ) != "incompatible" and not db.get_default_template(report_type):
        db.set_default_template(tid)

    return {
        "id": tid,
        "name": req.name,
        "filename": safe_name,
        "reportType": report_type,
        "analysis": analysis,
    }


# ---------------------------------------------------------------------------
# Report history
# ---------------------------------------------------------------------------


@router.get("/reports/history")
async def report_history():
    db = get_db()
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "reports": db.list_reports(limit=None),
    }


@router.get("/dashboard/summary")
async def dashboard_summary(days: int = 90):
    if days not in {30, 90, 180}:
        raise HTTPException(422, "days must be one of 30, 90, or 180")
    return get_db().dashboard_summary(days)
