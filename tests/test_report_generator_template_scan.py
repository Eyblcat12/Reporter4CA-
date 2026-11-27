"""The single-pass template scans return what the previous full scans returned.

``_detect_template_mode`` stops at the first decisive body element and
``_capture_template_prototypes`` reads each table's header row once. The
reference functions below are the previous bodies verbatim (only renamed and
bound to ``generator``); every repository template, the three bundled report
sources (FULL is a 46 MB document.xml with about 1,000 tables) and synthetic edge
documents must give identical modes, prototype XML, blueprints and flags.
"""

import sys
import unittest
from copy import deepcopy  # noqa: F401 - used by the verbatim reference body
from io import BytesIO
from pathlib import Path
from typing import Any  # noqa: F401 - used by the verbatim reference bodies
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend")]

from core import report_generator as generator  # noqa: E402
from core.report_generator import (  # noqa: E402,F401 - names of the reference bodies
    _LOGGER,
    TableBlueprint,
    UnsafeTableBlueprintError,
)
from lxml import etree  # noqa: E402

TEMPLATES = sorted(
    {
        *(ROOT / "apps/backend/templates").rglob("*.docx"),
        *(ROOT / "tests/fixtures/template_studio/synthetic_templates").glob("*.docx"),
    }
)


# --- previous implementation, verbatim apart from names --------------------
def reference_detect_template_mode(document: Any) -> str:
    modules = generator._docx_modules()
    qn = modules["qn"]
    body = document._element.body
    children = list(body)

    first_heading_index: int | None = None
    last_section_index = len(children)
    if children and children[-1].tag == qn("w:sectPr"):
        last_section_index = len(children) - 1

    table_count = 0
    heading_count = 0
    caption_count = 0
    non_empty_paragraphs = 0

    for index, child in enumerate(children[:last_section_index]):
        if child.tag != qn("w:p"):
            continue

        p_pr = child.find(qn("w:pPr"))
        p_style = p_pr.find(qn("w:pStyle")) if p_pr is not None else None
        style_id = p_style.get(qn("w:val")) if p_style is not None else ""
        text = "".join(child.itertext()).strip()

        if first_heading_index is None and style_id == "Heading1" and text:
            first_heading_index = index
            break

    if first_heading_index is None:
        return "cover"

    for child in children[first_heading_index:last_section_index]:
        if child.tag == qn("w:tbl"):
            table_count += 1
            continue

        if child.tag != qn("w:p"):
            continue

        p_pr = child.find(qn("w:pPr"))
        p_style = p_pr.find(qn("w:pStyle")) if p_pr is not None else None
        style_id = p_style.get(qn("w:val")) if p_style is not None else ""
        text = "".join(child.itertext()).strip()

        if text:
            non_empty_paragraphs += 1
        if style_id in {"Heading1", "Heading2", "Heading3"} and text:
            heading_count += 1
        if style_id == "Caption" and text:
            caption_count += 1

    if table_count > 0 or heading_count > 1 or caption_count > 0 or non_empty_paragraphs > 3:
        return "full"
    return "cover"


def reference_capture_template_prototypes(document: Any) -> None:
    prototype_specs = {
        "inventory_server": ("STT", "Máy chủ", "Địa chỉ truy cập", "Phiên bản hệ điều hành"),
        "inventory_client": ("STT", "Máy trạm", "Địa chỉ truy cập", "Phiên bản hệ điều hành"),
        "summary_server": ("STT", "Máy chủ", "Kết quả rà soát đánh giá"),
        "summary_client": ("STT", "Máy trạm", "Kết quả rà soát đánh giá"),
        "detail": ("STT", "Hạng mục rà soát", "Kết quả rà soát"),
        "remediation_client": ("STT", "Máy trạm", "Địa chỉ IP", "Trạng thái"),
        "ioc": ("STT", "Thông tin", "Chi tiết"),
    }

    compact_enabled = generator.compact_prototype_enabled()
    prototypes: dict[str, Any] = {}
    blueprints: dict[str, TableBlueprint] = {}
    for key, headers in prototype_specs.items():
        table = reference_find_table_by_headers(document, headers)
        if table is not None:
            prototypes[key] = deepcopy(table._tbl)
            if not compact_enabled:
                continue
            try:
                blueprints[key] = generator.compile_table_blueprint(table)
            except UnsafeTableBlueprintError:
                # Complex/custom tables deliberately remain on the exact legacy
                # XML path. This is a normal classifier outcome, not an error.
                continue
            except Exception as exc:
                # The feature is experimental and must never make an otherwise
                # valid template fail. Do not include exception text or table
                # content in logs because templates may contain sensitive data.
                _LOGGER.warning(
                    "Compact prototype compilation failed (%s); using legacy path.",
                    type(exc).__name__,
                )

    if prototypes:
        setattr(document, "_codex_table_prototypes", prototypes)
    setattr(document, "_reporter_compact_prototype_enabled", compact_enabled)
    setattr(document, "_reporter_table_blueprints", blueprints)


