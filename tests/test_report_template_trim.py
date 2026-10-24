"""Template trimming preserves retained XML and node identity on actual sources."""

import hashlib
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core import report_generator as generator
from docx import Document
from docx.oxml.ns import qn
from lxml import etree


def historical_trim(document):
    body = document._element.body
    children = list(body)
    end = len(children) - int(bool(children) and children[-1].tag == qn("w:sectPr"))
    for index, child in enumerate(children[:end]):
        if child.tag != qn("w:p"):
            continue
        props = child.find(qn("w:pPr"))
        style = props.find(qn("w:pStyle")) if props is not None else None
        if (
            style is not None
            and style.get(qn("w:val")) == "Heading1"
            and "".join(child.itertext()).strip()
        ):
            for removed in children[index:end]:
                body.remove(removed)
            return


class TemplateTrimTests(unittest.TestCase):
    def test_actual_three_sources_preserve_exact_xml_and_cover_section_objects(self):
        views = set()
        for view, path in generator.bundled_template_sources(ROOT / "apps/backend/templates"):
            if view.value not in {"full", "server_only", "client_only"}:
                continue
            source = path.read_bytes()
            original = Document(io.BytesIO(source))
            actual = Document(io.BytesIO(source))
            generator._clear_cached_toc_result(original)
            generator._clear_cached_toc_result(actual)
            body = actual._element.body
            first, section = body[0], body[-1]
            with self.subTest(view=view.value):
                historical_trim(original)
                generator._trim_template_body(actual)
                self.assertEqual(etree.tostring(body), etree.tostring(original._element.body))
                self.assertIs(body[0], first)
                self.assertIs(body[-1], section)
                self.assertEqual(
                    hashlib.sha256(path.read_bytes()).digest(), hashlib.sha256(source).digest()
                )
            views.add(view.value)
        self.assertEqual(views, {"full", "server_only", "client_only"})

    def test_empty_heading_and_no_final_section_keep_historical_behavior(self):
        for heading_text, final_section in (
            ("", True),
            ("   ", False),
            ("Report", False),
            ("Report", True),
        ):
            original = Document()
            original.add_paragraph("Cover")
            original.add_paragraph(heading_text, style="Heading 1")
            original.add_paragraph("Removed content")
            if not final_section:
                original._element.body.remove(original._element.body[-1])
            original._element.body.set("test-attribute", "keep")
            original._element.body.tail = "tail"
            actual = Document()
            actual._element.replace(
                actual._element.body,
                etree.fromstring(etree.tostring(original._element.body, with_tail=False)),
            )
            actual._element.body.tail = "tail"
            # Both operations must leave unusual body attributes/tail unchanged.
            with self.subTest(heading=heading_text, final_section=final_section):
                historical_trim(original)
                generator._trim_template_body(actual)
                self.assertEqual(
                    etree.tostring(actual._element.body), etree.tostring(original._element.body)
                )

    def test_header_scan_preserves_actual_prototype_xml_without_rows_cache(self):
        def previous(document, headers):
            for table in document.tables:
                if (
                    table.rows
                    and tuple(cell.text.strip() for cell in table.rows[0].cells) == headers
                ):
                    return table
            return None

        for view, path in generator.bundled_template_sources(ROOT / "apps/backend/templates"):
            if view.value not in {"full", "server_only", "client_only"}:
                continue
            source = path.read_bytes()
            original = Document(io.BytesIO(source))
            actual = Document(io.BytesIO(source))
            with patch.object(generator, "_find_table_by_headers", side_effect=previous):
                generator._capture_template_prototypes(original)
            generator._capture_template_prototypes(actual)

            def captured(document):
                return {
                    key: etree.tostring(value)
                    for key, value in document._codex_table_prototypes.items()
                }

            with self.subTest(view=view.value):
                self.assertEqual(captured(original), captured(actual))
                self.assertEqual(etree.tostring(original.element), etree.tostring(actual.element))

    def test_header_scan_matches_span_text_and_skips_empty_tables(self):
        from docx.oxml import OxmlElement

        document = Document()
        document.add_table(rows=0, cols=2)
        table = document.add_table(rows=2, cols=3)
        table.cell(0, 0).merge(table.cell(0, 1)).text = "  Merged header  "
        table.cell(0, 2).text = " Tail\nvalue "
        expected = tuple(cell.text.strip() for cell in table.rows[0].cells)
        actual = generator._find_table_by_headers(document, expected)
        self.assertIs(actual._tbl, table._tbl)
        self.assertNotIn("rows", actual.__dict__)
        self.assertIsNone(generator._find_table_by_headers(document, ("absent",)))
        # A first-row continuation is malformed; preserve the prior error rather
        # than silently inventing header text or matching another table.
        marker = OxmlElement("w:vMerge")
        table._tbl.tr_lst[0].tc_lst[0].get_or_add_tcPr().append(marker)
        with self.assertRaises(ValueError):
            tuple(cell.text for cell in table.rows[0].cells)
        with self.assertRaises(ValueError):
            generator._find_table_by_headers(document, expected)

    def test_header_scan_preserves_omitted_grid_positions(self):
        from docx.oxml import OxmlElement

        document = Document()
        table = document.add_table(rows=1, cols=3)
        table.cell(0, 1).text = " middle "
        row = table._tbl.tr_lst[0]
        row.remove(row.tc_lst[-1])
        row.remove(row.tc_lst[0])
        props = row.get_or_add_trPr()
        for name in ("w:gridBefore", "w:gridAfter"):
            marker = OxmlElement(name)
            marker.set(qn("w:val"), "1")
            props.append(marker)
        expected = tuple(cell.text.strip() for cell in table.rows[0].cells)
        self.assertEqual(expected, ("middle",))
        self.assertIs(generator._find_table_by_headers(document, expected)._tbl, table._tbl)
