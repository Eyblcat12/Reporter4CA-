"""Verify that Template Studio remains isolated from Reporter Pro's default flow."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Iterable

ROOT = Path(__file__).resolve().parents[1]
PROTECTED_PATHS = frozenset(
    {
        "apps/backend/core/report_generator.py",
        "apps/backend/core/report_orchestrator.py",
        "apps/backend/core/report_snapshot.py",
    }
)
PROTECTED_PREFIXES = ("apps/backend/templates/",)
FORBIDDEN_TRACKED_PREFIXES = (
    "apps/backend/data/",
    "artifacts/",
    "logs/",
)
FORBIDDEN_TRACKED_NAMES = frozenset({".env", ".env.local"})
FORBIDDEN_TRACKED_SUFFIXES = (".generated.docx", ".db", ".sqlite", ".sqlite3")
ALLOWED_TRACKED_ARTIFACT_PATHS = frozenset({"artifacts/README.md"})
REVIEWED_GENERATOR_PATH = "apps/backend/core/report_generator.py"
REVIEWED_SEAM_RECORD_PATH = "docs/malware-analysis-plan/reviewed-generator-seam.json"
REVIEWED_SEAM_CONTRACT = "integrated-full-generator-seam-v1"
MAX_REVIEW_RECORD_BYTES = 4096
MAX_REVIEWED_GENERATOR_BYTES = 4 * 1024 * 1024
_SHA256 = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class ChangedPath:
    status: str
    path: str


def normalize_repo_path(value: str) -> str:
    normalized = PurePosixPath(value.replace("\\", "/")).as_posix()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    if normalized == "." or normalized.startswith("../"):
        raise ValueError(f"Unsafe repository path: {value}")
    return normalized


def protected_diff_violations(changes: Iterable[ChangedPath]) -> list[str]:
    violations: list[str] = []
    for change in changes:
        path = normalize_repo_path(change.path)
        if path in PROTECTED_PATHS or path.startswith(PROTECTED_PREFIXES):
            violations.append(f"{change.status}\t{path}")
    return sorted(set(violations))


def forbidden_tracked_violations(paths: Iterable[str]) -> list[str]:
    violations: list[str] = []
    for candidate in paths:
        path = normalize_repo_path(candidate)
        if path in ALLOWED_TRACKED_ARTIFACT_PATHS:
            continue
        name = PurePosixPath(path).name
        lower = path.lower()
        if (
            path.startswith(FORBIDDEN_TRACKED_PREFIXES)
            or name in FORBIDDEN_TRACKED_NAMES
            or lower.endswith(FORBIDDEN_TRACKED_SUFFIXES)
        ):
            violations.append(path)
    return sorted(set(violations))


def static_contract_violations(root: Path = ROOT) -> list[str]:
    violations: list[str] = []
    env_text = (root / ".env.example").read_text(encoding="utf-8")
    if not re.search(r"(?m)^AUTO_REPORT_TEMPLATE_PACKS=1$", env_text):
        violations.append(
            ".env.example must expose Template Studio with AUTO_REPORT_TEMPLATE_PACKS=1"
        )

    config_text = (root / "apps/backend/core/config.py").read_text(encoding="utf-8")
    if not re.search(r'os\.getenv\(\s*"AUTO_REPORT_TEMPLATE_PACKS"\s*,\s*"1"\s*\)', config_text):
        violations.append("Template Studio backend fallback must remain available (1)")

    app_text = (root / "apps/frontend/src/App.jsx").read_text(encoding="utf-8")
    if "import.meta.env.VITE_TEMPLATE_STUDIO" in app_text:
        violations.append("Template Studio route must not require a separate frontend build flag")
    if "new URLSearchParams(search).get('view') === 'template-studio'" not in app_text:
        violations.append("Frontend must retain the isolated Template Studio route")

    sidebar_text = (root / "apps/frontend/src/components/layout/Sidebar.jsx").read_text(
        encoding="utf-8"
    )
    if 'href="?view=template-studio"' not in sidebar_text:
        violations.append("Reporter Pro sidebar must expose Template Studio")

    for relative in PROTECTED_PATHS:
        text = (root / relative).read_text(encoding="utf-8")
        if re.search(r"(?m)^\s*(?:from|import)\s+.*template_(?:pack|profile)", text):
            violations.append(f"Legacy module imports Template Pack runtime: {relative}")
    return violations


def parse_name_status_z(payload: bytes) -> list[ChangedPath]:
    fields = payload.decode("utf-8", errors="strict").split("\0")
    result: list[ChangedPath] = []
    index = 0
    while index < len(fields) and fields[index]:
        status = fields[index]
        index += 1
        if index >= len(fields) or not fields[index]:
            raise ValueError("Incomplete git name-status payload")
        first_path = fields[index]
        index += 1
        if status.startswith(("R", "C")):
            if index >= len(fields) or not fields[index]:
                raise ValueError("Incomplete git rename/copy payload")
            result.append(ChangedPath(status=status, path=first_path))
            result.append(ChangedPath(status=status, path=fields[index]))
            index += 1
        else:
            result.append(ChangedPath(status=status, path=first_path))
    return result


def git_output(root: Path, *arguments: str) -> bytes:
    process = subprocess.run(
        ["git", "-C", str(root), *arguments],
        check=False,
        capture_output=True,
    )
    if process.returncode:
        detail = process.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(detail or f"git {' '.join(arguments)} failed")
    return process.stdout


def _regular_blob(root: Path, revision: str, path: str, *, max_bytes: int) -> bytes | None:
    """Read committed ordinary-file bytes only; symlink/mode/copy is no exception."""
    entry = git_output(root, "ls-tree", "-l", "-z", revision, "--", path)
    if not entry:
        return None
    fields = entry.rstrip(b"\0").split(b"\t")
    if len(fields) != 2 or fields[1] != path.encode("ascii"):
        raise ValueError("Reviewed seam tree entry is invalid")
    header = fields[0].split()
    if len(header) != 4 or header[:2] != [b"100644", b"blob"]:
        raise ValueError("Reviewed seam requires ordinary non-executable files")
    if not header[3].isdigit() or not 0 < int(header[3]) <= max_bytes:
        raise ValueError("Reviewed seam committed blob size is invalid")
    return git_output(root, "show", f"{revision}:{path}")


def _review_record(payload: bytes) -> dict[str, str]:
    """An integrity commitment, never an approval token or reviewer identity."""
    if type(payload) is not bytes or not 1 <= len(payload) <= MAX_REVIEW_RECORD_BYTES:
        raise ValueError("Reviewed seam record size is invalid")

    def pairs(items):
        value = {}
        for key, item in items:
            if key in value:
                raise ValueError("Reviewed seam record has duplicate fields")
            value[key] = item
        return value

    try:
        record = json.loads(payload.decode("utf-8"), object_pairs_hook=pairs)
    except (ValueError, UnicodeError, RecursionError):
        raise ValueError("Reviewed seam record JSON is invalid") from None
    expected = {
        "contract_version",
        "decision",
        "protected_path",
        "base_file_sha256",
        "target_file_sha256",
    }
    if (
        type(record) is not dict
        or set(record) != expected
        or any(type(v) is not str for v in record.values())
    ):
        raise ValueError("Reviewed seam record schema is invalid")
    if (
        record["contract_version"] != REVIEWED_SEAM_CONTRACT
        or record["decision"] != "ADR-25"
        or record["protected_path"] != REVIEWED_GENERATOR_PATH
        or _SHA256.fullmatch(record["base_file_sha256"]) is None
        or _SHA256.fullmatch(record["target_file_sha256"]) is None
    ):
        raise ValueError("Reviewed seam record pins are invalid")
    return record


def reviewed_generator_seam(root: Path, base_ref: str, changes: Iterable[ChangedPath]) -> bool:
    """Permit one exact reviewed generator modification; all other paths stay protected.

    The record pins bytes, not authority. Normal independent maintainer review and
    mandatory CI regressions still apply; a branch author can edit repository code.
    """
    protected = [change for change in changes if protected_diff_violations((change,))]
    if protected != [ChangedPath("M", REVIEWED_GENERATOR_PATH)]:
        return False
    payload = _regular_blob(
        root, "HEAD", REVIEWED_SEAM_RECORD_PATH, max_bytes=MAX_REVIEW_RECORD_BYTES
    )
    if payload is None:
        return False
    record = _review_record(payload)
    base_commit = _resolved_commit(root, base_ref)
    ancestors = (
        git_output(root, "merge-base", "--all", base_commit, "HEAD").decode("ascii").splitlines()
    )
    if len(ancestors) != 1:
        raise ValueError("Reviewed seam requires one comparison merge base")
    before = _regular_blob(
        root, ancestors[0], REVIEWED_GENERATOR_PATH, max_bytes=MAX_REVIEWED_GENERATOR_BYTES
    )
    after = _regular_blob(
        root, "HEAD", REVIEWED_GENERATOR_PATH, max_bytes=MAX_REVIEWED_GENERATOR_BYTES
    )
    if before is None or after is None:
        raise ValueError("Reviewed seam generator is missing")
    if (
        hashlib.sha256(before).hexdigest() != record["base_file_sha256"]
        or hashlib.sha256(after).hexdigest() != record["target_file_sha256"]
    ):
        raise ValueError("Reviewed seam file digest mismatch")
    return True


def _resolved_commit(root: Path, base_ref: str) -> str:
    if type(base_ref) is not str or not base_ref or base_ref.startswith("-"):
        raise ValueError("Comparison base ref is invalid")
    commit = (
        git_output(root, "rev-parse", "--verify", "--end-of-options", f"{base_ref}^{{commit}}")
        .decode("ascii")
        .strip()
    )
    if re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", commit) is None:
        raise ValueError("Comparison base commit is invalid")
    return commit


def repository_assessment(root: Path = ROOT, base_ref: str = "") -> tuple[list[str], bool]:
    tracked = git_output(root, "ls-files", "-z").decode("utf-8").split("\0")
    violations = [
        f"Forbidden tracked runtime/customer artifact: {path}"
        for path in forbidden_tracked_violations(path for path in tracked if path)
    ]
    violations.extend(static_contract_violations(root))
    seam_used = False
    if base_ref:
        base_commit = _resolved_commit(root, base_ref)
        changes = parse_name_status_z(
            git_output(root, "diff", "--name-status", "-z", f"{base_commit}...HEAD")
        )
        try:
            seam_used = reviewed_generator_seam(root, base_commit, changes)
        except ValueError as error:
            violations.append(str(error))
        violations.extend(
            f"Protected default-flow path changed: {item}"
            for item in protected_diff_violations(
                change
                for change in changes
                if not (seam_used and change == ChangedPath("M", REVIEWED_GENERATOR_PATH))
            )
        )
    return violations, seam_used


def repository_violations(root: Path = ROOT, base_ref: str = "") -> list[str]:
    return repository_assessment(root, base_ref)[0]


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Check Template Studio's disabled-by-default merge boundary."
    )
    parser.add_argument(
        "--base-ref",
        default="",
        help="Optional trusted merge-base ref/SHA used to protect default templates and renderer.",
    )
    parser.add_argument(
        "--emit-github-output",
        action="store_true",
        help="After success only, emit fixed seam_exception_used output for mandatory CI tests.",
    )
    arguments = parser.parse_args()
    try:
        violations, seam_used = repository_assessment(ROOT, arguments.base_ref.strip())
    except (OSError, UnicodeError, ValueError, RuntimeError) as exc:
        print(f"Template Studio merge gate could not run: {exc}", file=sys.stderr)
        return 2
    if violations:
        print("Template Studio merge gate failed:", file=sys.stderr)
        for violation in violations:
            print(f"- {violation}", file=sys.stderr)
        return 1
    if arguments.emit_github_output:
        output = os.environ.get("GITHUB_OUTPUT")
        if not output:
            print("GitHub output target is required", file=sys.stderr)
            return 2
        try:
            with open(output, "a", encoding="utf-8", newline="\n") as stream:
                stream.write("seam_exception_used=" + str(seam_used).lower() + "\n")
        except OSError:
            print("GitHub output could not be written", file=sys.stderr)
            return 2
    suffix = f" against {arguments.base_ref}" if arguments.base_ref else ""
    print(f"Template Studio merge boundary is intact{suffix}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
