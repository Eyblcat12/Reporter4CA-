"""Static setup/access observations only, never complete report budgets or trust."""

from __future__ import annotations

import hashlib
import io
import json
import os
import subprocess
import sys
import unittest
import zipfile
from dataclasses import FrozenInstanceError, replace
from functools import cache
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

from core import report_generator as generator
from core.malware_analysis.reporting.integrated_docx_profile_v2 import (
    PROFILE_VERSION,
    SOURCE_CATALOG,
)
from core.report_template_facts import (
    FACTS_BOUNDARY,
    SETTINGS_PROFILE,
    TemplateFactsError,
    dump_template_facts,
    load_template_facts,
)
from core.report_template_facts_compiler import _compile_observed_source, compile_template_facts
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from lxml import etree

OFF = dict(
    AUTO_REPORT_PREPARED_TEMPLATE="0", AUTO_REPORT_COMPACT_PROTOTYPE="0", AUTO_REPORT_FAST_CELL="0"
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(payload):
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode(
        "utf-8"
    )


@cache
def compiled_sources():
    result = {}
    with (
        patch.dict(os.environ, OFF),
        patch.object(
            generator, "_replace_template_tokens", side_effect=AssertionError("No dynamic tokens")
        ),
        patch.object(
            generator,
            "_replace_literal_footer_page_totals",
            side_effect=AssertionError("No footer edits"),
        ),
    ):
        for view, path in generator.bundled_template_sources(ROOT / "apps/backend/templates"):
            if view.value not in SOURCE_CATALOG:
                continue
            data = path.read_bytes()
            result[view.value] = (
                path,
                data,
                compile_template_facts(data, view=view.value, settings_profile=SETTINGS_PROFILE),
            )
            assert path.read_bytes() == data
    assert set(result) == set(SOURCE_CATALOG)
    return result


def load(compiled, data=None, **changes):
    data = compiled.canonical_facts if data is None else data
    arguments = dict(
        expected_digest=digest(data),
        expected_source_sha256=compiled.facts.source_sha256,
        expected_source_size_bytes=compiled.facts.source_size_bytes,
        expected_view=compiled.facts.view,
        expected_settings_profile=SETTINGS_PROFILE,
    )
    arguments.update(changes)
    return load_template_facts(data, **arguments)


def synthetic_document(kind):
    document = Document()
    document.add_paragraph("Retained cover")
    document.add_heading("Generated section", level=1)
    table = document.add_table(rows=3, cols=4)
    for cell, text in zip(
        table.rows[0].cells,
        ("STT", "Máy chủ", "Địa chỉ truy cập", "Phiên bản hệ điều hành"),
        strict=True,
    ):
        cell.text = text
    if kind == "merge":
        table.rows[1].cells[0].merge(table.rows[1].cells[1])
    elif kind == "vertical":
        table.cell(1, 0).merge(table.cell(2, 0))
    elif kind == "extra-paragraph":
        table.cell(1, 0).add_paragraph("Residual")
    elif kind == "nested-table":
        table.cell(1, 0).add_table(rows=1, cols=1)
    elif kind == "nested-paragraph":
        paragraph = document.paragraphs[0]._p
        wrapper = OxmlElement("w:customXml")
        nested = OxmlElement("w:p")
        wrapper.append(nested)
        paragraph.append(wrapper)
    output = io.BytesIO()
    document.save(output)
    return output.getvalue()


class StaticTemplateFactsActualSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources = compiled_sources()

    def test_actual_three_sources_roundtrip_immutable_external_pins_and_raw_part_digests(self):
        for view, (path, original, compiled) in self.sources.items():
            with self.subTest(view=view):
                facts = load(compiled)
                self.assertEqual(facts, compiled.facts)
                self.assertEqual(dump_template_facts(facts), compiled.canonical_facts)
                self.assertEqual(facts.source_sha256, SOURCE_CATALOG[view])
                self.assertEqual(facts.source_size_bytes, len(original))
                self.assertEqual(facts.prepared_sha256, digest(compiled.prepared_bytes))
                self.assertEqual(facts.prepared_size_bytes, len(compiled.prepared_bytes))
                self.assertEqual(facts.boundary, FACTS_BOUNDARY)
                self.assertTrue(facts.compiler_runtime.python_version)
                self.assertTrue(facts.compiler_runtime.python_docx_version)
                self.assertTrue(facts.compiler_runtime.lxml_version)
                self.assertTrue(facts.compiler_runtime.unicode_version)
                self.assertFalse(facts.settings.prepared)
                self.assertFalse(facts.settings.compact)
                self.assertFalse(facts.settings.fast_cell)
                for data, records in (
                    (original, facts.source_parts),
                    (compiled.prepared_bytes, facts.prepared_parts),
                ):
                    with zipfile.ZipFile(io.BytesIO(data)) as archive:
                        actual = {
                            name: archive.read(name)
                            for name in archive.namelist()
                            if not name.endswith("/")
                        }
                    self.assertEqual({record.name for record in records}, set(actual))
                    for record in records:
                        self.assertEqual(
                            (record.sha256, record.size_bytes),
                            (digest(actual[record.name]), len(actual[record.name])),
                        )
                self.assertEqual(path.read_bytes(), original)
                self.assertGreater(len(facts.prototypes), 0)
                for prototype in facts.prototypes:
                    self.assertEqual(len(prototype.cells), 2 * prototype.columns)
                    self.assertEqual(
                        len({cell.physical_cell_id for cell in prototype.cells}),
                        len(prototype.cells),
                    )
                with self.assertRaises(FrozenInstanceError):
                    facts.view = "full"
                for field in (
                    "approved",
                    "authorized",
                    "principal_id",
                    "case_id",
                    "budget",
                    "release_certified",
                ):
                    self.assertFalse(hasattr(facts, field))

    def test_actual_package_physical_paragraphs_atoms_and_footer_lazy_parts_are_exact(self):
        for view, (_, _, compiled) in self.sources.items():
            facts = compiled.facts
            with (
                self.subTest(view=view),
                zipfile.ZipFile(io.BytesIO(compiled.prepared_bytes)) as archive,
            ):
                expected = []
                for name in sorted(archive.namelist()):
                    if not name.startswith("word/") or not name.endswith(".xml"):
                        continue
                    root = etree.fromstring(archive.read(name))
                    for ordinal, paragraph in enumerate(root.iter(qn("w:p"))):
                        atoms = [
                            ("text", n.text or "")
                            if n.tag == qn("w:t")
                            else ("tab", "\t")
                            if n.tag == qn("w:tab")
                            else ("break", "\n")
                            for n in paragraph.iter()
                            if n.tag in (qn("w:t"), qn("w:tab"), qn("w:br"))
                        ]
                        expected.append((f"{name}#p{ordinal}", atoms))
                self.assertEqual(
                    [
                        (p.paragraph_id, [(a.kind, a.text) for a in p.display_atoms])
                        for p in facts.paragraphs
                    ],
                    expected,
                )
            source_names = {part.name for part in facts.source_parts}
            prepared_names = {part.name for part in facts.prepared_parts}
            created = [visit for visit in facts.story_visits if visit.created]
            self.assertGreater(len(created), 0)
            self.assertTrue(
                all(
                    visit.stage == "footer"
                    and visit.role in ("first_page_footer", "even_page_footer")
                    for visit in created
                )
            )
            self.assertTrue(
                all(
                    visit.part_name not in source_names and visit.part_name in prepared_names
                    for visit in created
                )
            )
            self.assertFalse(
                any(name.startswith("word/header") for name in prepared_names - source_names)
            )
            footer_processed = [
                visit.part_name
                for visit in facts.story_visits
                if visit.stage == "footer" and visit.processed
            ]
            self.assertEqual(len(footer_processed), len(set(footer_processed)))
            self.assertEqual(len(facts.story_visits), 5 * len(facts.sections))
            self.assertEqual(facts.numbering.heading_mode, "word-numbering")

    def test_closed_loader_rejects_rehashed_schema_profile_topology_and_scalar_mutants(self):
        compiled = self.sources["server_only"][2]
        base = json.loads(compiled.canonical_facts)
        mutants = []
        for field, value in (
            ("docx_profile", "unreviewed-profile"),
            ("source_size_bytes", True),
            ("source_size_bytes", 1.0),
            ("view", "technical"),
            ("schema", "unknown"),
            ("principal_id", "arbitrary"),
        ):
            mutants.append({**base, field: value})
        for mutate in (
            lambda p: p["paragraphs"][0].update(paragraph_id="word/document.xml#p999"),
            lambda p: p["paragraphs"][0].update(
                parent_paragraph_id=p["paragraphs"][0]["paragraph_id"]
            ),
            lambda p: next(item for item in p["paragraphs"] if item["direct_runs"])["direct_runs"][
                0
            ].update(run_id="foreign"),
            lambda p: p["missing_prototype_keys"].append(p["missing_prototype_keys"][0]),
            lambda p: p["missing_prototype_keys"].append("foreign"),
            lambda p: p["story_visits"][0].update(section_index=999),
            lambda p: p["prepared_parts"].pop(0),
            lambda p: p["prototypes"][0]["cells"][0].update(physical_cell_id="foreign"),
            lambda p: p["story_visits"][-1].update(processed=True),
            lambda p: p["story_visits"][0].update(created=True),
            lambda p: p["token_paragraph_visits"].reverse(),
            lambda p: p["footer_paragraph_visits"].reverse(),
            lambda p: p["numbering"].update(resolved_heading_num_id=None),
            lambda p: p["numbering"].update(existing_list_ids=[99]),
            lambda p: p["compiler_runtime"].update(python_version=""),
            lambda p: p["compiler_runtime"].update(python_version="x" * 65),
            lambda p: p["compiler_runtime"].update(approved=True),
            lambda p: p["settings"].update(compact=0),
            lambda p: next(item for item in p["paragraphs"] if item["direct_runs"])["direct_runs"][
                0
            ].update(read_text="bad\x00control"),
        ):
            payload = json.loads(compiled.canonical_facts)
            mutate(payload)
            mutants.append(payload)
        for payload in mutants:
            with self.subTest(keys=tuple(payload)), self.assertRaises(TemplateFactsError):
                load(compiled, canonical(payload))
        for data in (
            compiled.canonical_facts + b" ",
            b'{"schema":1,"schema":1}',
            b'{"value":"\\ud800"}',
            b'{"value":NaN}',
        ):
            with self.assertRaises(TemplateFactsError):
                load(compiled, data)
        for changes in (
            dict(expected_digest="0" * 64),
            dict(expected_source_sha256="0" * 64),
            dict(expected_source_size_bytes=0),
            dict(expected_source_size_bytes=True),
            dict(expected_view="full"),
            dict(expected_settings_profile="unknown"),
        ):
            with self.subTest(changes=changes), self.assertRaises(TemplateFactsError):
                load(compiled, **changes)

    def test_public_source_view_and_explicit_settings_denials_precede_template_parser(self):
        source = self.sources["server_only"][1]
        inputs = (
            (source + b"x", "server_only", SETTINGS_PROFILE),
            (source, "full", SETTINGS_PROFILE),
            (source, "technical", SETTINGS_PROFILE),
            (source, "server_only", "unknown"),
            (bytearray(source), "server_only", SETTINGS_PROFILE),
        )
        with (
            patch.object(
                generator, "_docx_modules", side_effect=AssertionError("No template parser")
            ) as parsed,
            patch(
                "core.malware_analysis.reporting.integrated_docx_profile_v2.inspect_integrated_template",
                side_effect=AssertionError("No profile parser"),
            ) as profile_parser,
            patch.dict(os.environ, OFF),
        ):
            for data, view, settings in inputs:
                with self.assertRaises(TemplateFactsError):
                    compile_template_facts(data, view=view, settings_profile=settings)
            for key in OFF:
                with (
                    patch.dict(os.environ, {key: "1"}),
                    self.assertRaisesRegex(
                        TemplateFactsError, "^TEMPLATE_FACTS_SETTINGS_MISMATCH$"
                    ),
                ):
                    compile_template_facts(
                        source, view="server_only", settings_profile=SETTINGS_PROFILE
                    )

        parsed.assert_not_called()
        profile_parser.assert_not_called()

    def test_public_source_byte_limit_precedes_even_hashing(self):
        from core.malware_analysis.reporting.docx_safety import MAX_DOCX_BYTES

        with patch(
            "core.report_template_facts_compiler._sha", side_effect=AssertionError("No hashing")
        ) as hashed:
            for data in (b"", b"x" * (MAX_DOCX_BYTES + 1)):
                with self.assertRaisesRegex(TemplateFactsError, "^TEMPLATE_FACTS_INPUT_INVALID$"):
                    compile_template_facts(
                        data, view="server_only", settings_profile=SETTINGS_PROFILE
                    )
            hashed.assert_not_called()

    def test_forged_local_record_serialization_is_bounded_before_transform_allocation(self):
        compiled = self.sources["server_only"][2]
        forged = replace(compiled.facts)
        object.__setattr__(forged, "paragraphs", (forged,))
        for observation in (
            forged,
            replace(compiled.facts, token_paragraph_visits=("x",) * 20_001),
            replace(compiled.facts, source_sha256="x" * 65_537),
        ):
            with self.assertRaises(TemplateFactsError):
                dump_template_facts(observation)

    def test_pure_loader_cold_process_has_no_xml_docx_writer_database_or_file_reads(self):
        compiled = self.sources["server_only"][2]
        code = """import builtins,hashlib,sys
sys.path.insert(0,sys.argv[1])
original=builtins.__import__
forbidden=("docx","lxml","psycopg","core.report_generator","core.report_template_facts_compiler")
def guarded(name,*args,**kwargs):
 if any(name==prefix or name.startswith(prefix+".") for prefix in forbidden):raise AssertionError("Forbidden dependency")
 return original(name,*args,**kwargs)
builtins.__import__=guarded
from core.report_template_facts import load_template_facts,SETTINGS_PROFILE
payload=sys.stdin.buffer.read()
builtins.open=lambda *args,**kwargs: (_ for _ in ()).throw(AssertionError("No file IO"))
facts=load_template_facts(payload,expected_digest=hashlib.sha256(payload).hexdigest(),expected_source_sha256=sys.argv[2],expected_source_size_bytes=int(sys.argv[3]),expected_view="server_only",expected_settings_profile=SETTINGS_PROFILE)
assert not any(any(name==p or name.startswith(p+".") for p in forbidden) for name in sys.modules)
assert facts.view=="server_only"
print("PURE_LOADER_PASS")
"""
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                code,
                str(ROOT / "apps/backend"),
                compiled.facts.source_sha256,
                str(compiled.facts.source_size_bytes),
            ],
            input=compiled.canonical_facts,
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        self.assertEqual(result.stdout.strip(), b"PURE_LOADER_PASS")


