"""Independent dynamic-body extraction review; no complete package-budget claim."""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

import report_presentation_body_reference as reference
from core import report_generator as generator
from core.report_presentation import CaptureSpec, TableSpec
from docx import Document
from lxml import etree
from test_malware_analysis_integrated_generator import GENERATOR_OPTIONS, legacy_data


def empty_captures():
    return {"asset_placeholders": {}, "group_ends": {}, "ioc_end": None}


def old_standard(document, data, *, servers=True, clients=True):
    scope = dict(include_servers=servers, include_clients=clients)
    reference._add_overview_section(
        document, data, organization="Fixture", assessment_date="2026-10-23", **scope
    )
    reference._add_results_section(document, data, **scope)
    reference._add_investigation_section(document, data, **scope)
    reference._add_remediation_section(document, data, **scope)
    reference._add_ioc_section(document, data, **scope)
    reference._add_recommendations_section(document, **scope)


class StandardBodyIndependentReviewTests(unittest.TestCase):
    def test_planning_never_advances_row_progress_and_writer_keeps_old_row_sequence(self):
        data = generator.evaluate_payload(legacy_data())
        for servers, clients in ((True, True), (True, False), (False, True)):
            old, new = Document(), Document()
            old_tracker, new_tracker = Mock(), Mock()
            with patch.dict(os.environ, GENERATOR_OPTIONS):
                token = generator._CURRENT_BUILD_TRACKER.set(old_tracker)
                try:
                    old_standard(old, data, servers=servers, clients=clients)
                finally:
                    generator._CURRENT_BUILD_TRACKER.reset(token)
                token = generator._CURRENT_BUILD_TRACKER.set(new_tracker)
                try:
                    check = Mock()
                    plan = generator._plan_standard_report(
                        data,
                        organization="Fixture",
                        assessment_date="2026-10-23",
                        include_servers=servers,
                        include_clients=clients,
                        check_cancelled=check,
                    )
                    check.assert_called()
                    new_tracker.assert_not_called()
                    self.assertEqual(new_tracker.mock_calls, [])
                    generator._render_presentation(new, plan)
                finally:
                    generator._CURRENT_BUILD_TRACKER.reset(token)
            self.assertGreater(len(old_tracker.advance.call_args_list), 0)
            self.assertEqual(new_tracker.mock_calls, old_tracker.mock_calls)
            self.assertEqual(etree.tostring(new.element), etree.tostring(old.element))

    def test_real_writer_cancellation_remains_active_after_pure_preparation(self):
        data = generator.evaluate_payload(legacy_data())
        plan = generator._plan_standard_report(
            data, organization="Fixture", assessment_date="2026-10-23"
        )

        class Cancelled(Exception):
            pass

        calls = []

        def cancelled():
            calls.append(None)
            raise Cancelled()

        tracker = generator._BuildWorkTracker(
            estimated_rows=500,
            check_cancelled=cancelled,
            on_progress=None,
            metrics=None,
            batch_size=25,
        )
        token = generator._CURRENT_BUILD_TRACKER.set(tracker)
        try:
            with patch.dict(os.environ, GENERATOR_OPTIONS), self.assertRaises(Cancelled):
                generator._render_presentation(Document(), plan)
        finally:
            generator._CURRENT_BUILD_TRACKER.reset(token)
        self.assertEqual(tracker.completed_rows, 25)
        self.assertEqual(len(calls), 1)

    def test_mixed_clean_anomalous_uuid_anchors_and_empty_group_keep_exact_physical_nodes(self):
        assets = [
            dict(hostname="duplicate", ip="192.0.2.1", result=value)
            for value in (
                "Không phát hiện",
                "Phát hiện mã độc",
                "Không phát hiện",
                "Phát hiện mã độc",
            )
        ]
        ids = [uuid4() for _ in assets]
        data = {"servers": assets, "clients": [], "metadata": {}}
        old, new = Document(), Document()
        old_caps, new_caps = empty_captures(), empty_captures()
        kwargs = dict(asset_ids_by_kind={"server": ids, "client": []})
        reference._add_investigation_section(old, data, integrated_captures=old_caps, **kwargs)
        generator._add_investigation_section(new, data, integrated_captures=new_caps, **kwargs)
        self.assertEqual(etree.tostring(new.element), etree.tostring(old.element))
        self.assertEqual(
            list(new_caps["asset_placeholders"]), [("server", ids[1]), ("server", ids[3])]
        )
        children = list(new.element.body)
        for key, element in new_caps["asset_placeholders"].items():
            old_index = list(old.element.body).index(old_caps["asset_placeholders"][key])
            self.assertIs(element, children[old_index])
        for kind in ("server", "client"):
            old_index = list(old.element.body).index(old_caps["group_ends"][kind])
            self.assertIs(new_caps["group_ends"][kind], children[old_index])
        self.assertIn(
            "Không ghi nhận máy trạm", "".join(new_caps["group_ends"]["client"].itertext())
        )
        plan = generator._plan_standard_report(
            data,
            organization="Fixture",
            assessment_date="2026-10-23",
            capture_integrated=True,
            **kwargs,
        )
        captures = [op.anchor for op in plan if type(op) is CaptureSpec]
        self.assertEqual(
            [anchor.asset_id for anchor in captures if anchor.kind == "asset_placeholder"],
            [ids[1], ids[3]],
        )
        self.assertEqual(captures[-1].kind, "ioc_end")

    def test_remaining_table_values_defaults_styles_and_collector_scope_preserve_old_calls(self):
        assets = [
            dict(
                hostname=None,
                ip="",
                result="Phát hiện mã độc",
                findings=[
                    dict(
                        classification="anomaly",
                        category="malware",
                        evidence=[{"value": "fixture"}],
                    )
                ],
            )
        ]
        old, new = Document(), Document()
        with (
            patch.object(reference, "_create_table", wraps=generator._create_table) as old_create,
            patch.object(reference, "_style_table", wraps=generator._style_table) as old_style,
        ):
            reference._add_malware_remediation_table(old, assets, "Máy chủ")
        with (
            patch.object(generator, "_create_table", wraps=generator._create_table) as new_create,
            patch.object(generator, "_style_table", wraps=generator._style_table) as new_style,
        ):
            generator._add_malware_remediation_table(new, assets, "Máy chủ")
        self.assertEqual(old_create.call_args.args[1:], new_create.call_args.args[1:])
        self.assertEqual(old_create.call_args.kwargs, new_create.call_args.kwargs)
        self.assertEqual(old_style.call_args.kwargs, new_style.call_args.kwargs)
        self.assertEqual(etree.tostring(new.element), etree.tostring(old.element))
        data = dict(servers=assets, clients=[{"hostname": "client"}], metadata={})
        for servers, clients in ((True, False), (False, True), (True, True)):
            with patch("core.threat_intelligence.collect_iocs", return_value=[]) as collect:
                plan = generator._plan_standard_report(
                    data,
                    organization="Fixture",
                    assessment_date="2026-10-23",
                    include_servers=servers,
                    include_clients=clients,
                )
            expected = [*(assets if servers else []), *(data["clients"] if clients else [])]
            self.assertEqual(collect.call_args.args, ({}, expected))
            ioc = [op for op in plan if type(op) is TableSpec and op.prototype_key == "ioc"][-1]
            self.assertEqual(ioc.rows, (("1", "", ""),))
            self.assertEqual(ioc.column_widths_mm, (14, 38, 108))
            self.assertEqual(ioc.left_align_columns, frozenset({1, 2}))


if __name__ == "__main__":
    unittest.main()
