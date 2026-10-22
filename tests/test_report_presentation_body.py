"""Shared standard body plan parity; excludes static/owned package budgeting."""

from __future__ import annotations

import hashlib
import os
import sys
import tempfile
import unittest
from contextlib import ExitStack, contextmanager
from dataclasses import FrozenInstanceError
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]
import report_presentation_body_reference as reference
from core import report_generator as generator
from core.report_presentation import (
    CaptureSpec,
    ParagraphSpec,
    SymbolicAnchor,
    TableSpec,
)
from docx import Document
from lxml import etree
from test_malware_analysis_integrated_generator import GENERATOR_OPTIONS, legacy_data, template_at
from test_report_presentation_tables import package_parts


def reference_standard_report(self, document, data):
    scope = dict(zip(("include_servers", "include_clients"), self._scope(), strict=True))
    reference._add_overview_section(
        document,
        data,
        organization=self.organization,
        assessment_date=self.assessment_date,
        **scope,
    )
    reference._add_results_section(document, data, **scope)
    captures = (
        self._integrated_exact_captures
        if self.integrated_exact_plan is not None
        else self._integrated_full_captures
    )
    state = (
        self._integrated_exact_state
        if self.integrated_exact_plan is not None
        else self._integrated_full_state
    )
    reference._add_investigation_section(
        document,
        data,
        integrated_captures=captures,
        asset_ids_by_kind=state["asset_ids_by_kind"] if state is not None else None,
        **scope,
    )
    reference._add_remediation_section(document, data, **scope)
    reference._add_ioc_section(document, data, integrated_captures=captures, **scope)
    reference._add_recommendations_section(document, **scope)


@contextmanager
def reference_body():
    with (
        patch.object(generator.ReportBuilder, "_build_standard_report", reference_standard_report),
        patch.object(
            generator, "_add_recommendations_section", reference._add_recommendations_section
        ),
    ):
        yield


def captures():
    return {"asset_placeholders": {}, "group_ends": {}, "ioc_end": None}


