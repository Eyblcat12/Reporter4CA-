"""Table emission extraction parity; not a complete presentation budget.

Reference helper bodies are copied from the pre-extraction Git source during
implementation, not loaded from Git at test runtime. They independently retain
old formatting and call the unchanged shared low-level DOCX primitives.
Integration with v2.3.3 (6471b87): their widths follow that release's helpers
(STT column 14 mm, the widest column 2 mm narrower).
"""

from __future__ import annotations

import hashlib
import io
import os
import sys
import tempfile
import unittest
import zipfile
from contextlib import ExitStack, contextmanager
from dataclasses import FrozenInstanceError
from pathlib import Path
from typing import Any
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]
from core import report_generator as generator
from core.report_presentation import TableSpec
from test_malware_analysis_integrated_generator import GENERATOR_OPTIONS, legacy_data, template_at

# Reference source SHA256: 58bdc863612fdd8aa8c5ce47dfde534684f2d10f31b52aa31b8d07834b9383bd


def _reference_add_inventory_table(
    document: Any, assets: list[dict[str, Any]], asset_label: str
) -> None:
    rows = []
    for index, asset in enumerate(assets, start=1):
        rows.append(
            [
                str(index),
                asset.get("hostname", generator.DEFAULT_TEXT_VALUE),
                asset.get("ip", generator.DEFAULT_TEXT_VALUE),
                asset.get("os", generator.DEFAULT_TEXT_VALUE),
            ]
        )
    if not rows:
        rows = [["", "", "", ""]]
    table = generator._create_table(
        document,
        ["STT", asset_label, "Địa chỉ truy cập", "Phiên bản hệ điều hành"],
        rows,
        prototype_key="inventory_server" if asset_label == "Máy chủ" else "inventory_client",
        column_widths_mm=[14, 52, 37, 57],
    )
    generator._style_table(table, center_all=True)


def _reference_add_summary_table(
    document: Any, assets: list[dict[str, Any]], asset_label: str
) -> None:
    rows = []
    for index, asset in enumerate(assets, start=1):
        result_text = generator.assessment_text(asset.get("findings"))
        rows.append([str(index), asset.get("hostname", generator.DEFAULT_TEXT_VALUE), result_text])
    if not rows:
        rows = [["", "", ""]]
    table = generator._create_table(
        document,
        ["STT", asset_label, "Kết quả rà soát đánh giá"],
        rows,
        prototype_key="summary_server" if asset_label == "Máy chủ" else "summary_client",
        column_widths_mm=[14, 52, 94],
    )
    generator._style_table(table, center_all=True)


def _reference_add_detail_table(document: Any, asset: dict[str, Any] | None = None) -> None:
    is_anomalous = generator._has_confirmed_anomaly(asset) if asset else False
    rows = []
    for index, item in enumerate(generator.DETAIL_CHECKLIST_ITEMS, start=1):
        if is_anomalous:
            result_text = generator._get_anomaly_text(item, asset)
        else:
            result_text = generator.DEFAULT_RESULT_TEXT
        rows.append([str(index), item, result_text])
    table = generator._create_table(
        document,
        ["STT", "Hạng mục rà soát", "Kết quả rà soát"],
        rows,
        prototype_key="detail",
        column_widths_mm=[14, 74, 72],
    )
    generator._style_table(table, left_align_columns={1, 2})


@contextmanager
def reference_helpers():
    with ExitStack() as stack:
        for name in ("_add_inventory_table", "_add_summary_table", "_add_detail_table"):
            stack.enter_context(patch.object(generator, name, globals()["_reference" + name]))
        yield


def package_parts(document):
    stream = io.BytesIO()
    document.save(stream)
    with zipfile.ZipFile(io.BytesIO(stream.getvalue())) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


