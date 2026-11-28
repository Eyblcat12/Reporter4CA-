"""Actual disposable Git comparisons for the narrowly reviewed generator seam."""

from __future__ import annotations

import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import check_template_studio_merge as gate
from scripts.check_template_studio_merge import (
    MAX_REVIEW_RECORD_BYTES,
    REVIEWED_GENERATOR_PATH,
    REVIEWED_SEAM_CONTRACT,
    REVIEWED_SEAM_RECORD_PATH,
    ChangedPath,
    _review_record,
    parse_name_status_z,
    protected_diff_violations,
    repository_assessment,
)


class ReviewedGeneratorSeamGateTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="reporter-seam-gate-")
        self.root = Path(self.temporary.name).resolve()
        self.addCleanup(self.cleanup_owned_fixture)
        self.assertEqual(self.root.parent, Path(tempfile.gettempdir()).resolve())
        self.git("init", "--initial-branch=main")
        for key, value in [
            ("user.name", "Seam gate synthetic test"),
            ("user.email", "fixture@example.invalid"),
            ("core.autocrlf", "false"),
            ("core.filemode", "true"),
        ]:
            self.git("config", key, value)
        self.write(".env.example", b"AUTO_REPORT_TEMPLATE_PACKS=1\n")
        self.write("apps/backend/core/config.py", b'os.getenv("AUTO_REPORT_TEMPLATE_PACKS", "1")\n')
        self.write(
            "apps/frontend/src/App.jsx",
            b"new URLSearchParams(search).get('view') === 'template-studio'\n",
        )
        self.write(
            "apps/frontend/src/components/layout/Sidebar.jsx", b'href="?view=template-studio"\n'
        )
        for path in [
            "apps/backend/core/report_generator.py",
            "apps/backend/core/report_orchestrator.py",
            "apps/backend/core/report_snapshot.py",
        ]:
            self.write(path, b"# synthetic original\n")
        self.commit()
        self.base = self.git("rev-parse", "HEAD").decode().strip()
        self.before = self.git("show", f"HEAD:{REVIEWED_GENERATOR_PATH}")

    def cleanup_owned_fixture(self):
        self.assertEqual(self.root.parent, Path(tempfile.gettempdir()).resolve())
        self.assertTrue(self.root.name.startswith("reporter-seam-gate-"))
        self.temporary.cleanup()

    def git(self, *arguments):
        result = subprocess.run(
            ["git", "-C", str(self.root), *arguments], capture_output=True, check=False
        )
        if result.returncode:
            self.fail(result.stderr.decode(errors="replace"))
        return result.stdout

    def write(self, path, value):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(value)

    def commit(self):
        self.git("add", "--all")
        self.git("-c", "commit.gpgsign=false", "commit", "-m", "Synthetic seam fixture")

    def candidate(self, *, record=True, **changes):
        after = b"# synthetic exact integrated seam\n"
        self.write(REVIEWED_GENERATOR_PATH, after)
        data = dict(
            contract_version=REVIEWED_SEAM_CONTRACT,
            decision="ADR-25",
            protected_path=REVIEWED_GENERATOR_PATH,
            base_file_sha256=hashlib.sha256(self.before).hexdigest(),
            target_file_sha256=hashlib.sha256(after).hexdigest(),
        )
        data.update(changes)
        if record:
            self.write(REVIEWED_SEAM_RECORD_PATH, json.dumps(data).encode())
        return data

    def assessment(self):
        return repository_assessment(self.root, self.base)

    def test_default_helper_still_rejects_generator_and_all_other_protected_paths(self):
        changes = [
            ChangedPath("M", REVIEWED_GENERATOR_PATH),
            ChangedPath("M", "apps/backend/core/report_snapshot.py"),
            ChangedPath("M", "apps/backend/templates/full/report.docx"),
        ]
        self.assertEqual(len(protected_diff_violations(changes)), 3)
        self.assertEqual(self.assessment(), ([], False))

    def test_exact_record_and_committed_before_after_bytes_allow_only_one_modification(self):
        self.candidate()
        self.commit()
        self.assertEqual(self.assessment(), ([], True))
        # The exception proves committed HEAD, not uncommitted author assertions.
        self.write(REVIEWED_GENERATOR_PATH, b"uncommitted bytes\n")
        self.assertEqual(self.assessment(), ([], True))

    def test_no_record_cannot_exempt_real_generator_modification(self):
        self.candidate(record=False)
        self.commit()
        violations, used = self.assessment()
        self.assertFalse(used)
        self.assertTrue(any(REVIEWED_GENERATOR_PATH in value for value in violations))

    def test_wrong_old_digest_and_wrong_new_digest_deny(self):
        for field in ["base_file_sha256", "target_file_sha256"]:
            with self.subTest(field=field):
                self.candidate(**{field: "0" * 64})
                self.commit()
                violations, used = self.assessment()
                self.assertFalse(used)
                self.assertIn("Reviewed seam file digest mismatch", violations)

    def test_new_generator_edit_after_reviewed_commit_invalidates_record(self):
        self.candidate()
        self.commit()
        self.write(REVIEWED_GENERATOR_PATH, b"# unreviewed later edit\n")
        self.commit()
        violations, used = self.assessment()
        self.assertFalse(used)
        self.assertIn("Reviewed seam file digest mismatch", violations)

    def test_extra_protected_snapshot_or_template_modification_stays_forbidden(self):
        self.candidate()
        self.write("apps/backend/core/report_snapshot.py", b"# forbidden snapshot edit\n")
        self.write("apps/backend/templates/full/extra.docx", b"synthetic inert bytes")
        self.commit()
        violations, used = self.assessment()
        self.assertFalse(used)
        self.assertTrue(any("report_snapshot.py" in value for value in violations))
        self.assertTrue(any("extra.docx" in value for value in violations))

    def test_rename_away_from_generator_stays_forbidden(self):
        self.candidate()
        self.git("mv", REVIEWED_GENERATOR_PATH, "apps/backend/core/renamed_generator.py")
        self.commit()
        # The unchanged static guard also rejects a now-missing protected file.
        with (
            patch.object(gate, "ROOT", self.root),
            patch.object(sys, "argv", ["gate", "--base-ref", self.base]),
            patch("sys.stderr", new_callable=io.StringIO) as error,
        ):
            self.assertEqual(gate.main(), 2)
        self.assertIn("merge gate could not run", error.getvalue())

    def test_executable_mode_transition_does_not_use_exception(self):
        self.candidate()
        self.git("add", "--all")
        self.git("update-index", "--chmod=+x", REVIEWED_GENERATOR_PATH)
        self.git(
            "-c", "commit.gpgsign=false", "commit", "-m", "Synthetic executable mode transition"
        )
        violations, used = self.assessment()
        self.assertFalse(used)
        self.assertIn("Reviewed seam requires ordinary non-executable files", violations)

    def test_ancestor_bytes_come_from_actual_merge_base_not_base_branch_tip(self):
        self.candidate()
        self.commit()
        self.git("switch", "-c", "comparison-branch", self.base)
        self.write(REVIEWED_GENERATOR_PATH, b"# changed base branch tip\n")
        self.commit()
        base_tip = self.git("rev-parse", "HEAD").decode().strip()
        self.git("switch", "main")
        self.assertEqual(repository_assessment(self.root, base_tip), ([], True))

    def test_record_is_committed_regular_blob_and_cannot_be_untracked_override(self):
        self.candidate(record=False)
        self.commit()
        self.candidate()
        violations, used = self.assessment()
        self.assertFalse(used)
        self.assertTrue(violations)

    def test_strict_record_schema_rejects_unknown_approval_commands_paths_and_duplicates(self):
        record = self.candidate()
        for changed in [
            dict(record, reviewed=True),
            dict(record, command="arbitrary command"),
            dict(record, protected_path="apps/backend/core/report_snapshot.py"),
            dict(record, decision="ADR-14"),
            dict(record, base_file_sha256="A" * 64),
        ]:
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                _review_record(json.dumps(changed).encode())
        raw = json.dumps(record).encode()[:-1] + b',"decision":"ADR-25"}'
        for payload in [raw, b"[]", b"\xff", b" " * (MAX_REVIEW_RECORD_BYTES + 1)]:
            with self.subTest(payload_size=len(payload)), self.assertRaises(ValueError):
                _review_record(payload)

    def test_ci_output_is_fixed_and_written_only_after_valid_committed_assessment(self):
        self.candidate()
        self.commit()
        output = self.root / "github-output"
        with (
            patch.object(gate, "ROOT", self.root),
            patch.object(sys, "argv", ["gate", "--base-ref", self.base, "--emit-github-output"]),
            patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}),
            patch("sys.stdout", new_callable=io.StringIO),
        ):
            self.assertEqual(gate.main(), 0)
        self.assertEqual(output.read_text(), "seam_exception_used=true\n")
        self.write(REVIEWED_GENERATOR_PATH, b"# unreviewed after output\n")
        self.commit()
        with (
            patch.object(gate, "ROOT", self.root),
            patch.object(sys, "argv", ["gate", "--base-ref", self.base, "--emit-github-output"]),
            patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}),
            patch("sys.stderr", new_callable=io.StringIO),
        ):
            self.assertEqual(gate.main(), 1)
        self.assertEqual(output.read_text(), "seam_exception_used=true\n")

    def test_workflow_runs_fixed_legacy_and_integrated_tests_when_exception_used(self):
        text = (Path(__file__).resolve().parents[1] / ".github/workflows/ci.yml").read_text(
            encoding="utf-8"
        )
        self.assertIn("id: renderer_boundary", text)
        self.assertIn("--emit-github-output", text)
        required = text.split(
            "      - name: Verify exact reviewed FULL renderer seam and legacy output contracts", 1
        )[1].split("      - name:", 1)[0]
        self.assertIn("if: steps.renderer_boundary.outputs.seam_exception_used == 'true'", required)
        self.assertIn("python -m unittest -v", required)
        for module in [
            "tests.test_report_generator",
            "tests.test_report_integrity",
            "tests.test_docx_golden",
            "tests.test_report_snapshot",
            "tests.test_malware_analysis_integrated_generator",
            "tests.test_malware_analysis_integrated_renderer",
            "tests.test_malware_analysis_integrated_renderer_review",
            "tests.test_reviewed_generator_seam_gate",
        ]:
            self.assertIn(module, required)
        self.assertNotIn("continue-on-error", required)
        self.assertNotIn("${{", required)

    def test_oversized_committed_record_denies_before_body_materialization(self):
        self.candidate()
        self.write(REVIEWED_SEAM_RECORD_PATH, b" " * (MAX_REVIEW_RECORD_BYTES + 1))
        self.commit()
        with patch.object(gate, "git_output", wraps=gate.git_output) as commands:
            violations, used = self.assessment()
        self.assertFalse(used)
        self.assertIn("Reviewed seam committed blob size is invalid", violations)
        self.assertNotIn(
            (self.root, "show", "HEAD:" + REVIEWED_SEAM_RECORD_PATH),
            [call.args for call in commands.call_args_list],
        )

    def test_dash_prefixed_base_ref_denies_before_git_diff(self):
        with patch.object(gate, "git_output", wraps=gate.git_output) as commands:
            with self.assertRaises(ValueError):
                repository_assessment(self.root, "--output=untrusted")
        self.assertFalse(any("diff" in call.args[1:] for call in commands.call_args_list))

    def test_rename_parser_still_records_both_protected_source_and_destination(self):
        changes = parse_name_status_z(
            b"R100\0apps/backend/core/report_generator.py\0apps/backend/core/moved.py\0"
        )
        self.assertEqual(
            changes,
            [
                ChangedPath("R100", REVIEWED_GENERATOR_PATH),
                ChangedPath("R100", "apps/backend/core/moved.py"),
            ],
        )
        self.assertEqual(protected_diff_violations(changes), ["R100\t" + REVIEWED_GENERATOR_PATH])


if __name__ == "__main__":
    unittest.main()
