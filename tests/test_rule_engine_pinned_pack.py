"""Captured rule evaluation parity, no-I/O and ownership qualification."""

from __future__ import annotations

import sys
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core import rule_engine as engine


def payload():
    return {
        "servers": [
            {"type": "server", "hostname": "srv", "result": "malware detected", "notes": "marker"}
        ],
        "clients": [{"type": "client", "hostname": "pc", "result": "", "software": "Proxifier 4"}],
        "metadata": {"nested": {"items": ["original"]}},
    }


def custom():
    return {
        "id": "CUSTOM_MARKER",
        "name": "marker",
        "severity": "high",
        "classification": "anomaly",
        "category": "malware",
        "conditions": {"fields": ["notes"], "containsAny": ["marker"]},
        "mitre": [{"ids": ["T1000"]}],
        "remediation": "Investigate marker",
    }


class PinnedRulePackTests(unittest.TestCase):
    def test_actual_default_pack_parity_and_malware_semantics(self):
        source = payload()
        pack = engine.load_rule_pack()
        actual = engine.evaluate_payload_with_pack(source, rule_pack=pack)
        self.assertEqual(actual, engine.evaluate_payload(source))
        self.assertTrue(engine.is_malware_remediation_candidate(actual["servers"][0]))
        self.assertFalse(engine.is_malware_remediation_candidate(actual["clients"][0]))
        self.assertIn(
            "SOURCE_RESULT_MISSING", [r["ruleId"] for r in actual["clients"][0]["findings"]]
        )

    def test_custom_disabled_and_explicit_override_parity(self):
        pack = engine.load_rule_pack()
        for explicit in (None, [], ["CUSTOM_MARKER", "MALWARE_EVIDENCE"]):
            with self.subTest(explicit=explicit):
                source = payload()
                source["metadata"]["ruleSettings"] = {
                    "customRules": [custom(), "ignored"],
                    "disabledRuleIds": ["MALWARE_EVIDENCE"],
                }
                actual = engine.evaluate_payload_with_pack(
                    source, rule_pack=pack, disabled_rule_ids=explicit
                )
                self.assertEqual(
                    actual, engine.evaluate_payload(source, disabled_rule_ids=explicit)
                )
                self.assertEqual(actual["metadata"]["ruleEngine"]["customRuleCount"], 1)
                ids = {f["ruleId"] for f in actual["servers"][0]["findings"]}
                self.assertEqual("MALWARE_EVIDENCE" in ids, explicit == [])
                self.assertEqual(
                    "CUSTOM_MARKER" in ids, explicit != ["CUSTOM_MARKER", "MALWARE_EVIDENCE"]
                )

    def test_no_loader_or_filesystem_access(self):
        pack = engine.load_rule_pack()
        with (
            patch.object(engine, "load_rule_pack", side_effect=AssertionError("loader called")),
            patch.object(Path, "read_text", side_effect=AssertionError("filesystem called")),
        ):
            result = engine.evaluate_payload_with_pack(payload(), rule_pack=pack)
        self.assertTrue(result["servers"][0]["findings"])

    def test_pack_payload_and_result_are_independent_in_both_directions(self):
        source = payload()
        source["metadata"]["ruleSettings"] = {"customRules": [custom()]}
        pack = {"schemaVersion": "fixture", "rules": [custom()]}
        before_source, before_pack = deepcopy(source), deepcopy(pack)
        result = engine.evaluate_payload_with_pack(source, rule_pack=pack)
        self.assertEqual(source, before_source)
        self.assertEqual(pack, before_pack)
        result["servers"][0]["findings"][0]["mitre"][0]["ids"].append("changed")
        result["metadata"]["nested"]["items"].append("changed")
        self.assertEqual(source, before_source)
        self.assertEqual(pack, before_pack)
        stable = engine.evaluate_payload_with_pack(source, rule_pack=pack)
        source["metadata"]["ruleSettings"]["customRules"][0]["mitre"][0]["ids"].append("source")
        pack["rules"][0]["mitre"][0]["ids"].append("pack")
        self.assertEqual(stable["servers"][0]["findings"][0]["mitre"], [{"ids": ["T1000"]}])
        self.assertEqual(stable["servers"][0]["findings"][1]["mitre"], [{"ids": ["T1000"]}])

    def test_legacy_copy_error_precedes_loader(self):
        class Uncopyable:
            def __deepcopy__(self, memo):
                raise RuntimeError("copy failure")

        with patch.object(engine, "load_rule_pack") as loader:
            with self.assertRaisesRegex(RuntimeError, "copy failure"):
                engine.evaluate_payload({"metadata": Uncopyable()})
        loader.assert_not_called()

    def test_legacy_loader_error_precedes_payload_shape_error(self):
        with patch.object(engine, "load_rule_pack", side_effect=RuntimeError("load failure")):
            with self.assertRaisesRegex(RuntimeError, "load failure"):
                engine.evaluate_payload(None)

    def test_empty_payload_and_legacy_disabled_setting_parity(self):
        pack = engine.load_rule_pack()
        for source in (
            {},
            {
                "metadata": {"disabledRuleIds": ["MALWARE_EVIDENCE"]},
                **{k: v for k, v in payload().items() if k != "metadata"},
            },
        ):
            with self.subTest(source=source):
                self.assertEqual(
                    engine.evaluate_payload_with_pack(source, rule_pack=pack),
                    engine.evaluate_payload(source),
                )

    def test_custom_validation_error_preserved(self):
        source = payload()
        source["metadata"]["ruleSettings"] = {"customRules": [{"name": "invalid"}]}
        pack = engine.load_rule_pack()
        errors = []
        for call in (
            lambda: engine.evaluate_payload(source),
            lambda: engine.evaluate_payload_with_pack(source, rule_pack=pack),
        ):
            with self.assertRaises(ValueError) as error:
                call()
            errors.append(str(error.exception))
        self.assertEqual(*errors)
