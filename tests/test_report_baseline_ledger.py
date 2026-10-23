"""Author qualification of physical baseline measurements against the real DOCX writer."""

import io
import os
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core.report_baseline_ledger import BaselineLedgerError, measure_baseline
from core.report_presentation import CaptureSpec, ParagraphSpec, SymbolicAnchor, TableSpec
from core.report_template_facts import NumberingFacts

from tests.test_malware_analysis_integrated_generator import legacy_data
from tests.test_report_template_facts import OFF, Document, compiled_sources, generator, qn


class BaselineLedgerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources = compiled_sources()
        cls.facts = cls.sources["full"][2].facts

    def test_actual_three_sources_writer_parity(self):
        for view, (_, source, compiled) in self.sources.items():
            with self.subTest(view=view), patch.dict(os.environ, OFF):
                document = Document(io.BytesIO(compiled.prepared_bytes))
                prototypes = generator._extract_template_prototypes(Document(io.BytesIO(source)))
                setattr(document, "_codex_table_prototypes", prototypes)
                operations = [
                    ParagraphSpec("heading", "Kiểm tra", level=1),
                    ParagraphSpec("body", "α\r\nβ\t<&>"),
                    ParagraphSpec("blank", ""),
                ]
                for prototype in compiled.facts.prototypes:
                    columns = prototype.columns
                    operations.append(
                        TableSpec(
                            tuple("Header" for _ in range(columns)),
                            (tuple(None if c == 0 else "NFD e\u0301\r\n" for c in range(columns)),),
                            prototype.key,
                            None,
                        )
                    )
                operations.append(TableSpec(("A", "B"), ((None, "😀"),), None, None))
                operations = tuple(operations)
                observed = measure_baseline(operations, compiled.facts)
                body = document._element.body
                prior = set(body)
                generator._render_presentation(document, operations)
                raw = []
                for element in body:
                    if element in prior:
                        continue
                    for paragraph in element.iter(qn("w:p")):
                        text = "".join(
                            (node.text or "")
                            if node.tag == qn("w:t")
                            else "\t"
                            if node.tag == qn("w:tab")
                            else "\n"
                            if node.tag == qn("w:br")
                            else ""
                            for node in paragraph.iter()
                        )
                        raw.append(text.encode("utf-8"))
                self.assertEqual(raw, [p.display_bytes for p in observed.paragraphs])
                self.assertEqual(sum(map(len, raw)), observed.display_byte_length)

    def test_fallback_numbering_and_captures(self):
        facts = replace(
            self.facts,
            numbering=NumberingFacts(
                "literal-fallback", None, self.facts.numbering.existing_list_ids
            ),
        )
        operations = (
            ParagraphSpec("heading", "A", 2),
            ParagraphSpec("heading", "B", 1),
            ParagraphSpec("heading", "C", 3),
            CaptureSpec(SymbolicAnchor("group_end", "server")),
            ParagraphSpec("blank", ""),
            CaptureSpec(SymbolicAnchor("ioc_end")),
        )
        ledger = measure_baseline(operations, facts)
        self.assertEqual(
            [p.display_bytes for p in ledger.paragraphs], [b"1. A", b"1. B", b"1.1. C", b""]
        )
        self.assertEqual([c.target_operation_index for c in ledger.captures], [2, None])

    def test_rejects_foreign_and_shallow_mutations(self):
        class Foreign:
            def __eq__(self, other):
                raise AssertionError("callback")

            def __hash__(self):
                raise AssertionError("callback")

        invalid = (
            [ParagraphSpec("body", "")],
            (Foreign(),),
            (TableSpec(("A",), ((Foreign(),),), None, None),),
            (TableSpec(("A",), (), Foreign(), None),),
            (ParagraphSpec("body", "\x00"),),
            (ParagraphSpec("heading", "", True),),
            (CaptureSpec(SymbolicAnchor("asset_placeholder", "server", "BAD")),),
            (TableSpec(("A",), (("A", "B"),), None, None),),
        )
        for operations in invalid:
            with (
                self.subTest(operations_type=type(operations)),
                self.assertRaises(BaselineLedgerError),
            ):
                measure_baseline(operations, self.facts)

    def test_whole_emitter_and_forced_numbering_parity(self):
        data = generator.evaluate_payload(legacy_data())
        ids = {
            kind: [str(uuid4()) for _ in data[key]]
            for kind, key in (("server", "servers"), ("client", "clients"))
        }
        operations = generator._plan_standard_report(
            data,
            organization="Fixture",
            assessment_date="2026-10-23",
            capture_integrated=True,
            asset_ids_by_kind=ids,
        )
        for fallback in (False, True):
            compiled = self.sources["full"][2]
            facts = (
                compiled.facts
                if not fallback
                else replace(
                    compiled.facts,
                    numbering=NumberingFacts(
                        "literal-fallback", None, compiled.facts.numbering.existing_list_ids
                    ),
                )
            )
            document = Document(io.BytesIO(compiled.prepared_bytes))
            setattr(
                document,
                "_codex_table_prototypes",
                generator._extract_template_prototypes(
                    Document(io.BytesIO(self.sources["full"][1]))
                ),
            )
            before = set(document._element.body)
            observed = measure_baseline(operations, facts)
            captures = {"asset_placeholders": {}, "group_ends": {}, "ioc_end": None}
            with (
                patch.dict(os.environ, OFF),
                patch.object(
                    generator, "_apply_heading_numbering", wraps=generator._apply_heading_numbering
                ) as numbering,
            ):
                if fallback:
                    numbering.side_effect = lambda *a, **kw: False
                generator._render_presentation(document, operations, captures=captures)
            raw = []
            for element in document._element.body:
                if element not in before:
                    for paragraph in element.iter(qn("w:p")):
                        raw.append(
                            "".join(
                                (n.text or "")
                                if n.tag == qn("w:t")
                                else "\t"
                                if n.tag == qn("w:tab")
                                else "\n"
                                if n.tag == qn("w:br")
                                else ""
                                for n in paragraph.iter()
                            ).encode("utf-8")
                        )
            self.assertEqual(raw, [p.display_bytes for p in observed.paragraphs])
            self.assertEqual(
                len(captures["asset_placeholders"]),
                sum(c.kind == "asset_placeholder" for c in observed.captures),
            )

    def test_missing_known_prototype_falls_back(self):
        compiled = self.sources["server_only"][2]
        key = compiled.facts.missing_prototype_keys[0]
        operation = TableSpec(("Header",), ((None,),), key, None)
        ledger = measure_baseline((operation,), compiled.facts)
        self.assertEqual([p.display_bytes for p in ledger.paragraphs], [b"Header", b""])
        with self.assertRaises(BaselineLedgerError):
            measure_baseline((replace(operation, prototype_key="unknown"),), compiled.facts)
        prototype = compiled.facts.prototypes[0]
        with self.assertRaises(BaselineLedgerError):
            measure_baseline(
                (
                    replace(
                        operation,
                        prototype_key=prototype.key,
                        headers=("x",) * (prototype.columns + 1),
                    ),
                ),
                compiled.facts,
            )

    def test_cold_import_has_no_xml_dependency(self):
        import os
        import subprocess

        code = "import sys; from core.report_baseline_ledger import measure_baseline; assert not any(n == 'docx' or n.startswith('docx.') or n == 'lxml' or n.startswith('lxml.') for n in sys.modules)"
        result = subprocess.run(
            [sys.executable, "-c", code],
            env={**os.environ, "PYTHONPATH": str(ROOT / "apps/backend")},
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_limits(self):
        for operations in (
            (ParagraphSpec("body", "x" * 131073),),
            (ParagraphSpec("body", "x" * 131072),) * 33,
            (ParagraphSpec("blank", ""),) * 10001,
            (TableSpec(("A",) * 101, (("",) * 101,) * 100, None, None),),
        ):
            with self.assertRaises(BaselineLedgerError):
                measure_baseline(operations, self.facts)
        self.assertEqual(
            measure_baseline(
                (ParagraphSpec("body", "x" * 131072),), self.facts
            ).display_byte_length,
            131072,
        )


if __name__ == "__main__":
    unittest.main()
