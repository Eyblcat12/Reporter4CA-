"""QA01: prospective stock actions and explicit versioned baseline delta.

Existing supplied remediation text is preserved, not certified as reviewed here.
There is no supported reviewed-action authority flag in the stock generator.
"""

from __future__ import annotations

import copy
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

from core import report_generator as generator
from docx.oxml.ns import qn
from test_malware_analysis_integrated_generator import (
    GENERATOR_OPTIONS,
    LEGACY_PACKAGES,
    default_documents,
    legacy_data,
    package_fingerprint,
    template_at,
)

OLD_UNSUPPORTED_COMPLETION = "Đã hoàn thành thực hiện gỡ bỏ mã độc trên các máy chủ."
PROPOSED_ACTION_V2 = (
    "Nếu xác nhận có mã độc trên các máy chủ, thực hiện gỡ bỏ theo phương án xử lý được phê duyệt."
)
CHANGED_TYPES_V2 = {"full", "server_only", "summary", "technical", "incident_response"}


def text(document):
    return "\n".join(node.text or "" for node in document.element.iter(qn("w:t")))


class FactualRecommendationsPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="factual-recommendations-")
        self.addCleanup(self.temp.cleanup)
        self.template = template_at(Path(self.temp.name) / "source.docx")
        self.options = patch.dict(os.environ, GENERATOR_OPTIONS)
        self.options.start()
        self.addCleanup(self.options.stop)

    def report(self, data, kind="full"):
        return generator.generate_report(
            data,
            title="Synthetic generator parity",
            organization="Synthetic organization",
            assessment_date="2026-10-16",
            template_path=self.template,
            report_type=kind,
        )

    def test_clean_suspected_and_confirmed_findings_do_not_assert_completed_removal(self):
        for state, result in (
            ("clean", "Không phát hiện bất thường"),
            ("suspected", "Nghi ngờ dấu hiệu cần xác minh"),
            ("confirmed_not_remediated", "Phát hiện mã độc"),
        ):
            data = legacy_data()
            data["servers"][0].update(result=result, notes="Synthetic observation only")
            for kind in ("full", "server_only", "summary", "technical", "incident_response"):
                with self.subTest(state=state, kind=kind):
                    document = self.report(data, kind)
                    self.assertNotIn(OLD_UNSUPPORTED_COMPLETION, text(document))
                    self.assertIn(PROPOSED_ACTION_V2, text(document))
                    self.assertTrue(document._reporter_integrity["valid"])

    def test_caller_completed_or_reviewed_flags_cannot_promote_stock_recommendation(self):
        data = legacy_data()
        data["metadata"].update(remediation_completed=True, reviewed_action_evidence=True)
        data["servers"][0].update(remediation_completed=True, reviewed=True)
        document = self.report(data)
        self.assertNotIn(OLD_UNSUPPORTED_COMPLETION, text(document))
        self.assertIn(PROPOSED_ACTION_V2, text(document))

    def test_explicit_supplied_completion_record_is_preserved_without_aggregate_inference(self):
        data = legacy_data()
        supplied = "Biên bản IR-123: hoàn tất gỡ bỏ tệp đã xác minh trên riêng máy chủ này."
        data["servers"][0]["extras"] = {"remediation": supplied}
        original = copy.deepcopy(data)
        document = self.report(data, "technical")
        self.assertIn(supplied, text(document))
        self.assertNotIn(OLD_UNSUPPORTED_COMPLETION, text(document))
        self.assertIn(PROPOSED_ACTION_V2, text(document))
        self.assertEqual(data, original)

    def test_explicit_incident_action_status_owner_evidence_stays_in_its_action_row(self):
        data = legacy_data()
        data["metadata"]["eradication_actions"] = [
            dict(
                action="Gỡ bỏ tệp đã xác minh trên máy chủ riêng",
                status="Completed",
                owner="IR-analyst-123",
                evidence="Biên bản xử lý IR-123",
            )
        ]
        original = copy.deepcopy(data)
        document = self.report(data, "incident_response")
        rendered = text(document)
        for expected in (
            "Gỡ bỏ tệp đã xác minh trên máy chủ riêng",
            "Completed",
            "IR-analyst-123",
            "Biên bản xử lý IR-123",
        ):
            self.assertIn(expected, rendered)
        self.assertNotIn(OLD_UNSUPPORTED_COMPLETION, rendered)
        self.assertIn(PROPOSED_ACTION_V2, rendered)
        self.assertEqual(data, original)

    def test_v2_baseline_changes_only_one_stock_sentence_in_five_report_types(self):
        self.assertEqual(
            generator.FACTUAL_RECOMMENDATIONS_POLICY_VERSION, "recommendations-proposed-actions-v2"
        )
        documents = default_documents(self.template)
        for kind, document in documents.items():
            original_fingerprint = package_fingerprint(document)
            changed_nodes = [
                node for node in document.element.iter(qn("w:t")) if node.text == PROPOSED_ACTION_V2
            ]
            self.assertEqual(len(changed_nodes), 1 if kind in CHANGED_TYPES_V2 else 0, kind)
            for node in changed_nodes:
                node.text = (
                    OLD_UNSUPPORTED_COMPLETION  # TEST ONLY: prove the exact intentional delta.
                )
            self.assertEqual(package_fingerprint(document), LEGACY_PACKAGES[kind], kind)
            for node in changed_nodes:
                node.text = PROPOSED_ACTION_V2
            self.assertEqual(package_fingerprint(document), original_fingerprint, kind)


if __name__ == "__main__":
    unittest.main()
