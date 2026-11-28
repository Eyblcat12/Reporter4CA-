"""Actual writer parity for a static contribution, never a whole-report gate."""

from __future__ import annotations

import io
import os
import subprocess
import sys
import unittest
import zipfile
from dataclasses import FrozenInstanceError, replace
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

from core import report_generator as writer
from core.malware_analysis.reporting.integrated_docx_profile_v2 import PROFILE_VERSION
from core.report_static_story_mutation import StaticStoryMutationError, mutate_static_stories
from core.report_template_facts import TemplateFactsError, dump_template_facts
from core.report_template_facts_compiler import _compile_observed_source, _paragraph_facts
from core.report_text_mutation import footer_total_candidate, ordered_token_replace
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from tests.test_report_template_facts import OFF, compiled_sources

PAIRS = (
    ("{{TITLE}}", "Title {{ORGANIZATION}}\r\nEnd"),
    ("{{ORGANIZATION}}", "Enterprise & X"),
    ("{{ASSESSMENT_DATE}}", "2026-10-23"),
    ("{{ASSESSMENT_PERIOD}}", "Tháng 10/2026"),
)


def compile_fixture(document):
    source = io.BytesIO()
    document.save(source)
    with patch.dict(os.environ, OFF):
        return _compile_observed_source(
            source.getvalue(),
            view="server_only",
            settings_profile="unprepared-compact-off-fast-off-v1",
            docx_profile=PROFILE_VERSION,
        )


def actual(compiled, pairs, tokens, footers):
    document = Document(io.BytesIO(compiled.prepared_bytes))
    changed = False
    if tokens:
        for paragraph in writer._iter_document_paragraphs(document):
            if writer._replace_tokens_in_paragraph(paragraph, dict(pairs)):
                changed = True
    count = writer._replace_literal_footer_page_totals(document) if footers else 0
    output = io.BytesIO()
    document.save(output)
    with zipfile.ZipFile(io.BytesIO(output.getvalue())) as archive:
        paragraphs, _ = _paragraph_facts(
            {name: archive.read(name) for name in archive.namelist()}, writer
        )
    return paragraphs, changed, count


