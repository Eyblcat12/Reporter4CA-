"""Release compatibility pins cover all backend source and visible distribution metadata."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core import report_consumer_release as release


def encoded(body):
    return json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


class ConsumerReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = release.build_consumer_release()
        cls.digest = sha256(cls.data).hexdigest()

    def load(self, data=None, digest=None):
        return release.load_consumer_release(
            self.data if data is None else data,
            expected_release_sha256=self.digest if digest is None else digest,
        )

    def test_actual_all_source_coverage_and_roundtrip(self):
        loaded = self.load()
        self.assertEqual(loaded.require_current(), loaded)
        body = json.loads(loaded.data)
        expected = {
            p.relative_to(ROOT / "apps/backend").as_posix()
            for package in ("api", "core", "plugins")
            for p in (ROOT / "apps/backend" / package).rglob("*.py")
        }
        expected.add("main.py")
        self.assertEqual(set(body["sources"]), expected)
        for name in (
            "core/malware_analysis/reporting/integrated_complete_renderer_v2.py",
            "core/malware_analysis/reporting/integrated_complete_verifier_v2.py",
            "core/rule_engine.py",
            "core/report_baseline_ledger.py",
            "core/report_static_story_mutation.py",
            "core/malware_analysis/reporting/integrated_owned_presentation_v2.py",
        ):
            self.assertIn(name, body["sources"])
        self.assertIn("python-docx", body["runtime"]["distributions"])

    def test_release_pin_precedes_decode_paths_and_runtime(self):
        with (
            patch.object(release.json, "loads", side_effect=AssertionError("decode")),
            patch.object(release, "_source_names", side_effect=AssertionError("FS")),
            patch.object(release, "_runtime", side_effect=AssertionError("runtime")),
        ):
            with self.assertRaisesRegex(release.ConsumerReleaseError, "PIN_MISMATCH"):
                self.load(digest="0" * 64)

    def test_rehashed_source_runtime_paths_and_closed_shape_fail(self):
        for kind in (
            "source",
            "runtime",
            "runtime_float",
            "traversal",
            "bool_size",
            "duplicate",
            "missing",
            "unknown",
            "noncanonical",
        ):
            body = json.loads(self.data)
            if kind == "source":
                body["sources"]["core/rule_engine.py"]["sha256"] = "0" * 64
            if kind == "runtime":
                body["runtime"]["python_version"] = "0"
            if kind == "runtime_float":
                body["runtime"]["pointer_bits"] = float(body["runtime"]["pointer_bits"])
            if kind == "traversal":
                body["sources"]["../private.py"] = {"sha256": "0" * 64, "size_bytes": 1}
            if kind == "bool_size":
                body["sources"]["core/rule_engine.py"]["size_bytes"] = True
            if kind == "missing":
                del body["sources"]["core/rule_engine.py"]
            if kind == "unknown":
                body["extra"] = True
            data = encoded(body)
            if kind == "duplicate":
                data = b'{"schema":"wrong",' + data[1:]
            if kind == "noncanonical":
                data += b"\n"
            with self.subTest(kind=kind), self.assertRaises(release.ConsumerReleaseError):
                self.load(data, sha256(data).hexdigest())

    def test_current_source_or_runtime_drift_rejected_after_startup(self):
        loaded = self.load()
        observed = release._sources

        def changed(names):
            value = observed(names)
            value["core/rule_engine.py"]["sha256"] = "0" * 64
            return value

        with patch.object(release, "_sources", side_effect=changed):
            with self.assertRaisesRegex(release.ConsumerReleaseError, "IMPLEMENTATION_MISMATCH"):
                loaded.require_current()
        with patch.object(release, "_runtime", return_value={}):
            with self.assertRaisesRegex(release.ConsumerReleaseError, "RUNTIME_MISMATCH"):
                loaded.require_current()

    def test_cold_loader_does_not_import_docx_xml_compiler_or_generator(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "consumer.json"
            path.write_bytes(self.data)
            code = r"""
import builtins,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
original=builtins.__import__
def checked(name,*args,**kwargs):
    if name.split('.')[0] in {'docx','lxml'} or name.endswith(('report_generator','report_template_facts_compiler')):
        raise AssertionError('forbidden import '+name)
    return original(name,*args,**kwargs)
builtins.__import__=checked
from core.report_consumer_release import load_consumer_release
loaded=load_consumer_release(Path(sys.argv[2]).read_bytes(),expected_release_sha256=sys.argv[3])
assert loaded.require_current().release_sha256==sys.argv[3]
"""
            result = subprocess.run(
                [sys.executable, "-c", code, str(ROOT / "apps/backend"), str(path), self.digest],
                capture_output=True,
                text=True,
                timeout=40,
                env=dict(os.environ),
            )
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_installation_links_cannot_redirect_source_enumeration(self):

        class Entry:
            path = str(ROOT / "apps/backend/core/foreign-source")

            def is_dir(self, **kwargs):
                raise AssertionError("followed entry before safety check")

        class Entries:
            def __enter__(self):
                return iter((Entry(),))

            def __exit__(self, *args):
                pass

        real_safe = release._safe

        def checked(path):
            if path.name == "foreign-source":
                raise release.ConsumerReleaseError("CONSUMER_RELEASE_UNSAFE_SOURCE")
            return real_safe(path)

        with (
            patch.object(release.os, "scandir", return_value=Entries()),
            patch.object(release, "_safe", side_effect=checked),
        ):
            with self.assertRaisesRegex(release.ConsumerReleaseError, "UNSAFE_SOURCE"):
                release.build_consumer_release()

    def test_duplicate_distribution_inventory_and_oversized_names_are_bounded(self):
        from types import SimpleNamespace

        item = SimpleNamespace(metadata={"Name": "same-package"}, version="1")
        with patch.object(release, "distributions", return_value=iter([item] * 2049)):
            with self.assertRaises(release.ConsumerReleaseError):
                release._runtime()
        item = SimpleNamespace(metadata={"Name": "x" * 257}, version="1")
        with patch.object(release, "distributions", return_value=iter([item])):
            with self.assertRaises(release.ConsumerReleaseError):
                release._runtime()
