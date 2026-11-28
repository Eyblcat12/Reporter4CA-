"""Frozen pre-extraction owned formatter for output parity only.

Source: integrated_renderer_v2._extensions before pure emission extraction,
2026-10-23. Test reference deliberately independent of the replacement planner.
"""

import hashlib

from core.malware_analysis.domain.canonical import canonical_bytes
from core.malware_analysis.domain.lossless import ExactUtf8
from core.malware_analysis.reporting.exact_display import (
    MAX_TOTAL_DISPLAY_BYTES,
    MAX_TOTAL_PARAGRAPHS,
    exact_segment,
    literal_segment,
    make_paragraph,
    paragraph_display_bytes,
    validate_paragraph,
)
from core.malware_analysis.reporting.integrated_preparation_v2 import prepare_integrated_detail_v2
from core.malware_analysis.reporting.integrated_presentation_labels import _HEADINGS
from core.malware_analysis.reporting.integrated_renderer_v2 import (
    OWNED_LAYOUT_PROFILE,
    PREFIX_V2,
    RENDER_CONTRACT_V2,
    _bookmark_start,
    _control,
    _fail,
    _ioc_column_widths,
    _owned_paragraph,
    _reserved,
    _table_properties,
)
from docx.oxml import OxmlElement
from docx.oxml.ns import qn


def _literal(text):
    return make_paragraph((literal_segment(text),))


def _json(value):
    return canonical_bytes(value).decode("utf-8")