def reference_find_table_by_headers(document: Any, headers: tuple[str, ...]) -> Any | None:
    from docx.table import _Cell

    for table in document.tables:
        row = table._tbl.find(generator._docx_modules()["qn"]("w:tr"))
        if row is None:
            continue
        # Preserve first-row cell/grid-span text semantics without manufacturing
        # cached Table/Rows or recursive Row.cells closure cycles. Those wrappers
        # otherwise retain discarded template subtrees until cyclic GC runs and
        # make lxml detach each large table during trimming.
        current_headers = []
        for tc in row.tc_lst:
            source = tc
            while source.vMerge == "continue":
                source = source._tc_above
            text = _Cell(source, table).text.strip()
            current_headers.extend([text] * source.grid_span)
        if tuple(current_headers) == headers:
            return table
    return None


# --- comparison ------------------------------------------------------------


def _load(data):
    return generator._docx_modules()["Document"](BytesIO(data))


def _captured(document):
    prototypes = getattr(document, "_codex_table_prototypes", None)
    return (
        None
        if prototypes is None
        else [(key, etree.tostring(value)) for key, value in prototypes.items()],
        getattr(document, "_reporter_compact_prototype_enabled", "unset"),
        [(key, repr(value)) for key, value in getattr(document, "_reporter_table_blueprints", {}).items()],
    )


def _synthetic(*blocks):
    Document = generator._docx_modules()["Document"]
    document = Document()
    for kind, value in blocks:
        if kind == "heading":
            document.add_paragraph(value[1], style=value[0])
        elif kind == "text":
            document.add_paragraph(value)
        elif kind == "table":
            rows = value
            table = document.add_table(rows=len(rows), cols=len(rows[0]))
            for r, row in enumerate(rows):
                for c, text in enumerate(row):
                    table.cell(r, c).text = text
    output = BytesIO()
    document.save(output)
    return output.getvalue()


IOC = ("STT", "Thông tin", "Chi tiết")
DETAIL = ("STT", "Hạng mục rà soát", "Kết quả rà soát")
SYNTHETIC = {
    "no-heading": [("text", "a"), ("table", [IOC, ("1", "x", "y")])],
    "heading-then-table": [("heading", ("Heading 1", "H")), ("table", [IOC, ("1", "x", "y")])],
    "heading-only": [("heading", ("Heading 1", "H")), ("text", "one"), ("text", "")],
    "two-headings": [("heading", ("Heading 1", "H")), ("heading", ("Heading 2", "I"))],
    "caption": [("heading", ("Heading 1", "H")), ("heading", ("Caption", "C"))],
    "three-paragraphs": [("heading", ("Heading 1", "H")), ("text", "a"), ("text", "b")],
    "four-paragraphs": [("heading", ("Heading 1", "H")), ("text", "a"), ("text", "b"), ("text", "c")],
    "empty-heading-first": [("heading", ("Heading 1", "")), ("heading", ("Heading 1", "H")), ("text", "a")],
    "duplicate-headers-first-wins": [
        ("heading", ("Heading 1", "H")),
        ("table", [DETAIL, ("first", "x", "y")]),
        ("table", [IOC, ("ioc-first", "x", "y")]),
        ("table", [DETAIL, ("second", "x", "y")]),
        ("table", [IOC, ("ioc-second", "x", "y")]),
    ],
    "no-match": [("heading", ("Heading 1", "H")), ("table", [("A", "B"), ("1", "2")])],
}


class TemplateScanEquivalenceTests(unittest.TestCase):
    def check(self, data):
        for compact in (False, True):
            with patch.object(generator, "compact_prototype_enabled", return_value=compact):
                new, old = _load(data), _load(data)
                self.assertEqual(
                    generator._detect_template_mode(new), reference_detect_template_mode(old)
                )
                generator._capture_template_prototypes(new)
                reference_capture_template_prototypes(old)
                self.assertEqual(_captured(new), _captured(old))

    def test_repository_templates(self):
        self.assertGreaterEqual(len(TEMPLATES), 11)
        for path in TEMPLATES:
            with self.subTest(template=path.name):
                self.check(path.read_bytes())

    def test_synthetic_edge_documents(self):
        for name, blocks in SYNTHETIC.items():
            with self.subTest(case=name):
                self.check(_synthetic(*blocks))

    def test_first_matching_table_is_kept(self):
        document = _load(_synthetic(*SYNTHETIC["duplicate-headers-first-wins"]))
        generator._capture_template_prototypes(document)
        prototypes = document._codex_table_prototypes
        self.assertIn(b"ioc-first", etree.tostring(prototypes["ioc"]))
        self.assertIn(b"first", etree.tostring(prototypes["detail"]))
        self.assertNotIn(b"second", etree.tostring(prototypes["detail"]))

    def test_find_table_by_headers_is_unchanged(self):
        for path in TEMPLATES:
            document = _load(path.read_bytes())
            for headers in (IOC, DETAIL, ("missing",)):
                with self.subTest(template=path.name, headers=headers):
                    new = generator._find_table_by_headers(document, headers)
                    old = reference_find_table_by_headers(document, headers)
                    self.assertEqual(
                        None if new is None else new._tbl, None if old is None else old._tbl
                    )


if __name__ == "__main__":
    unittest.main()
