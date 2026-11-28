"""Print a read-only complete worker-v2 ledger. No apply, installation or secrets."""

from __future__ import annotations

import os
import stat
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
_KEYS = frozenset(
    (
        "contract_version",
        "fixture_id",
        "base_python",
        "entry_path",
        "config_path",
        "root_certificate",
        "expected_sha256",
    )
)


def _run(argv=None):
    import json

    from core.malware_analysis.reporting.owner_deployment_plan import (
        OwnerDeploymentPlanError,
        _canonical_path,
        _identity,
        _observe_path,
    )
    from core.malware_analysis.reporting.owner_worker_deployment_plan import (
        plan_owner_worker_deployment,
    )
    from core.malware_analysis.reporting.report_owner_service import _json

    try:
        arguments = sys.argv[1:] if argv is None else argv
        if type(arguments) is not list or len(arguments) != 2 or arguments[0] != "--input":
            raise ValueError
        path = _canonical_path(arguments[1])
        before = _observe_path(path)
        if not stat.S_ISREG(before.st_mode) or not 1 <= before.st_size <= 65536:
            raise ValueError
        with path.open("rb") as stream:
            if _identity(os.fstat(stream.fileno())) != _identity(before):
                raise ValueError
            raw = stream.read(65537)
            if _identity(os.fstat(stream.fileno())) != _identity(before):
                raise ValueError
        if _identity(_observe_path(path)) != _identity(before) or len(raw) != before.st_size:
            raise ValueError
        body = _json(raw, 65536)
        if (
            set(body) != _KEYS
            or body["contract_version"] != "report-owner-worker-deployment-input-v1"
        ):
            raise ValueError
        plan = plan_owner_worker_deployment(
            **{key: body[key] for key in _KEYS if key != "contract_version"}
        )
        print(json.dumps(asdict(plan), sort_keys=True, ensure_ascii=True, separators=(",", ":")))
        return 0
    except OwnerDeploymentPlanError as error:
        print(json.dumps({"error": error.code}, separators=(",", ":")))
        return 1
    except Exception:
        print('{"error":"OWNER_WORKER_DEPLOYMENT_CLI_INPUT_INVALID"}')
        return 1


def main(argv=None):
    try:
        return _run(argv)
    except Exception:
        print('{"error":"OWNER_WORKER_DEPLOYMENT_CLI_INPUT_INVALID"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
