"""Explicit paired Plan/apply-disabled CLI; never elevation, start or cleanup."""

import json
import re
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def main(argv=None):
    try:
        args = sys.argv[1:] if argv is None else argv
        if (
            type(args) is list
            and len(args) == 3
            and args[0] == "inspect"
            and args[1] == "--ledger"
            and type(args[2]) is str
            and Path(args[2]).is_absolute()
        ):
            from core.malware_analysis.reporting.paired_install_ledger import (
                inspect_paired_install_ledger,
            )

            result = inspect_paired_install_ledger(Path(args[2]))
            print(
                json.dumps(asdict(result), sort_keys=True, ensure_ascii=True, separators=(",", ":"))
            )
            return 0
        if (
            type(args) is not list
            or len(args) not in (7, 9)
            or args[0] not in ("plan", "apply-disabled")
            or args[1] != "--manifest"
            or args[3] != "--sha256"
            or args[5] != "--ledger"
            or any(type(arg) is not str for arg in args)
            or not Path(args[2]).is_absolute()
            or not Path(args[6]).is_absolute()
            or re.fullmatch(r"[0-9a-f]{64}", args[4]) is None
        ):
            raise ValueError
        if (args[0] == "plan" and len(args) != 7) or (
            args[0] == "apply-disabled"
            and (
                len(args) != 9
                or args[7] != "--expected-plan-sha256"
                or re.fullmatch(r"[0-9a-f]{64}", args[8]) is None
            )
        ):
            raise ValueError
        from core.malware_analysis.reporting.paired_service_installer import (
            install_paired_services_disabled,
            plan_paired_service_installation,
        )

        kwargs = dict(expected_manifest_sha256=args[4], ledger_path=Path(args[6]))
        if args[0] == "plan":
            result = plan_paired_service_installation(Path(args[2]), **kwargs)
        else:
            result = install_paired_services_disabled(
                Path(args[2]), expected_plan_digest=args[8], **kwargs
            )
        print(json.dumps(asdict(result), sort_keys=True, ensure_ascii=True, separators=(",", ":")))
        return 0
    except BaseException:
        print('{"error":"PAIRED_INSTALLER_REFUSED_OR_RECONCILIATION_REQUIRED"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
