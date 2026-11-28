"""Shared explicit-clock display qualification against the previous writer."""

import sys
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps/backend"))
from core import report_generator as generator
from core.report_display_values import format_assessment_period, ordered_template_tokens


def old_period(value, today):
    if not value:
        return f"Tháng {today.month:02d}/{today.year}"
    normalized = value.strip()
    for pattern in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%Y/%m/%d"):
        try:
            parsed = datetime.strptime(normalized, pattern)
            return f"Tháng {parsed.month:02d}/{parsed.year}"
        except ValueError:
            continue
    return normalized


class DisplayValuesTests(unittest.TestCase):
    def test_reference_date_semantics(self):
        today = date(2026, 12, 31)
        for value in (
            None,
            "",
            " ",
            "\t\n",
            "2026-10-23",
            "23/10/2026",
            "23-10-2026",
            "2026/10/23",
            " 2026-10-23 ",
            "2026-02-30",
            "e\u0301",
            "2026-1-2",
        ):
            with self.subTest(value=value):
                self.assertEqual(
                    format_assessment_period(value, today=today), old_period(value, today)
                )
                pairs = ordered_template_tokens(
                    title="{{ORGANIZATION}} e\u0301",
                    organization="{{ASSESSMENT_DATE}}",
                    assessment_date=value,
                    today=today,
                )
                expected = {
                    "{{TITLE}}": "{{ORGANIZATION}} e\u0301",
                    "{{ORGANIZATION}}": "{{ASSESSMENT_DATE}}",
                    "{{ASSESSMENT_DATE}}": value or str(today),
                    "{{ASSESSMENT_PERIOD}}": old_period(value, today),
                }
                self.assertEqual(pairs, tuple(expected.items()))

    def test_writer_retains_two_clock_reads_at_midnight(self):
        first, second = date(2026, 12, 31), date(2027, 1, 1)
        with (
            patch.object(generator, "date") as clock,
            patch.object(generator, "_iter_document_paragraphs", return_value=[object()]),
            patch.object(generator, "_replace_tokens_in_paragraph", return_value=True) as replace,
        ):
            clock.today.side_effect = [first, second]
            self.assertTrue(
                generator._replace_template_tokens(
                    object(), title="T", organization="O", assessment_date=None
                )
            )
            self.assertEqual(clock.today.call_count, 2)
            self.assertEqual(replace.call_args.args[1]["{{ASSESSMENT_DATE}}"], "2026-12-31")
            self.assertEqual(replace.call_args.args[1]["{{ASSESSMENT_PERIOD}}"], "Tháng 01/2027")

    def test_present_date_never_reads_clock(self):
        with patch.object(generator, "date", wraps=date) as clock:
            clock.today.side_effect = AssertionError("ambient clock")
            self.assertEqual(generator._format_assessment_period("2026-10-23"), "Tháng 10/2026")
            with patch.object(generator, "_iter_document_paragraphs", return_value=[]):
                self.assertFalse(
                    generator._replace_template_tokens(
                        object(), title="T", organization="O", assessment_date=" "
                    )
                )
            clock.today.assert_not_called()

    def test_planner_explicit_period_avoids_ambient_clock(self):
        with patch.object(
            generator, "_format_assessment_period", side_effect=AssertionError("ambient")
        ):
            operations = generator._plan_standard_report(
                {"servers": [], "clients": [], "metadata": {}},
                organization="Fixture",
                assessment_date=None,
                resolved_period="Tháng 02/1999",
            )
        self.assertTrue(
            any(
                getattr(op, "text", "") == "Thời gian thực hiện đánh giá: Tháng 02/1999."
                for op in operations
            )
        )

    def test_explicit_clock_and_exact_carriers(self):
        self.assertEqual(format_assessment_period(None, today=date(1999, 2, 3)), "Tháng 02/1999")
        for today in (None, datetime(2026, 1, 1), "2026-01-01"):
            with self.assertRaises(TypeError):
                format_assessment_period(None, today=today)
        with self.assertRaises(TypeError):
            ordered_template_tokens(
                title=object(), organization="", assessment_date=None, today=date(2026, 1, 1)
            )


if __name__ == "__main__":
    unittest.main()
