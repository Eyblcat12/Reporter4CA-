"""Release pin, closed source set and current startup compatibility checks."""

import json
import os
import sys
import unittest
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps/backend"), str(ROOT / "tests")]

from core import report_installed_template_facts as installed

from tests.test_report_template_facts import OFF, compiled_sources


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


class InstalledTemplateFactsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources = compiled_sources()
        with patch.dict(os.environ, OFF):
            cls.data = installed.package_template_facts(
                {v: c.facts for v, (_, _, c) in cls.sources.items()}
            )
        cls.digest = sha256(cls.data).hexdigest()

    def load(self, data=None, digest=None):
        return installed.load_installed_template_facts_bundle(
            self.data if data is None else data,
            expected_release_sha256=self.digest if digest is None else digest,
        )

    def test_three_views_detached_and_no_xml_or_compiler_fallback(self):
        with (
            patch.dict(os.environ, OFF),
            patch("core.report_generator._docx_modules", side_effect=AssertionError("parser")),
            patch(
                "core.report_template_facts_compiler.compile_template_facts",
                side_effect=AssertionError("compiler"),
            ),
        ):
            bundle = self.load()
            for view, (_, source, compiled) in self.sources.items():
                first = bundle.resolve(view=view, source_bytes=source)
                second = bundle.resolve(view=view, source_bytes=source)
                self.assertEqual(first, compiled.facts)
                self.assertIsNot(first, second)
                object.__setattr__(first, "source_sha256", "0" * 64)
                self.assertEqual(bundle.resolve(view=view, source_bytes=source), second)

    def test_release_pin_rejected_before_json_or_io(self):
        with (
            patch.object(installed.json, "loads", side_effect=AssertionError("decode")),
            patch.object(installed, "_runtime", side_effect=AssertionError("runtime")),
        ):
            with self.assertRaisesRegex(installed.InstalledTemplateFactsError, "RELEASE_MISMATCH"):
                self.load(digest="0" * 64)

    def test_self_rehashed_runtime_implementation_and_source_changes_fail(self):
        changes = [
            ("compiler_runtime", "python_version", "0.0.0"),
            ("source_sha256", None, "0" * 64),
            ("implementation_parts", None, None),
        ]
        for field, child, value in changes:
            body = json.loads(self.data)
            target = body["templates"]["full"]
            if child:
                target[field][child] = value
            elif field == "implementation_parts":
                target[field][0]["sha256"] = "0" * 64
            else:
                target[field] = value
            raw = canonical(body)
            with self.subTest(field=field), patch.dict(os.environ, OFF):
                with self.assertRaises(installed.InstalledTemplateFactsError):
                    self.load(raw, sha256(raw).hexdigest())

    def test_resolution_rechecks_runtime_settings_and_source(self):
        with patch.dict(os.environ, OFF):
            bundle = self.load()
            source = self.sources["full"][1]
            with patch.object(
                installed,
                "_runtime",
                return_value=replace(
                    self.sources["full"][2].facts.compiler_runtime, python_version="0"
                ),
            ):
                with self.assertRaisesRegex(
                    installed.InstalledTemplateFactsError, "RUNTIME_MISMATCH"
                ):
                    bundle.resolve(view="full", source_bytes=source)
            with patch.dict(os.environ, {"AUTO_REPORT_FAST_CELL": "1"}):
                with self.assertRaisesRegex(
                    installed.InstalledTemplateFactsError, "SETTINGS_MISMATCH"
                ):
                    bundle.resolve(view="full", source_bytes=source)
            with self.assertRaisesRegex(installed.InstalledTemplateFactsError, "SOURCE_MISMATCH"):
                bundle.resolve(view="full", source_bytes=source + b"x")

    def test_unknown_missing_duplicate_and_noncanonical_bundle_rejected(self):
        for kind in ("unknown", "missing", "duplicate", "noncanonical"):
            body = json.loads(self.data)
            if kind == "unknown":
                body["extra"] = True
            if kind == "missing":
                del body["templates"]["client_only"]
            raw = canonical(body)
            if kind == "duplicate":
                raw = b'{"schema":"ignored",' + raw[1:]
            if kind == "noncanonical":
                raw += b"\n"
            with self.subTest(kind=kind), patch.dict(os.environ, OFF):
                with self.assertRaises(installed.InstalledTemplateFactsError):
                    self.load(raw, sha256(raw).hexdigest())

    def test_cold_start_does_not_import_xml_or_compiler(self):
        import subprocess
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "facts.json"
            path.write_bytes(self.data)
            code = r"""
import builtins, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
real_import = builtins.__import__
def deny(name, *args, **kwargs):
    if name.split('.')[0] in {'docx', 'lxml'} or name.endswith('report_template_facts_compiler'):
        raise AssertionError('forbidden import: ' + name)
    return real_import(name, *args, **kwargs)
builtins.__import__ = deny
from core.report_installed_template_facts import load_installed_template_facts_bundle
bundle = load_installed_template_facts_bundle(Path(sys.argv[2]).read_bytes(), expected_release_sha256=sys.argv[3])
assert bundle.resolve(view='full', source_bytes=Path(sys.argv[4]).read_bytes()).view == 'full'
"""
            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    code,
                    str(ROOT / "apps/backend"),
                    str(path),
                    self.digest,
                    str(self.sources["full"][0]),
                ],
                env={**os.environ, **OFF},
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_missing_runtime_distribution_is_bounded_failure(self):
        with (
            patch.dict(os.environ, OFF),
            patch.object(
                installed, "version", side_effect=installed.PackageNotFoundError("python-docx")
            ),
        ):
            with self.assertRaises(installed.InstalledTemplateFactsError):
                self.load()
