"""The child dependency closure must equal the running interpreter's lock."""

import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT)]
from tests import isolated_entry as entry


class IsolatedEntryClosureTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp(prefix="closure-"))
        self.addCleanup(shutil.rmtree, self.directory, True)
        for name, version in entry._locked_distributions():
            (self.directory / (name.replace("-", "_") + "-" + version + ".dist-info")).mkdir()

    def closure(self, value=None):
        with patch.dict(os.environ, {entry.ENVIRONMENT: str(value or self.directory)}):
            return entry.dependency_directory()

    def test_exact_lock_closure_is_accepted_and_appended_after_the_entry_source(self):
        self.assertEqual(self.closure(), self.directory.resolve())
        with patch.dict(os.environ, {entry.ENVIRONMENT: str(self.directory)}):
            command = entry.isolated_entry(ROOT / "scripts/provision_trial_database.py", "plan")
        self.assertEqual(command[:4], [sys.executable, "-I", "-B", "-c"])
        self.assertIn("sys.path.append(", command[4])
        self.assertEqual(command[5:], ["plan"])

    def test_missing_extra_or_wrong_version_distribution_is_refused(self):
        name, version = sorted(entry._locked_distributions())[0]
        present = self.directory / (name.replace("-", "_") + "-" + version + ".dist-info")
        present.rename(self.directory / (name.replace("-", "_") + "-0.0.0.dist-info"))
        with self.assertRaises(entry.DependencyClosureError):
            self.closure()
        (self.directory / (name.replace("-", "_") + "-0.0.0.dist-info")).rename(present)
        (self.directory / "accidental_pkg-1.0.dist-info").mkdir()
        with self.assertRaises(entry.DependencyClosureError):
            self.closure()

    def test_relative_or_multiple_directories_are_refused(self):
        for value in ("relative-deps", str(self.directory) + ";" + str(self.directory)):
            with self.subTest(value=value), self.assertRaises(entry.DependencyClosureError):
                self.closure(value)

    def test_unset_variable_keeps_the_historical_command(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop(entry.ENVIRONMENT, None)
            command = entry.isolated_entry(ROOT / "scripts/provision_trial_database.py", "x")
        self.assertEqual(command[:3], [sys.executable, "-I", "-B"])
        self.assertEqual(command[-1], "x")


if __name__ == "__main__":
    unittest.main()
