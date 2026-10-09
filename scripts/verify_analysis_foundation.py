"""Run bounded enterprise foundation checks against an explicitly disposable PG fixture.

This validates contracts/identity/persistence/storage/jobs/report seams. It does
not certify W00-W14 completion, vendor entitlement, real IdP/lab or release.
"""

from __future__ import annotations

import json
import os
import platform
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "apps/backend")]
MODULES = (
    "tests.test_malware_analysis_contracts",
    "tests.test_malware_analysis_policy",
    "tests.test_malware_analysis_evidence",
    "tests.test_malware_analysis_envelope",
    "tests.test_malware_analysis_retention",
    "tests.test_malware_analysis_custody",
    "tests.test_malware_analysis_reporting",
    "tests.test_malware_analysis_identity",
    "tests.test_malware_analysis_persistence",
    "tests.test_malware_analysis_jobs",
    "tests.test_malware_analysis_authority",
    "tests.test_malware_analysis_review",
)


def main() -> int:
    if (
        not os.environ.get("ANALYSIS_TEST_DSN")
        or os.environ.get("ANALYSIS_TEST_DB_ACK") != "fixture-only"
    ):
        print(
            "Requires ANALYSIS_TEST_DSN and ANALYSIS_TEST_DB_ACK=fixture-only for a disposable database.",
            file=sys.stderr,
        )
        return 2
    suite = unittest.defaultTestLoader.loadTestsFromNames(MODULES)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    # A skipped PG suite would silently turn a fixture-only green into a false DB proof.
    required_skips = [
        test.id()
        for test, _ in result.skipped
        if any(
            name in test.id()
            for name in ("persistence", "jobs", "identity", "authority", "review", "custody")
        )
    ]
    receipt = {
        "suite": "enterprise-foundation",
        "python": platform.python_version(),
        "checks_run": result.testsRun,
        "failures": len(result.failures),
        "errors": len(result.errors),
        "skipped": [{"test": test.id(), "reason": reason} for test, reason in result.skipped],
        "required_skips": required_skips,
        "passed": result.wasSuccessful() and not required_skips,
        "qualification_scope": "synthetic foundation with real fixture PostgreSQL",
        "release_certified": False,
        "vendor_calls": False,
        "sample_executed": False,
    }
    directory = ROOT / ".verification/malware-analysis"
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "foundation-results.json"
    path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps({"receipt": str(path), "passed": receipt["passed"], "checks": result.testsRun})
    )
    return 0 if receipt["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