class TablePresentationSpecTests(unittest.TestCase):
    def test_frozen_containers_preserve_values_without_text_policy_coercion(self):
        value = "e\u0301\tline\r\nnext"
        assets = [dict(hostname=value, ip=None, os="")]
        spec = generator._plan_inventory_table(assets, "Máy chủ")
        self.assertIs(type(spec), TableSpec)
        self.assertEqual(spec.rows, (("1", value, None, ""),))
        assets[0]["hostname"] = "changed"
        assets.append({})
        self.assertEqual(spec.rows[0][1], value)
        with self.assertRaises(FrozenInstanceError):
            spec.center_all = False
        with self.assertRaises(TypeError):
            spec.rows[0][0] = "changed"

    def test_pure_factories_do_not_construct_docx_and_match_old_emission_arguments(self):
        data = legacy_data()
        cases = [
            ("_add_inventory_table", ([], "Máy chủ")),
            ("_add_inventory_table", (data["servers"], "Máy chủ")),
            ("_add_inventory_table", (data["clients"], "Máy trạm")),
            ("_add_summary_table", ([], "Máy trạm")),
            ("_add_summary_table", (data["servers"], "Máy chủ")),
            ("_add_detail_table", (None,)),
            ("_add_detail_table", (data["servers"][0],)),
            (
                "_add_detail_table",
                (
                    dict(
                        findings=[
                            dict(classification="needs_review", evidence=[{"value": "inert"}])
                        ]
                    ),
                ),
            ),
        ]
        for name, args in cases:
            with self.subTest(helper=name, args=args):
                token = object()
                table = object()
                create, style = Mock(return_value=table), Mock()
                with (
                    patch.object(generator, "_create_table", create),
                    patch.object(generator, "_style_table", style),
                ):
                    globals()["_reference" + name](token, *args)
                    old_create, old_style = create.call_args, style.call_args
                    create.reset_mock()
                    style.reset_mock()
                    getattr(generator, name)(token, *args)
                    self.assertEqual(create.call_args, old_create)
                    self.assertEqual(style.call_args, old_style)
                    self.assertEqual(create.call_count, 1)
                    self.assertEqual(style.call_count, 1)
                factory = (
                    generator._plan_detail_table
                    if name == "_add_detail_table"
                    else (
                        generator._plan_inventory_table
                        if name == "_add_inventory_table"
                        else generator._plan_summary_table
                    )
                )
                with patch.object(
                    generator, "_docx_modules", side_effect=AssertionError("XML boundary")
                ):
                    self.assertIs(type(factory(*args)), TableSpec)

    def test_all_report_types_match_independent_old_helpers_in_package_parts_and_manifest(self):
        with (
            tempfile.TemporaryDirectory(prefix="table-spec-parity-") as directory,
            patch.dict(os.environ, GENERATOR_OPTIONS),
        ):
            template = template_at(Path(directory) / "pinned.docx")
            for view in generator.ReportType:
                with self.subTest(view=view.value):
                    settings = dict(
                        title="Literal table parity",
                        organization="Fixture",
                        assessment_date="2026-10-23",
                        template_path=template,
                        report_type=view.value,
                    )
                    with reference_helpers():
                        old = generator.generate_report(legacy_data(), **settings)
                    new = generator.generate_report(legacy_data(), **settings)
                    self.assertEqual(package_parts(new), package_parts(old))
                    self.assertEqual(new._reporter_manifest, old._reporter_manifest)
                    self.assertEqual(new._reporter_integrity, old._reporter_integrity)


class TablePresentationActualTemplateTests(unittest.TestCase):
    def test_three_actual_templates_match_independent_old_helpers_and_source_bytes_unchanged(self):
        seen = set()
        with patch.dict(os.environ, GENERATOR_OPTIONS):
            for view, path in generator.bundled_template_sources(ROOT / "apps/backend/templates"):
                if view.value not in {"full", "server_only", "client_only"}:
                    continue
                with self.subTest(view=view.value):
                    before = hashlib.sha256(path.read_bytes()).hexdigest()
                    settings = dict(
                        title="Actual template table parity",
                        organization="Fixture",
                        assessment_date="2026-10-23",
                        template_path=path,
                        report_type=view.value,
                    )
                    with reference_helpers():
                        old = generator.generate_report(legacy_data(), **settings)
                    new = generator.generate_report(legacy_data(), **settings)
                    self.assertEqual(package_parts(new), package_parts(old))
                    self.assertEqual(new._reporter_manifest, old._reporter_manifest)
                    self.assertTrue(new._reporter_integrity["valid"])
                    self.assertEqual(before, hashlib.sha256(path.read_bytes()).hexdigest())
                    seen.add(view.value)
        self.assertEqual(seen, {"full", "server_only", "client_only"})
