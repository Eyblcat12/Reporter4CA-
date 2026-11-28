"""Independent observation/boundary probes; no catalog or authorization claims."""

from __future__ import annotations

import hashlib
import json
import os
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

from core import report_generator as generator
from core import report_template_facts as model
from core import report_template_facts_compiler as compiler

from tests.test_report_template_facts import OFF, canonical, compiled_sources, load


class StaticTemplateFactsIndependentReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Reuse the author's cache: three actual source compilations total per
        # process, including when both modules are qualified together.
        cls.sources = compiled_sources()
        cls.compiled = cls.sources["server_only"][2]

    def test_raw_carriage_return_is_run_text_but_not_a_display_metric_atom(self):
        raw = b"""<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>A</w:t><w:cr/><w:t>B</w:t><w:tab/><w:t>C</w:t><w:br/><w:t>D</w:t></w:r><w:hyperlink r:id="rIdExternal"><w:r><w:t>HYPER</w:t></w:r></w:hyperlink><w:sdt><w:sdtContent><w:r><w:t>RESIDUAL</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body></w:document>"""
        paragraphs, identities = compiler._paragraph_facts({"word/document.xml": raw}, generator)
        self.assertEqual(len(paragraphs), 1)
        paragraph = paragraphs[0]
        self.assertEqual(paragraph.path, (0, 0))
        self.assertEqual(identities[("word/document.xml", (0, 0))], paragraph.paragraph_id)
        self.assertEqual(len(paragraph.direct_runs), 1)
        self.assertEqual(paragraph.direct_runs[0].read_text, "A\nB\tC\nD")
        self.assertEqual(
            "".join(atom.text for atom in paragraph.display_atoms), "AB\tC\nDHYPERRESIDUAL"
        )
        self.assertEqual(
            [atom.text for atom in paragraph.display_atoms if atom.direct_run_id is None],
            ["HYPER", "RESIDUAL"],
        )
        self.assertTrue(
            all(
                atom.direct_run_id == paragraph.direct_runs[0].run_id
                for atom in paragraph.display_atoms[:-2]
            )
        )
        # This private raw-part probe records residual observations only. It
        # neither approves external relationships nor passes public preflight.

    def test_rehashed_facts_are_observations_and_never_source_catalog_grants(self):
        payload = json.loads(self.compiled.canonical_facts)
        payload["source_sha256"] = "1" * 64
        data = canonical(payload)
        facts = model.load_template_facts(
            data,
            expected_digest=hashlib.sha256(data).hexdigest(),
            expected_source_sha256="1" * 64,
            expected_source_size_bytes=payload["source_size_bytes"],
            expected_view="server_only",
            expected_settings_profile=model.SETTINGS_PROFILE,
        )
        self.assertEqual(facts.source_sha256, "1" * 64)
        for name in ("approved", "authorized", "case_id", "catalog", "budget", "source_bytes"):
            self.assertFalse(hasattr(facts, name))
        source = self.sources["server_only"][1]
        with (
            patch.dict(os.environ, OFF),
            patch.object(
                compiler, "_compile_observed_source", side_effect=AssertionError("No compiler")
            ) as observed,
            patch(
                "core.malware_analysis.reporting.integrated_docx_profile_v2.inspect_integrated_template",
                side_effect=AssertionError("No XML"),
            ) as inspected,
            self.assertRaisesRegex(
                model.TemplateFactsError, "^TEMPLATE_FACTS_SOURCE_VIEW_INVALID$"
            ),
        ):
            compiler.compile_template_facts(
                source + b"x", view="server_only", settings_profile=model.SETTINGS_PROFILE
            )
        observed.assert_not_called()
        inspected.assert_not_called()

    def test_foreign_carriers_subclasses_and_aggregate_budget_fail_boundedly(self):
        class ForeignFacts(model.TemplateFacts):
            pass

        foreign = ForeignFacts(
            **{
                field.name: getattr(self.compiled.facts, field.name)
                for field in model.fields(model.TemplateFacts)
            }
        )
        with self.assertRaises(model.TemplateFactsError):
            model.dump_template_facts(foreign)
        paragraph = next(p for p in self.compiled.facts.paragraphs if p.direct_runs)
        forged = replace(
            self.compiled.facts,
            paragraphs=(
                replace(
                    paragraph,
                    direct_runs=tuple(
                        model.RunFacts(str(i), "z" * 1024, "0" * 64, 0) for i in range(5000)
                    ),
                ),
            ),
        )
        with (
            patch.object(
                model, "_canonical", side_effect=AssertionError("No aggregate JSON allocation")
            ) as encoded,
            self.assertRaisesRegex(model.TemplateFactsError, "^TEMPLATE_FACTS_LIMIT$"),
        ):
            model.dump_template_facts(forged)
        encoded.assert_not_called()

        class ByteCarrier(bytes):
            pass

        with patch.object(
            model.hashlib, "sha256", side_effect=AssertionError("No carrier hashing")
        ) as hashed:
            for carrier in (
                ByteCarrier(self.compiled.canonical_facts),
                bytearray(self.compiled.canonical_facts),
                memoryview(self.compiled.canonical_facts),
            ):
                with self.assertRaises(model.TemplateFactsError):
                    model.load_template_facts(
                        carrier,
                        expected_digest="0" * 64,
                        expected_source_sha256=self.compiled.facts.source_sha256,
                        expected_source_size_bytes=self.compiled.facts.source_size_bytes,
                        expected_view="server_only",
                        expected_settings_profile=model.SETTINGS_PROFILE,
                    )
            hashed.assert_not_called()

    def test_rehashed_alias_created_processed_numbering_and_geometry_mutants_are_closed(self):
        mutations = (
            lambda p: p["story_visits"].reverse(),
            lambda p: p["story_visits"][0].update(created=not p["story_visits"][0]["created"]),
            lambda p: p["story_visits"][0].update(processed=False),
            lambda p: p["story_visits"][-1].update(
                processed=not p["story_visits"][-1]["processed"]
            ),
            lambda p: p["story_visits"][0].update(part_name="word/header0.xml"),
            lambda p: p["pre_access_part_names"].append(p["pre_access_part_names"][0]),
            lambda p: p["token_paragraph_visits"].append(p["token_paragraph_visits"][0]),
            lambda p: p["footer_paragraph_visits"].append(p["footer_paragraph_visits"][0]),
            lambda p: p["numbering"].update(
                heading_mode="literal-fallback", resolved_heading_num_id=1
            ),
            lambda p: p["numbering"].update(existing_list_ids=[22, 22]),
            lambda p: p["numbering"].update(resolved_heading_num_id=True),
            lambda p: p["compiler_runtime"].update(lxml_version="a\nb"),
            lambda p: p["compiler_runtime"].update(unicode_version="a b"),
            lambda p: p["sections"][0].update(page_width_twips=1.0),
            lambda p: p["sections"][0].update(page_height_twips=True),
            lambda p: p["sections"][0].update(
                column_attributes=[
                    ["{http://schemas.openxmlformats.org/wordprocessingml/2006/main}num", "2"]
                ]
            ),
            lambda p: p["sections"][0].update(
                column_attributes=[
                    [
                        "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}equalWidth",
                        "0",
                    ]
                ]
            ),
            lambda p: p["sections"][0].update(column_attributes=[["x", "1"], ["x", "1"]]),
            lambda p: p["sections"].clear(),
        )
        for index, mutate in enumerate(mutations):
            payload = json.loads(self.compiled.canonical_facts)
            mutate(payload)
            with self.subTest(index=index), self.assertRaises(model.TemplateFactsError):
                load(self.compiled, canonical(payload))

    def test_hash_syntax_and_nested_schema_cannot_expand_the_observation_contract(self):
        for field in (
            "principal_id",
            "permissions",
            "retention_grant",
            "catalog_approved",
            "complete_report_budget",
        ):
            payload = json.loads(self.compiled.canonical_facts)
            payload[field] = True
            with self.subTest(field=field), self.assertRaises(model.TemplateFactsError):
                load(self.compiled, canonical(payload))
        for digest in ("a" * 63, "A" * 64, "g" * 64, 0, True):
            with self.subTest(digest=digest), self.assertRaises(model.TemplateFactsError):
                load(self.compiled, expected_digest=digest)
        payload = json.loads(self.compiled.canonical_facts)
        paragraph = next(p for p in payload["paragraphs"] if p["direct_runs"])
        paragraph["direct_runs"][0]["xml_sha256"] = "A" * 64
        with self.assertRaises(model.TemplateFactsError):
            load(self.compiled, canonical(payload))


if __name__ == "__main__":
    unittest.main()
