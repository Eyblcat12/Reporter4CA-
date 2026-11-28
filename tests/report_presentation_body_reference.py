"""Independent pre-body-extraction formatter reference.

Copied from source SHA256: 61cb89975bfa12d75f704de0cc1ffe0dbe6b9cf6f9107a482ee00a6072d140dd.
Integration with v2.3.3 (6471b87): the STT column is 14 mm and the widest
column gives up the 2 mm, as in that release's helpers.
Uses the already-qualified low-level writer, never a recording document.
"""

from __future__ import annotations

from typing import Any

from core.report_generator import (
    ASSESSMENT_APPROACHES,
    DEFAULT_RECOMMENDATIONS,
    DEFAULT_TEXT_VALUE,
    METHOD_CHECKLIST_ITEMS,
    TOOLS_USED,
    _add_blank_paragraph,
    _add_body_paragraph,
    _add_detail_table,
    _add_heading,
    _add_inventory_table,
    _add_list_paragraph,
    _add_summary_table,
    _create_table,
    _format_assessment_period,
    _has_confirmed_anomaly,
    _normalize_organization_name,
    _report_assets,
    _style_table,
    is_malware_remediation_candidate,
)


def _add_overview_section(
    document: Any,
    data: dict[str, Any],
    *,
    organization: str,
    assessment_date: str | None,
    include_servers: bool = True,
    include_clients: bool = True,
) -> None:
    org_label = _normalize_organization_name(organization)

    _add_heading(document, "Tổng quan", level=1)
    _add_heading(document, "Phạm vi và mục đích thực hiện", level=2)
    _add_body_paragraph(
        document, f"Thời gian thực hiện đánh giá: {_format_assessment_period(assessment_date)}."
    )
    if include_servers:
        _add_body_paragraph(
            document, f"Thực hiện đánh giá các máy chủ do phía {org_label} cung cấp:"
        )
        _add_inventory_table(document, data.get("servers", []), "Máy chủ")
        _add_blank_paragraph(document)
    if include_clients:
        _add_body_paragraph(
            document, f"Thực hiện đánh giá các máy trạm do phía {org_label} cung cấp:"
        )
        _add_inventory_table(document, data.get("clients", []), "Máy trạm")
        _add_blank_paragraph(document)

    _add_heading(document, "Phương pháp thực hiện", level=2)
    _add_body_paragraph(document, "Checklist công việc thực hiện trong quá trình kiểm tra:")
    for item, level in METHOD_CHECKLIST_ITEMS:
        _add_list_paragraph(document, item, num_id=25, level=level)

    _add_body_paragraph(document, "Công cụ sử dụng:")
    for tool in TOOLS_USED:
        _add_list_paragraph(document, tool, num_id=26)

    _add_body_paragraph(document, "Các cách thức thực hiện:")
    for approach in ASSESSMENT_APPROACHES:
        _add_list_paragraph(document, approach, num_id=27)


def _add_results_section(
    document: Any,
    data: dict[str, Any],
    *,
    include_servers: bool = True,
    include_clients: bool = True,
) -> None:
    servers = data.get("servers", [])
    clients = data.get("clients", [])

    _add_heading(document, "Kết quả", level=1)

    if include_servers:
        _add_heading(document, "Đánh giá chung đối với máy chủ", level=2)
        _add_body_paragraph(document, "Kết quả được mô tả sơ lược trong bảng sau:")
        _add_summary_table(document, servers, "Máy chủ")

    if include_clients:
        _add_heading(document, "Đánh giá chung với các máy trạm", level=2)
        _add_body_paragraph(document, "Kết quả được mô tả sơ lược trong bảng sau:")
        _add_summary_table(document, clients, "Máy trạm")

    if include_servers:
        _add_heading(document, "Chi tiết kết quả CA các máy chủ", level=2)
        if not servers:
            _add_body_paragraph(document, "Chưa có dữ liệu máy chủ để trình bày chi tiết.")
        for asset in servers:
            _add_heading(
                document,
                f"Kết quả thực hiện CA trên máy chủ {asset.get('hostname', DEFAULT_TEXT_VALUE)}",
                level=3,
            )
            _add_detail_table(document, asset=asset)

    if include_clients:
        _add_heading(document, "Chi tiết kết quả CA các máy trạm", level=2)
        if not clients:
            _add_body_paragraph(document, "Chưa có dữ liệu máy trạm để trình bày chi tiết.")
        for asset in clients:
            _add_heading(
                document,
                f"Kết quả thực hiện CA trên máy trạm {asset.get('hostname', DEFAULT_TEXT_VALUE)}",
                level=3,
            )
            _add_detail_table(document, asset=asset)


