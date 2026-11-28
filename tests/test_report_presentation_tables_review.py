"""Independent table-spec route parity; no complete prepared-budget claim."""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

import test_report_presentation_tables as references
from core import report_generator as generator
from docx import Document
from lxml import etree


class TableSpecExtractionIndependentTests(unittest.TestCase):
    def document(self, headers, route):
        document = Document()
        if route != "generic":
            table = document.add_table(rows=2, cols=len(headers))
            for index, value in enumerate(headers):
                table.cell(0, index).text = value
                table.cell(1, index).text = "prototype"
            generator._capture_template_prototypes(document)
        return document

    def test_generic_prototype_and_compact_routes_preserve_old_values_style_and_order(self):
        assets = [
            {"hostname": "e\u0301\r\nsecond\tcell", "ip": None, "os": 0},
            {},
            {"hostname": False, "ip": "", "os": []},
        ]
        cases = (
            (
                "_add_inventory_table",
                (assets, "Máy chủ"),
                ("STT", "Máy chủ", "Địa chỉ truy cập", "Phiên bản hệ điều hành"),
            ),
            (
                "_add_summary_table",
                (assets, "Máy trạm"),
                ("STT", "Máy trạm", "Kết quả rà soát đánh giá"),
            ),
            (
                "_add_detail_table",
                (
                    {
                        "findings": [
                            {
                                "classification": "needs_review",
                                "evidence": [{"value": "check only"}],
                            }
                        ]
                    },
                ),
                ("STT", "Hạng mục rà soát", "Kết quả rà soát"),
            ),
            (
                "_add_detail_table",
                ({"result": "Phát hiện mã độc", "notes": "Synthetic rootkit evidence"},),
                ("STT", "Hạng mục rà soát", "Kết quả rà soát"),
            ),
        )
        for route in ("generic", "prototype", "compact"):
            for fast_cell in ("0", "1"):
                for name, args, headers in cases:
                    with (
                        self.subTest(route=route, fast_cell=fast_cell, helper=name),
                        patch.dict(
                            os.environ,
                            {
                                "AUTO_REPORT_COMPACT_PROTOTYPE": "1" if route == "compact" else "0",
                                "AUTO_REPORT_FAST_CELL": fast_cell,
                            },
                        ),
                    ):
                        old = self.document(headers, route)
                        new = self.document(headers, route)
                        with references.reference_helpers():
                            getattr(generator, name)(old, *args)
                        target = (
                            "_create_table_from_blueprint"
                            if route == "compact"
                            else "_create_table_from_prototype"
                        )
                        with patch.object(
                            generator, target, wraps=getattr(generator, target)
                        ) as selected:
                            getattr(generator, name)(new, *args)
                        self.assertEqual(selected.call_count, 0 if route == "generic" else 1)
                        self.assertEqual(etree.tostring(new.element), etree.tostring(old.element))
                        self.assertEqual(new.tables[-1].rows[0].cells[0].text, "STT")
                        if name == "_add_inventory_table":
                            rows = [
                                [cell.text for cell in row.cells] for row in new.tables[-1].rows
                            ]
                            self.assertEqual(rows[1][0], "1")
                            self.assertEqual(rows[1][2:], ["", ""])
                            self.assertEqual(rows[3], ["3", "", "", ""])

    def test_unrecognized_asset_label_keeps_old_client_prototype_default_and_empty_rows(self):
        token = object()
        for name in ("_add_inventory_table", "_add_summary_table"):
            with (
                self.subTest(name=name),
                patch.object(generator, "_create_table") as create,
                patch.object(generator, "_style_table") as style,
            ):
                getattr(generator, name)(token, [], "custom label")
                old_rows = [["", "", "", ""]] if name == "_add_inventory_table" else [["", "", ""]]
                self.assertEqual(create.call_args.args[2], old_rows)
                self.assertEqual(
                    create.call_args.kwargs["prototype_key"],
                    "inventory_client" if name == "_add_inventory_table" else "summary_client",
                )
                self.assertEqual(style.call_args.kwargs, {"center_all": True})

    def test_table_spec_is_shallow_frozen_and_does_not_claim_a_canonical_budget_snapshot(self):
        # The old writer's arbitrary literal cell values remain intact. Nested
        # mutable values are deliberately not a sealed presentation measurement.
        nested = {"nested": ["before"]}
        spec = generator._plan_inventory_table([{"hostname": nested}], "Máy chủ")
        self.assertIs(spec.rows[0][1], nested)
        nested["nested"].append("after")
        self.assertEqual(spec.rows[0][1], {"nested": ["before", "after"]})
        for capability in ("authorize", "digest", "byte_length", "approved", "budget"):
            self.assertFalse(hasattr(spec, capability))


if __name__ == "__main__":
    unittest.main()