def reference_extensions(inputs, captures, body, parts):
    _reserved(parts)
    if type(captures) is not dict or set(captures) != {
        "asset_placeholders",
        "group_ends",
        "ioc_end",
    }:
        _fail("INTEGRATED_EXACT_CAPTURE_INVALID")
    if type(captures["asset_placeholders"]) is not dict or type(captures["group_ends"]) is not dict:
        _fail("INTEGRATED_EXACT_CAPTURE_INVALID")
    positions = {node: index for index, node in enumerate(body)}

    def location(node):
        if node is None or node.getparent() is not body or node not in positions:
            _fail("INTEGRATED_EXACT_CAPTURE_INVALID")
        return positions[node]

    content = inputs["content"]
    prepared = prepare_integrated_detail_v2(content)
    detail = prepared.public()
    projection = detail["projection"]
    inventory = {row.asset_id: row for row in content.context.rows}
    first, names = _bookmark_start(parts, len(projection["placements"]) + 1)
    physical = []
    auxiliary = []
    owned_bytes = 0

    def paragraph(record, owner, semantic, index, *, style=None):
        nonlocal owned_bytes
        record = validate_paragraph(record)
        displayed = paragraph_display_bytes(record)
        if (
            len(physical) >= MAX_TOTAL_PARAGRAPHS
            or len(displayed) > MAX_TOTAL_DISPLAY_BYTES - owned_bytes
        ):
            _fail("INTEGRATED_EXACT_OUTPUT_LIMIT")
        owned_bytes += len(displayed)
        physical.append(
            dict(
                owner=owner,
                semantic=semantic,
                index=index,
                display_byte_length=len(displayed),
                display_sha256=hashlib.sha256(displayed).hexdigest(),
            )
        )
        return _owned_paragraph(displayed.decode("utf-8"), style)

    def label(text, owner, semantic, index, *, style=None):
        record = _literal(text)
        auxiliary.append(
            dict(
                owner=owner,
                semantic=semantic,
                index=index,
                paragraph=record.model_dump(mode="json"),
            )
        )
        return paragraph(record, owner, semantic, index, style=style)

    result = []
    for offset, placement in enumerate(projection["placements"]):
        row = inventory[placement["asset_id"]]
        previous = captures["asset_placeholders"].get((row.type, row.asset_id))
        clean = previous is None
        if clean:
            previous = captures["group_ends"].get(row.type)
        tag = PREFIX_V2 + "asset:" + row.asset_id + ":" + content.snapshot.snapshot_id
        children = []
        if clean:
            children.append(
                label(row.hostname or row.asset_id, tag, "asset.heading", 0, style="Heading3")
            )
        children.append(
            label(
                "Phân tích mã độc" if content.binding.language == "vi" else "Malware analysis",
                tag,
                "analysis.heading",
                0,
                style="Heading4",
            )
        )
        children.append(
            label(
                f"{row.hostname} | {row.ip} | {row.type} | {row.asset_id}; relation: {placement['relation']}",
                tag,
                "asset.relation",
                0,
            )
        )
        if placement["relation"] in {"relevant_to", "suspected_on"}:
            children.append(
                label(
                    "Liên kết này không xác nhận mẫu đã thực thi hoặc thiết bị bị xâm nhập."
                    if content.binding.language == "vi"
                    else "This association does not establish sample execution or asset compromise.",
                    tag,
                    "asset.caveat",
                    0,
                )
            )
        for section_index, (semantic, records) in enumerate(
            detail["detail"]["semantic_paragraphs"].items()
        ):
            children.append(
                label(
                    _HEADINGS[content.binding.language][section_index],
                    tag,
                    semantic + ".heading",
                    0,
                    style="Heading5",
                )
            )
            children.extend(
                paragraph(record, tag, semantic, index) for index, record in enumerate(records)
            )
        result.append(
            dict(
                tag=tag,
                after=location(previous),
                node=_control(tag, children, first + offset),
                asset_id=row.asset_id,
                kind=row.type,
                clean=clean,
            )
        )
    tag = PREFIX_V2 + "ioc:" + content.context.report_context_id
    children = [
        label(
            "Chỉ dấu mã độc từ phân tích đã phê duyệt"
            if content.binding.language == "vi"
            else "Malware indicators (approved source)",
            tag,
            "ioc.heading",
            0,
            style="Heading2",
        )
    ]
    table = OxmlElement("w:tbl")
    widths = _ioc_column_widths(body, captures["ioc_end"])
    _table_properties(table, widths)
    headers = ["Indicator / original / canonical", "Role / assessment / origins", "Related assets"]
    # Refuse the complete physical lower bound before allocating a potentially
    # quadratic occurrence-by-placement table or any of its XML cells.
    occurrence_count = len(projection["indicator_occurrences"])
    minimum_cells = 3 + (
        occurrence_count * (8 + len(projection["placements"])) if occurrence_count else 3
    )
    if minimum_cells > MAX_TOTAL_PARAGRAPHS - len(physical):
        _fail("INTEGRATED_EXACT_OUTPUT_LIMIT")
    rows = [[[_literal(text)] for text in headers]]
    for occurrence in projection["indicator_occurrences"]:
        indicator = occurrence["indicator"]
        original = ExactUtf8.model_validate(indicator["original"])
        cells = [
            [
                _literal(
                    f"Snapshot: {content.snapshot.snapshot_id}; indicator: {indicator['id']}; type: {indicator['type']}"
                ),
                make_paragraph((literal_segment("Original: "), exact_segment(original))),
            ],
            [],
            [],
        ]
        if indicator["canonical"] is None:
            cells[0].append(_literal("Canonical: unavailable"))
        else:
            cells[0].append(
                make_paragraph(
                    (
                        literal_segment("Canonical: "),
                        exact_segment(ExactUtf8.model_validate(indicator["canonical"])),
                    )
                )
            )
        cells[0].append(
            _literal(
                "Status: "
                + indicator["normalization_status"]
                + "; normalization: "
                + indicator["normalization_version"]
            )
        )
        cells[1].extend(
            (
                _literal(
                    "Human role / disposition: "
                    + indicator["role"]
                    + " / "
                    + indicator["disposition"]
                ),
                _literal("Origin citation refs: " + _json(indicator["original_citation_ids"])),
                _literal(
                    "All designated/context citation refs: " + _json(indicator["citation_ids"])
                ),
                _literal("Citation labels: " + _json(occurrence["citation_labels"])),
            )
        )
        for placement in projection["placements"]:
            row = inventory[placement["asset_id"]]
            cells[2].append(
                _literal(
                    f"{row.asset_id} | {row.hostname} | {row.ip}; relation: {placement['relation']}"
                )
            )
        rows.append(cells)
    if len(rows) == 1:
        rows.append(
            [
                [_literal("No selected indicators")],
                [_literal("0 selected occurrences")],
                [_literal("No inferred indicators")],
            ]
        )
    for row_index, values in enumerate(rows):
        row_node = OxmlElement("w:tr")
        row_properties = OxmlElement("w:trPr")
        split = OxmlElement("w:cantSplit")
        split.set(qn("w:val"), "1" if row_index == 0 else "0")
        row_properties.append(split)
        if row_index == 0:
            repeat = OxmlElement("w:tblHeader")
            repeat.set(qn("w:val"), "1")
            row_properties.append(repeat)
        row_node.append(row_properties)
        for column, records in enumerate(values):
            cell = OxmlElement("w:tc")
            cell_properties = OxmlElement("w:tcPr")
            cell_width = OxmlElement("w:tcW")
            cell_width.set(qn("w:w"), str(widths[column]))
            cell_width.set(qn("w:type"), "dxa")
            cell_properties.append(cell_width)
            vertical = OxmlElement("w:vAlign")
            vertical.set(qn("w:val"), "top")
            if row_index == 0:
                shading = OxmlElement("w:shd")
                shading.set(qn("w:val"), "clear")
                shading.set(qn("w:fill"), "E7EEF5")
                cell_properties.append(shading)
            cell_properties.append(vertical)
            cell.append(cell_properties)
            for index, record in enumerate(records):
                auxiliary.append(
                    dict(
                        owner=tag,
                        semantic=f"ioc.cell.{row_index}.{column}",
                        index=index,
                        paragraph=record.model_dump(mode="json"),
                    )
                )
                cell_paragraph = paragraph(record, tag, f"ioc.cell.{row_index}.{column}", index)
                if row_index == 0:
                    keep = OxmlElement("w:keepNext")
                    keep.set(qn("w:val"), "1")
                    paragraph_properties = cell_paragraph.find(qn("w:pPr"))
                    paragraph_properties.insert(
                        1 if paragraph_properties.find(qn("w:pStyle")) is not None else 0, keep
                    )
                cell.append(cell_paragraph)
            row_node.append(cell)
        table.append(row_node)
    children.append(table)
    result.append(
        dict(
            tag=tag,
            after=location(captures["ioc_end"]),
            node=_control(tag, children, first + len(result)),
            asset_id=None,
            kind="ioc",
            clean=False,
        )
    )
    generated = ["REPX" + hashlib.sha256(item["tag"].encode()).hexdigest()[:32] for item in result]
    if len(set(generated)) != len(generated) or names.intersection(generated):
        _fail("INTEGRATED_EXACT_BOOKMARK_INVALID")
    prepared_body = dict(
        contract=RENDER_CONTRACT_V2,
        owned_layout_profile=OWNED_LAYOUT_PROFILE,
        ioc_column_widths=list(widths),
        detail=detail,
        auxiliary_paragraphs=auxiliary,
        physical_paragraphs=physical,
        placements=[
            {key: value for key, value in item.items() if key != "node"} for item in result
        ],
    )
    encoded = canonical_bytes(prepared_body)
    return result, dict(
        owned_layout_profile=OWNED_LAYOUT_PROFILE,
        ioc_column_widths=list(widths),
        prepared_sha256=hashlib.sha256(encoded).hexdigest(),
        prepared_size_bytes=len(encoded),
        physical_paragraphs=physical,
        detail_digest=detail["detail_digest"],
        selected_payload_digest=detail["selected_payload_digest"],
        projection_digest=detail["projection_digest"],
        counts=projection["counts"],
    )