class StaticStoryMutationWriterParityTests(unittest.TestCase):
    def assert_parity(self, compiled, pairs=PAIRS):
        for tokens, footers in ((False, False), (True, False), (False, True), (True, True)):
            with self.subTest(tokens=tokens, footers=footers):
                result = mutate_static_stories(
                    compiled.facts, pairs, replace_tokens=tokens, replace_footer_totals=footers
                )
                observed, changed, count = actual(compiled, pairs, tokens, footers)
                self.assertEqual(result.tokens_replaced, changed)
                self.assertEqual(result.footer_totals_replaced, count)
                expected = [
                    (
                        p.paragraph_id,
                        p.part_name,
                        tuple(r.read_text for r in p.direct_runs),
                        tuple((a.kind, a.text, a.direct_run_id) for a in p.display_atoms),
                    )
                    for p in observed
                ]
                self.assertEqual(
                    [
                        (
                            p.paragraph_id,
                            p.part_name,
                            tuple(r.read_text for r in p.direct_runs),
                            tuple((a.kind, a.text, a.direct_run_id) for a in p.display_atoms),
                        )
                        for p in result.paragraphs
                    ],
                    expected,
                )
                raw_bytes = [
                    "".join(a.text for a in p.display_atoms).encode("utf-8") for p in observed
                ]
                self.assertEqual([p.display_bytes for p in result.paragraphs], raw_bytes)
                self.assertEqual(result.display_byte_length, sum(map(len, raw_bytes)))
                self.assertEqual(result.paragraph_count, len(observed))
                with self.assertRaises(FrozenInstanceError):
                    result.display_byte_length = 0
                if result.paragraphs:
                    with self.assertRaises(FrozenInstanceError):
                        result.paragraphs[0].display_bytes = b""
        return result

    def test_actual_three_templates_match_writer_each_stage_and_combined(self):
        for view, (_, _, compiled) in compiled_sources().items():
            with self.subTest(view=view):
                self.assert_parity(compiled)

    def test_empty_direct_run_each_side_of_residual_and_aliased_linked_story(self):
        document = Document()
        for empty_first in (True, False):
            paragraph = document.add_paragraph()
            empty = OxmlElement("w:r")
            hyperlink = OxmlElement("w:hyperlink")
            residual_run = OxmlElement("w:r")
            text = OxmlElement("w:t")
            text.text = "H"
            residual_run.append(text)
            hyperlink.append(residual_run)
            for node in (empty, hyperlink) if empty_first else (hyperlink, empty):
                paragraph._p.append(node)
            paragraph.add_run("{{TITLE}}")
        header = document.sections[0].header.paragraphs[0]
        header.add_run("{{TITLE}}")
        document.add_section()
        compiled = compile_fixture(document)
        pairs = (("{{TITLE}}", "T{{TITLE}}"),)
        result = self.assert_parity(compiled, pairs)
        body = [p.display_bytes for p in result.paragraphs if p.part_name == "word/document.xml"]
        self.assertEqual(body[:2], [b"T{{TITLE}}H", b"HT{{TITLE}}"])
        header_result = next(p for p in result.paragraphs if p.part_name.startswith("word/header"))
        self.assertEqual(header_result.display_bytes, b"TT{{TITLE}}")
        original_body = [p for p in compiled.facts.paragraphs if p.part_name == "word/document.xml"]
        self.assertEqual(original_body[0].direct_runs[0].atom_start, 0)
        self.assertEqual(original_body[1].direct_runs[0].atom_start, 1)

    def test_split_token_controls_residual_noop_and_footer_unicode_digits(self):
        document = Document()
        paragraph = document.add_paragraph()
        run = paragraph.add_run("{{TI")
        run._r.append(OxmlElement("w:cr"))
        paragraph.add_run("TLE}}")
        paragraph = document.add_paragraph()
        paragraph.add_run("{{TI")
        paragraph.add_run("TLE}}")
        paragraph = document.add_paragraph()
        run = paragraph.add_run("A")
        for kind in (None, "page", "column"):
            br = OxmlElement("w:br")
            if kind:
                br.set(qn("w:type"), kind)
            run._r.append(br)
        run._r.append(OxmlElement("w:cr"))
        run.add_text("B\t{{TITLE}}")
        footer = document.sections[0].footer
        for value in (" 308 ", "\u2003²\u2003", "٣", "x3", ""):
            p = footer.add_paragraph()
            p.add_run("Trang / ")
            p.add_run(value)
            p.add_run(" 7 ")
        compiled = compile_fixture(document)
        self.assert_parity(compiled)
        self.assert_parity(compiled, (("absent", "unused"),))
        self.assertEqual(footer_total_candidate("\u2003²\u2003", "/\t"), "²")
        self.assertIsNone(footer_total_candidate("3", "/x"))
        self.assertEqual(ordered_token_replace("A", (("A", "B"), ("B", "C"))), "C")

    def test_bad_carriers_whole_field_forgeries_and_expansion_are_bounded(self):
        document = Document()
        document.add_paragraph("X")
        document.add_section()
        compiled = compile_fixture(document)
        facts = compiled.facts
        paragraph = next(p for p in facts.paragraphs if p.direct_runs)
        run = paragraph.direct_runs[0]
        for offset in (-1, True, len(paragraph.display_atoms) + 1):
            changed = replace(paragraph, direct_runs=(replace(run, atom_start=offset),))
            forged = replace(
                facts, paragraphs=tuple(changed if p is paragraph else p for p in facts.paragraphs)
            )
            with self.assertRaises(TemplateFactsError):
                dump_template_facts(forged)
            with self.assertRaises(StaticStoryMutationError):
                mutate_static_stories(forged, ())
        for pairs in ([("X", "Y")], ((True, "Y"),), (("X", "\x00"),), (("X", "\ud800"),)):
            with self.assertRaises(StaticStoryMutationError):
                mutate_static_stories(facts, pairs)
        with self.assertRaisesRegex(StaticStoryMutationError, "^STATIC_STORY_OUTPUT_LIMIT$"):
            mutate_static_stories(facts, (("X", "Y" * 65_536), ("Y", "Z" * 65_536)))

    def test_aggregate_expansion_denied_before_next_run_allocation(self):
        from core import report_static_story_mutation as mutation

        document = Document()
        document.add_paragraph("X")
        document.add_paragraph("X")
        compiled = compile_fixture(document)
        initial = sum(
            len(a.text.encode("utf-8")) for p in compiled.facts.paragraphs for a in p.display_atoms
        )
        with (
            patch.object(mutation, "MAX_STATIC_DISPLAY_BYTES", initial + 8),
            patch.object(mutation, "_written_run", wraps=mutation._written_run) as write_run,
        ):
            with self.assertRaisesRegex(StaticStoryMutationError, "^STATIC_STORY_OUTPUT_LIMIT$"):
                mutate_static_stories(compiled.facts, (("X", "YYYYYY"),))
        self.assertEqual(write_run.call_count, 1)

    def test_pure_module_cold_import_has_no_xml_docx_filesystem_dependencies(self):
        script = """import sys
sys.path.insert(0, 'apps/backend')
import core.report_static_story_mutation
for name in ('docx', 'lxml', 'pathlib', 'zipfile', 'core.report_generator'):
    assert name not in sys.modules, name
"""
        completed = subprocess.run(
            [sys.executable, "-S", "-c", script], cwd=ROOT, capture_output=True, text=True
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)


if __name__ == "__main__":
    unittest.main()
