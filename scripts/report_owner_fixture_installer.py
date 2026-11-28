"""Explicit fixture Plan/Apply entry. No automatic elevation, start or cleanup."""

from __future__ import annotations

import json
import re
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def main(argv=None):
    try:
        arguments = sys.argv[1:] if argv is None else argv
        if type(arguments) is not list or len(arguments) not in (5, 7):
            raise ValueError
        action = arguments[0]
        if (
            action not in ("plan", "apply-disabled")
            or arguments[1] != "--manifest"
            or arguments[3] != "--sha256"
            or not Path(arguments[2]).is_absolute()
            or not re.fullmatch(r"[0-9a-f]{64}", arguments[4])
        ):
            raise ValueError
        if (action == "plan" and len(arguments) != 5) or (
            action == "apply-disabled"
            and (
                len(arguments) != 7
                or arguments[5] != "--expected-plan-sha256"
                or not re.fullmatch(r"[0-9a-f]{64}", arguments[6])
            )
        ):
            raise ValueError
        from core.malware_analysis.reporting.owner_fixture_installer import (
            install_fixture_disabled,
            plan_fixture_installation,
        )

        keywords = dict(expected_manifest_sha256=arguments[4])
        if action == "plan":
            observed = plan_fixture_installation(Path(arguments[2]), **keywords)
        else:
            observed = install_fixture_disabled(
                Path(arguments[2]), expected_plan_digest=arguments[6], **keywords
            )
        print(
            json.dumps(asdict(observed), sort_keys=True, ensure_ascii=True, separators=(",", ":"))
        )
        return 0
    except Exception:
        # Never expose raw native/file exception text or imply an automatic rollback.
        print('{"error":"OWNER_FIXTURE_INSTALLER_REFUSED_OR_RECONCILIATION_REQUIRED"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
