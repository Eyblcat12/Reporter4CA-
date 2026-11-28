"""Independent adversarial topology and preallocation probes."""

import sys
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]
from core import report_static_story_mutation as mutation
from core.report_template_facts import TemplateFactsError, dump_template_facts
from docx import Document
from docx.oxml import OxmlElement

from tests.test_report_static_story_mutation import actual, compile_fixture


class StaticStoryIndependentReviewTests(unittest.TestCase):
    def test_multiple_empty_boundaries_survive_repeated_linked_visits(self):
        document = Document()
        p = document.sections[0].header.paragraphs[0]
        p.add_run("")
        for value in ("LEFT", "RIGHT"):
            hyperlink = OxmlElement("w:hyperlink")
            run = OxmlElement("w:r")
            text = OxmlElement("w:t")
            text.text = value
            run.append(text)
            hyperlink.append(run)
            p._p.append(hyperlink)
            p.add_run("")
        p.add_run("X")
        document.add_section()
        document.add_section()
        compiled = compile_fixture(document)
        pairs = (("X", "X\r\n\t"),)
        result = mutation.mutate_static_stories(compiled.facts, pairs)
        observed, changed, count = actual(compiled, pairs, True, True)
        self.assertEqual(result.tokens_replaced, changed)
        self.assertEqual(result.footer_totals_replaced, count)
        self.assertEqual(
            [p.display_bytes for p in result.paragraphs],
            ["".join(a.text for a in p.display_atoms).encode() for p in observed],
        )
        header = next(p for p in result.paragraphs if p.part_name.startswith("word/header"))
        self.assertEqual(header.display_bytes, b"X\n\n\t\n\n\t\n\n\tLEFTRIGHT")
        p = next(p for p in compiled.facts.paragraphs if p.part_name.startswith("word/header"))
        # A shifted empty run must not cross the next run's physical boundary.
        runs = list(p.direct_runs)
        runs[0] = replace(runs[0], atom_start=2)
        forged = replace(
            compiled.facts,
            paragraphs=tuple(
                replace(x, direct_runs=tuple(runs)) if x is p else x
                for x in compiled.facts.paragraphs
            ),
        )
        with self.assertRaises(TemplateFactsError):
            dump_template_facts(forged)

    def test_footer_original_preceding_and_existing_field_result(self):
        document = Document()
        p = document.sections[0].footer.paragraphs[0]
        p.add_run("/ ")
        field = p.add_run("\u2003²\u2003")
        begin = OxmlElement("w:fldChar")
        from docx.oxml.ns import qn

        begin.set(qn("w:fldCharType"), "begin")
        field._r.insert(0, begin)
        p.add_run("٣")
        p.add_run(" /\t")
        p.add_run("１２")
        compiled = compile_fixture(document)
        result = mutation.mutate_static_stories(compiled.facts, ())
        observed, _, count = actual(compiled, (), True, True)
        self.assertEqual(count, 2)
        self.assertEqual(result.footer_totals_replaced, count)
        self.assertEqual(
            [p.display_bytes for p in result.paragraphs],
            ["".join(a.text for a in p.display_atoms).encode() for p in observed],
        )

    def test_residual_bytes_deny_before_direct_run_rewrite(self):
        document = Document()
        p = document.add_paragraph("X")
        hyperlink = OxmlElement("w:hyperlink")
        run = OxmlElement("w:r")
        text = OxmlElement("w:t")
        text.text = "R" * 50
        run.append(text)
        hyperlink.append(run)
        p._p.append(hyperlink)
        compiled = compile_fixture(document)
        with (
            patch.object(mutation, "MAX_STATIC_PARAGRAPH_BYTES", 60),
            patch.object(mutation, "_written_run", wraps=mutation._written_run) as write,
        ):
            with self.assertRaisesRegex(
                mutation.StaticStoryMutationError, "STATIC_STORY_OUTPUT_LIMIT"
            ):
                mutation.mutate_static_stories(compiled.facts, (("X", "Y" * 20),))
        write.assert_not_called()