def _add_investigation_section(
    document: Any,
    data: dict[str, Any],
    *,
    include_servers: bool = True,
    include_clients: bool = True,
    integrated_captures: Any | None = None,
    asset_ids_by_kind: Any | None = None,
) -> None:
    servers, clients = _report_assets(data)
    _add_heading(document, "Phân tích điều tra", level=1)
    if include_servers:
        _add_heading(document, "Phân tích điều tra máy chủ", level=2)
        end = _add_investigation_assets(
            document,
            servers,
            "máy chủ",
            integrated_captures=integrated_captures,
            asset_kind="server",
            asset_ids=(asset_ids_by_kind["server"] if asset_ids_by_kind is not None else None),
        )
        if integrated_captures is not None:
            integrated_captures["group_ends"]["server"] = end
    if include_clients:
        _add_heading(document, "Phân tích điều tra máy trạm", level=2)
        end = _add_investigation_assets(
            document,
            clients,
            "máy trạm",
            integrated_captures=integrated_captures,
            asset_kind="client",
            asset_ids=(asset_ids_by_kind["client"] if asset_ids_by_kind is not None else None),
        )
        if integrated_captures is not None:
            integrated_captures["group_ends"]["client"] = end


def _add_investigation_assets(
    document: Any,
    assets: list[dict[str, Any]],
    scope_label: str,
    *,
    integrated_captures: Any | None = None,
    asset_kind: str | None = None,
    asset_ids: Any | None = None,
) -> Any:
    # UUIDs come from the reconstructed inventory in validated loop order.
    # Object identity only joins that original loop to its filtered subset;
    # display names and post-render paragraph positions never select an asset.
    uuid_by_object = (
        {id(asset): asset_id for asset, asset_id in zip(assets, asset_ids, strict=True)}
        if integrated_captures is not None
        else None
    )
    anomalous_assets = [asset for asset in assets if _has_confirmed_anomaly(asset)]
    if not anomalous_assets:
        paragraph = _add_body_paragraph(
            document,
            f"Không ghi nhận {scope_label} có dấu hiệu bất thường cần phân tích điều tra.",
        )
        return paragraph._p
    end = None
    for asset in anomalous_assets:
        _add_heading(document, str(asset.get("hostname") or DEFAULT_TEXT_VALUE), level=3)
        paragraph = _add_body_paragraph(
            document,
            "Nội dung phân tích điều tra do người thực hiện bổ sung.",
        )
        end = paragraph._p
        if integrated_captures is not None:
            integrated_captures["asset_placeholders"][(asset_kind, uuid_by_object[id(asset)])] = end
    return end


def _add_remediation_section(
    document: Any,
    data: dict[str, Any],
    *,
    include_servers: bool = True,
    include_clients: bool = True,
) -> None:
    servers, clients = _report_assets(data)
    _add_heading(document, "Gỡ bỏ mã độc", level=1)
    if include_servers:
        _add_heading(document, "Gỡ bỏ mã độc trên máy chủ", level=2)
        _add_malware_remediation_table(document, servers, "Máy chủ")
    if include_clients:
        _add_heading(document, "Gỡ bỏ mã độc trên máy trạm", level=2)
        _add_malware_remediation_table(document, clients, "Máy trạm")


def _add_malware_remediation_table(
    document: Any,
    assets: list[dict[str, Any]],
    asset_label: str,
) -> None:
    malware_assets = [asset for asset in assets if is_malware_remediation_candidate(asset)]
    if not malware_assets:
        _add_body_paragraph(
            document,
            f"Không ghi nhận {asset_label.lower()} có mã độc cần thực hiện gỡ bỏ.",
        )
        return

    rows = [
        [
            str(index),
            str(asset.get("hostname") or DEFAULT_TEXT_VALUE),
            str(asset.get("ip") or DEFAULT_TEXT_VALUE),
            "Chưa cập nhật trạng thái gỡ bỏ.",
        ]
        for index, asset in enumerate(malware_assets, start=1)
    ]

    table = _create_table(
        document,
        ["STT", asset_label, "Địa chỉ IP", "Trạng thái"],
        rows,
        prototype_key="remediation_client",
        column_widths_mm=[14, 50, 34, 62],
    )
    _style_table(table, center_all=True)


def _add_ioc_section(
    document: Any,
    data: dict[str, Any],
    *,
    include_servers: bool = True,
    include_clients: bool = True,
    integrated_captures: Any | None = None,
) -> None:
    from core.threat_intelligence import collect_iocs

    servers, clients = _report_assets(data)
    assets = [*(servers if include_servers else []), *(clients if include_clients else [])]
    rows = [
        [
            str(index),
            item["value"],
            f"{item['type']} · {'valid' if item['valid'] else 'invalid'} · {', '.join(item['sources'])}",
        ]
        for index, item in enumerate(collect_iocs(data.get("metadata") or {}, assets), start=1)
    ]
    _add_heading(document, "Indicators of compromise (IoCs)", level=1)
    table = _create_table(
        document,
        ["STT", "Thông tin", "Chi tiết"],
        rows or [["1", "", ""]],
        prototype_key="ioc",
        column_widths_mm=[14, 38, 108],
    )
    _style_table(table, left_align_columns={1, 2})
    if integrated_captures is not None:
        integrated_captures["ioc_end"] = table._tbl


def _add_recommendations_section(
    document: Any,
    *,
    include_servers: bool = True,
    include_clients: bool = True,
) -> None:
    _add_heading(document, "Khuyến nghị & khắc phục", level=1)
    for item in DEFAULT_RECOMMENDATIONS:
        normalized = item.lower()
        if not include_servers and "máy chủ" in normalized:
            continue
        if not include_clients and "máy trạm" in normalized:
            continue
        _add_list_paragraph(document, item, num_id=22)