class StaticTemplateFactsShapeTests(unittest.TestCase):
    def test_private_fixture_classifier_rejects_merged_nested_and_residual_prototypes(self):
        with patch.dict(os.environ, OFF):
            for kind in (
                "merge",
                "vertical",
                "extra-paragraph",
                "nested-table",
                "nested-paragraph",
            ):
                with self.subTest(kind=kind), self.assertRaises(TemplateFactsError):
                    _compile_observed_source(
                        synthetic_document(kind),
                        view="server_only",
                        settings_profile=SETTINGS_PROFILE,
                        docx_profile=PROFILE_VERSION,
                    )

    def test_private_fixture_refuses_multi_or_unequal_columns_without_child_columns(self):
        for key, value in (("w:num", "2"), ("w:equalWidth", "0")):
            document = Document()
            columns = document.sections[0]._sectPr.find(qn("w:cols"))
            columns.set(qn(key), value)
            output = io.BytesIO()
            document.save(output)
            with (
                patch.dict(os.environ, OFF),
                self.assertRaisesRegex(TemplateFactsError, "^TEMPLATE_FACTS_UNSUPPORTED_SHAPE$"),
            ):
                _compile_observed_source(
                    output.getvalue(),
                    view="server_only",
                    settings_profile=SETTINGS_PROFILE,
                    docx_profile=PROFILE_VERSION,
                )

    def test_private_fixture_orphan_source_part_name_reuse_uses_actual_pre_access_graph(self):
        document = Document()
        document.sections[0].footer.paragraphs[0].text = "Existing default footer"
        source = io.BytesIO()
        document.save(source)
        orphan = b'<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Unreachable orphan</w:t></w:r></w:p></w:ftr>'
        amended = io.BytesIO()
        with (
            zipfile.ZipFile(io.BytesIO(source.getvalue())) as original,
            zipfile.ZipFile(amended, "w") as archive,
        ):
            for name in original.namelist():
                archive.writestr(name, original.read(name))
            archive.writestr("word/footer2.xml", orphan)
        with patch.dict(os.environ, OFF):
            compiled = _compile_observed_source(
                amended.getvalue(),
                view="server_only",
                settings_profile=SETTINGS_PROFILE,
                docx_profile=PROFILE_VERSION,
            )
        facts = load(compiled)
        self.assertIn("word/footer2.xml", {part.name for part in facts.source_parts})
        self.assertNotIn("word/footer2.xml", facts.pre_access_part_names)
        visit = next(v for v in facts.story_visits if v.part_name == "word/footer2.xml")
        self.assertTrue(visit.created)
        self.assertEqual(visit.role, "first_page_footer")
        source_part = next(p for p in facts.source_parts if p.name == visit.part_name)
        prepared_part = next(p for p in facts.prepared_parts if p.name == visit.part_name)
        self.assertEqual(source_part.sha256, digest(orphan))
        self.assertNotEqual(source_part.sha256, prepared_part.sha256)

    def test_private_fixture_records_aliases_runs_and_unmodified_dynamic_token_footer_text(self):
        document = Document()
        document.add_paragraph("{{TITLE}}")
        paragraph = document.sections[0].header.paragraphs[0]
        paragraph.add_run("{{ORGANI")
        paragraph.add_run("ZATION}}\t{{ASSESSMENT_DATE}}")
        footer = document.sections[0].footer.paragraphs[0]
        footer.add_run("Trang / ")
        footer.add_run(" 308 ")
        document.add_section()
        output = io.BytesIO()
        document.save(output)
        with patch.dict(os.environ, OFF):
            compiled = _compile_observed_source(
                output.getvalue(),
                view="server_only",
                settings_profile=SETTINGS_PROFILE,
                docx_profile=PROFILE_VERSION,
            )
        facts = load(compiled)
        visits = [v for v in facts.story_visits if v.stage == "token" and v.role == "header"]
        self.assertEqual(len(visits), 2)
        self.assertEqual(visits[0].part_name, visits[1].part_name)
        header = next(p for p in facts.paragraphs if p.part_name == visits[0].part_name)
        self.assertEqual(facts.token_paragraph_visits.count(header.paragraph_id), 2)
        self.assertEqual(
            [run.read_text for run in header.direct_runs],
            ["{{ORGANI", "ZATION}}\t{{ASSESSMENT_DATE}}"],
        )
        self.assertEqual(
            "".join(atom.text for atom in header.display_atoms),
            "{{ORGANIZATION}}\t{{ASSESSMENT_DATE}}",
        )
        footer_visit = next(
            v for v in facts.story_visits if v.stage == "footer" and v.role == "footer"
        )
        footer_fact = next(p for p in facts.paragraphs if p.part_name == footer_visit.part_name)
        self.assertEqual([run.read_text for run in footer_fact.direct_runs], ["Trang / ", " 308 "])
        with zipfile.ZipFile(io.BytesIO(compiled.prepared_bytes)) as archive:
            self.assertNotIn(b"NUMPAGES", archive.read(footer_visit.part_name))
        with self.assertRaisesRegex(TemplateFactsError, "^TEMPLATE_FACTS_SOURCE_VIEW_INVALID$"):
            compile_template_facts(
                output.getvalue(), view="server_only", settings_profile=SETTINGS_PROFILE
            )


if __name__ == "__main__":
    unittest.main()
