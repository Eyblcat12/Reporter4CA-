"""Independent baseline budget carrier and physical-byte checks."""

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core.report_baseline_ledger import BaselineLedgerError, measure_baseline
from core.report_presentation import ParagraphSpec, TableSpec
from docx import Document

from tests.test_report_static_story_mutation import compile_fixture


class BaselineLedgerIndependentReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.facts = compile_fixture(Document()).facts

    def test_foreign_field_callbacks_never_run(self):
        class Foreign:
            def __eq__(self, other):
                raise AssertionError("equality callback")

            def __hash__(self):
                raise AssertionError("hash callback")

            def __iter__(self):
                raise AssertionError("iterator callback")

            def __str__(self):
                raise AssertionError("string callback")

        class TupleSubclass(tuple):
            def __iter__(self):
                raise AssertionError("tuple iterator callback")

        from dataclasses import replace

        table = TableSpec(("A",), (("B",),), None, None)
        for operation in (
            replace(table, headers=TupleSubclass(("A",))),
            replace(table, rows=TupleSubclass((("B",),))),
            replace(table, left_align_columns=Foreign()),
            replace(table, column_widths_mm=Foreign()),
            replace(table, center_all=Foreign()),
            replace(table, rows=((Foreign(),),)),
            ParagraphSpec(Foreign(), ""),
        ):
            with self.assertRaises(BaselineLedgerError):
                measure_baseline((operation,), self.facts)

    def test_unicode_byte_boundary_and_none_cell_physical_paragraph(self):
        # Exactly 128 KiB in UTF-8; CRLF remains two breaks after writer normalization.
        text = "\U0001f600" * 32767 + "\r\n\tX"
        ledger = measure_baseline((ParagraphSpec("body", text),), self.facts)
        self.assertEqual(ledger.display_byte_length, 131072)
        self.assertEqual(ledger.paragraphs[0].display_bytes[-4:], b"\n\n\tX")
        with self.assertRaises(BaselineLedgerError):
            measure_baseline((ParagraphSpec("body", text + "x"),), self.facts)
        ledger = measure_baseline((TableSpec(("A", "B"), ((None, ""),), None, None),), self.facts)
        self.assertEqual(ledger.paragraph_count, 4)
        self.assertEqual(ledger.display_byte_length, 2)
        self.assertEqual(
            [(p.row_index, p.column_index) for p in ledger.paragraphs],
            [(0, 0), (0, 1), (1, 0), (1, 1)],
        )