class StandardBodyPresentationTests(unittest.TestCase):
    def test_pure_complete_dynamic_body_uses_typed_frozen_operations_without_xml_or_io(self):
        data = generator.evaluate_payload(legacy_data())
        ids = {
            kind: [uuid4() for _ in data[key]]
            for kind, key in (("server", "servers"), ("client", "clients"))
        }
        with ExitStack() as stack:
            for target in (
                "core.report_generator._docx_modules",
                "docx.Document",
                "lxml.etree.fromstring",
                "pathlib.Path.read_bytes",
                "pathlib.Path.open",
            ):
                stack.enter_context(patch(target, side_effect=AssertionError("XML/IO boundary")))
            plan = generator._plan_standard_report(
                data,
                organization="Fixture",
                assessment_date="2026-10-23",
                capture_integrated=True,
                asset_ids_by_kind=ids,
            )
        self.assertIs(type(plan), tuple)
        self.assertTrue(all(type(op) in (ParagraphSpec, TableSpec, CaptureSpec) for op in plan))
        self.assertEqual([op.prototype_key for op in plan if type(op) is TableSpec][-1], "ioc")
        self.assertTrue(any(type(op) is ParagraphSpec and op.kind == "blank" for op in plan))
        anchor = [op.anchor for op in plan if type(op) is CaptureSpec]
        self.assertEqual(
            [op.asset_kind for op in anchor if op.kind == "group_end"], ["server", "client"]
        )
        self.assertEqual(anchor[-1], SymbolicAnchor("ioc_end"))
        with self.assertRaises(FrozenInstanceError):
            plan[0].text = "changed"
        for attr in ("approved", "authorize", "budget", "digest"):
            self.assertFalse(hasattr(plan[0], attr))

    def test_cancelled_preparation_stops_before_heavy_formatting_or_any_xml(self):
        class Cancelled(Exception):
            pass

        def cancelled():
            raise Cancelled()

        with (
            patch.object(
                generator, "_get_anomaly_text", side_effect=AssertionError("heavy detail")
            ),
            patch("core.threat_intelligence.collect_iocs", side_effect=AssertionError("heavy IOC")),
            patch.object(generator, "_docx_modules", side_effect=AssertionError("XML boundary")),
        ):
            with self.assertRaises(Cancelled):
                generator._plan_standard_report(
                    legacy_data(),
                    organization="Fixture",
                    assessment_date=None,
                    check_cancelled=cancelled,
                )
        calls = []

        def cancel_during_plan():
            calls.append(None)
            if len(calls) == 10:
                raise Cancelled()

        with (
            patch.object(
                generator, "_get_anomaly_text", side_effect=AssertionError("heavy detail")
            ),
            patch.object(generator, "_render_presentation", side_effect=AssertionError("writer")),
        ):
            with self.assertRaises(Cancelled):
                generator._plan_standard_report(
                    legacy_data(),
                    organization="Fixture",
                    assessment_date=None,
                    check_cancelled=cancel_during_plan,
                )
        self.assertEqual(len(calls), 10)

    def test_all_six_reports_raw_parts_manifests_empty_and_mixed_match_frozen_old_formatter(self):
        with (
            tempfile.TemporaryDirectory(prefix="body-plan-parity-") as directory,
            patch.dict(os.environ, GENERATOR_OPTIONS),
        ):
            template = template_at(Path(directory) / "pinned.docx")
            for data in (legacy_data(), {"servers": [], "clients": [], "metadata": {}}):
                for view in generator.ReportType:
                    with self.subTest(view=view.value, empty=not data["servers"]):
                        options = dict(
                            title="Body parity",
                            organization="Fixture",
                            assessment_date="2026-10-23",
                            template_path=template,
                            report_type=view.value,
                        )
                        with reference_body():
                            old = generator.generate_report(data, **options)
                        new = generator.generate_report(data, **options)
                        self.assertEqual(package_parts(new), package_parts(old))
                        self.assertEqual(new._reporter_manifest, old._reporter_manifest)
                        self.assertEqual(new._reporter_integrity, old._reporter_integrity)

    def test_uuid_capture_identity_and_exact_return_preserve_duplicate_names_and_original_order(
        self,
    ):
        for anomalous in (False, True):
            assets = [
                dict(
                    hostname="duplicate",
                    ip="192.0.2.1",
                    result="Phát hiện mã độc" if anomalous else "Không phát hiện",
                )
                for _ in range(3)
            ]
            ids = [uuid4() for _ in assets]
            for order in ((0, 1, 2), (2, 0, 1)):
                ordered, ordered_ids = [assets[i] for i in order], [ids[i] for i in order]
                old, new = Document(), Document()
                old_caps, new_caps = captures(), captures()
                old_end = reference._add_investigation_assets(
                    old,
                    ordered,
                    "máy chủ",
                    integrated_captures=old_caps,
                    asset_kind="server",
                    asset_ids=ordered_ids,
                )
                new_end = generator._add_investigation_assets(
                    new,
                    ordered,
                    "máy chủ",
                    integrated_captures=new_caps,
                    asset_kind="server",
                    asset_ids=ordered_ids,
                )
                self.assertIs(new_end, new.paragraphs[-1]._p)
                self.assertEqual(etree.tostring(new.element), etree.tostring(old.element))
                self.assertEqual(etree.tostring(new_end), etree.tostring(old_end))
                self.assertEqual(
                    list(new_caps["asset_placeholders"]), list(old_caps["asset_placeholders"])
                )
                if anomalous:
                    self.assertEqual(
                        list(new_caps["asset_placeholders"]),
                        [("server", value) for value in ordered_ids],
                    )
                    for index, value in enumerate(ordered_ids):
                        self.assertIs(
                            new_caps["asset_placeholders"][("server", value)],
                            new.paragraphs[index * 2 + 1]._p,
                        )
                with self.assertRaises(ValueError):
                    generator._add_investigation_assets(
                        Document(),
                        ordered,
                        "máy chủ",
                        integrated_captures=captures(),
                        asset_kind="server",
                        asset_ids=ordered_ids[:-1],
                    )

    def test_scope_ioc_group_anchors_and_explicit_unknown_operation_refusal(self):
        data = generator.evaluate_payload(legacy_data())
        ids = {
            kind: [uuid4() for _ in data[key]]
            for kind, key in (("server", "servers"), ("client", "clients"))
        }
        for servers, clients in ((True, True), (True, False), (False, True)):
            old, new = Document(), Document()
            old_caps, new_caps = captures(), captures()
            kwargs = dict(include_servers=servers, include_clients=clients, asset_ids_by_kind=ids)
            reference._add_investigation_section(old, data, integrated_captures=old_caps, **kwargs)
            generator._add_investigation_section(new, data, integrated_captures=new_caps, **kwargs)
            reference._add_ioc_section(
                old,
                data,
                include_servers=servers,
                include_clients=clients,
                integrated_captures=old_caps,
            )
            generator._add_ioc_section(
                new,
                data,
                include_servers=servers,
                include_clients=clients,
                integrated_captures=new_caps,
            )
            self.assertEqual(etree.tostring(new.element), etree.tostring(old.element))
            self.assertEqual(set(new_caps["group_ends"]), set(old_caps["group_ends"]))
            self.assertIs(new_caps["ioc_end"], new.tables[-1]._tbl)
            for key in new_caps["group_ends"]:
                self.assertEqual(
                    etree.tostring(new_caps["group_ends"][key]),
                    etree.tostring(old_caps["group_ends"][key]),
                )
        for operation in (
            object(),
            ParagraphSpec("invalid", "x"),
            CaptureSpec(SymbolicAnchor("invalid")),
        ):
            with self.assertRaises(TypeError):
                generator._render_presentation(Document(), (operation,))


class StandardBodyActualTemplateTests(unittest.TestCase):
    def test_actual_three_templates_preserve_all_raw_parts_and_manifest_without_source_mutation(
        self,
    ):
        seen = set()
        with patch.dict(os.environ, GENERATOR_OPTIONS):
            for view, path in generator.bundled_template_sources(ROOT / "apps/backend/templates"):
                if view.value not in {"full", "server_only", "client_only"}:
                    continue
                before = hashlib.sha256(path.read_bytes()).hexdigest()
                settings = dict(
                    title="Actual body parity",
                    organization="Fixture",
                    assessment_date="2026-10-23",
                    template_path=path,
                    report_type=view.value,
                )
                with reference_body():
                    old = generator.generate_report(legacy_data(), **settings)
                new = generator.generate_report(legacy_data(), **settings)
                self.assertEqual(package_parts(new), package_parts(old))
                self.assertEqual(new._reporter_manifest, old._reporter_manifest)
                self.assertEqual(new._reporter_integrity, old._reporter_integrity)
                self.assertEqual(before, hashlib.sha256(path.read_bytes()).hexdigest())
                seen.add(view.value)
        self.assertEqual(seen, {"full", "server_only", "client_only"})
