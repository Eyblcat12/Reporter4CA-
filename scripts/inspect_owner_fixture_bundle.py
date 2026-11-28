"""Read-only sealed bundle inspection; no apply/install or payload execution."""

from __future__ import annotations

import json
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def main(argv=None):
    try:
        from core.malware_analysis.reporting.owner_fixture_bundle import (
            OwnerFixtureBundleError,
            validate_fixture_bundle,
        )

        arguments = sys.argv[1:] if argv is None else argv
        if (
            type(arguments) is not list
            or len(arguments) != 4
            or arguments[0] != "--manifest"
            or arguments[2] != "--sha256"
        ):
            raise ValueError
        try:
            observed = validate_fixture_bundle(
                Path(arguments[1]), expected_manifest_sha256=arguments[3]
            )
        except OwnerFixtureBundleError as error:
            print(json.dumps({"error": error.code}, separators=(",", ":")))
            return 1
        print(
            json.dumps(asdict(observed), sort_keys=True, ensure_ascii=True, separators=(",", ":"))
        )
        return 0
    except Exception:
        print('{"error":"OWNER_FIXTURE_BUNDLE_CLI_INVALID"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
