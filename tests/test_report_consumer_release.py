"""Release compatibility pins cover all backend source and visible distribution metadata."""

import json
import os
import stat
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

        real_lstat = Path.lstat

        def checked(path):
            if path.name == "foreign-source":
                from types import SimpleNamespace

                return SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=1024)
            return real_lstat(path)

        with (
            patch.object(release.os, "scandir", return_value=Entries()),
            patch.object(Path, "lstat", checked),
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


class ConsumerSourcePathSafetyTests(unittest.TestCase):
    def test_checks_each_ancestor_through_root_in_original_order(self):
        import stat
        from types import SimpleNamespace

        root = release._ROOT
        leaf = root / "core" / "nested" / "source.py"
        for path, expected in (
            (root, [root]),
            (root / "main.py", [root / "main.py", root]),
            (leaf, [leaf, root / "core" / "nested", root / "core", root]),
        ):
            checked = []

            def observe(component):
                checked.append(component)
                return SimpleNamespace(st_mode=stat.S_IFREG, st_file_attributes=0)

            with self.subTest(path=path), patch.object(Path, "lstat", observe):
                release._safe(path)
            self.assertEqual(checked, expected)

    def test_rejects_link_or_reparse_at_any_ancestor_before_further_io(self):
        import stat
        from types import SimpleNamespace

        root = release._ROOT
        leaf = root / "core" / "nested" / "source.py"
        expected = [leaf, root / "core" / "nested", root / "core", root]
        for index, unsafe in enumerate(expected):
            for link in (True, False):
                checked = []

                def observe(component):
                    checked.append(component)
                    return SimpleNamespace(
                        st_mode=stat.S_IFLNK if component == unsafe and link else stat.S_IFREG,
                        st_file_attributes=1024 if component == unsafe and not link else 0,
                    )

                with self.subTest(unsafe=unsafe, link=link), patch.object(Path, "lstat", observe):
                    with self.assertRaisesRegex(release.ConsumerReleaseError, "UNSAFE_SOURCE"):
                        release._safe(leaf)
                self.assertEqual(checked, expected[: index + 1])

    def test_outside_root_and_relative_paths_are_refused_without_filesystem_access(self):
        with patch.object(
            Path, "lstat", side_effect=AssertionError("unexpected filesystem access")
        ):
            for path in (release._ROOT.parent / "foreign.py", Path("core/source.py")):
                with self.subTest(path=path), self.assertRaises(release.ConsumerReleaseError):
                    release._safe(path)

    def test_filesystem_error_is_not_hidden_or_followed_by_more_access(self):
        checked = []
        failure = PermissionError("fixture refusal")

        def observe(component):
            checked.append(component)
            raise failure

        leaf = release._ROOT / "core" / "source.py"
        with patch.object(Path, "lstat", observe):
            with self.assertRaises(PermissionError) as raised:
                release._safe(leaf)
        self.assertIs(raised.exception, failure)
        self.assertEqual(checked, [leaf])

    @unittest.skipUnless(os.name == "nt", "Windows junction check")
    def test_real_windows_junction_is_refused_before_enumeration(self):
        parent = (ROOT / ".verification").resolve()
        parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="consumer-safety-", dir=parent) as directory:
            base = Path(directory).resolve()
            self.assertTrue(base.is_relative_to(parent))
            root, target = base / "backend", base / "foreign"
            for path in (root / "api", root / "core", root / "plugins", target):
                path.mkdir(parents=True, exist_ok=True)
            source = target / "foreign.py"
            source.write_text("foreign source must never be opened", encoding="utf-8")
            link = root / "core" / "foreign"
            created = subprocess.run(
                ["cmd", "/d", "/c", "mklink", "/J", str(link), str(target)],
                capture_output=True,
                text=True,
                timeout=10,
            )
            self.assertEqual(created.returncode, 0, created.stderr)
            scanned = []
            original = os.scandir

            def observe(path):
                scanned.append(Path(path))
                return original(path)

            try:
                with (
                    patch.object(release, "_ROOT", root),
                    patch.object(release.os, "scandir", observe),
                ):
                    with self.assertRaisesRegex(release.ConsumerReleaseError, "UNSAFE_SOURCE"):
                        release._source_names()
                self.assertNotIn(link, scanned)
            finally:
                # Remove the link itself; never recursively delete through it.
                os.rmdir(link)
            self.assertTrue(source.is_file())

    def test_open_refuses_different_file_identity_even_with_identical_bytes(self):
        parent = (ROOT / ".verification").resolve()
        with tempfile.TemporaryDirectory(prefix="consumer-open-", dir=parent) as directory:
            root = Path(directory).resolve()
            source = root / "main.py"
            replacement = root / "replacement.py"
            for path in (source, replacement):
                path.write_bytes(b"identical text")
            original_open = Path.open

            def redirected(path, *args, **kwargs):
                self.assertEqual(path, source)
                return original_open(replacement, *args, **kwargs)

            with (
                patch.object(release, "_ROOT", root),
                patch.object(Path, "open", redirected),
                self.assertRaisesRegex(release.ConsumerReleaseError, "UNSAFE_SOURCE"),
            ):
                release._sources(("main.py",))

    def test_parallel_reads_obey_the_aggregate_byte_limit(self):
        parent = (ROOT / ".verification").resolve()
        parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="consumer-budget-", dir=parent) as directory:
            root = Path(directory).resolve()
            (root / "core").mkdir()
            names = [f"core/item_{index}.py" for index in range(40)]
            for name in names:
                (root / name).write_bytes(b"x")
            with patch.object(release, "_ROOT", root):
                with (
                    patch.object(release, "MAX_TOTAL_SOURCE_BYTES", 39),
                    self.assertRaises(release.ConsumerReleaseError),
                ):
                    release._sources(names)
                with patch.object(release, "MAX_TOTAL_SOURCE_BYTES", 40):
                    actual = release._sources(names)
            self.assertEqual(
                actual,
                {name: {"sha256": sha256(b"x").hexdigest(), "size_bytes": 1} for name in names},
            )

    def test_real_file_change_and_additional_source_are_detected(self):
        parent = (ROOT / ".verification").resolve()
        parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="consumer-safety-", dir=parent) as directory:
            root = Path(directory).resolve()
            self.assertTrue(root.is_relative_to(parent))
            for package in ("api", "core", "plugins"):
                (root / package).mkdir()
            source = root / "main.py"
            source.write_bytes(b"original source")
            with patch.object(release, "_ROOT", root):
                data = release.build_consumer_release()
                loaded = release.load_consumer_release(
                    data, expected_release_sha256=sha256(data).hexdigest()
                )
                source.write_bytes(b"modified source")
                with self.assertRaisesRegex(
                    release.ConsumerReleaseError, "IMPLEMENTATION_MISMATCH"
                ):
                    loaded.require_current()
                source.write_bytes(b"original source")
                (root / "core" / "added.py").write_bytes(b"additional source")
                with self.assertRaisesRegex(
                    release.ConsumerReleaseError, "IMPLEMENTATION_MISMATCH"
                ):
                    loaded.require_current()
