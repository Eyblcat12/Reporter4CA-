"""Prepare one pinned vendor runtime locally; never execute or install it."""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def main(argv=None):
    from core.malware_analysis.reporting.owner_fixture_bundle import _absolute, _json, _read
    from core.malware_analysis.reporting.paired_runtime_source import (
        PairedRuntimeSourceError,
        prepare_paired_runtime_source,
    )

    try:
        args = sys.argv[1:] if argv is None else argv
        if type(args) is not list or len(args) != 2 or args[0] != "--input":
            raise ValueError
        _, _, raw = _read(_absolute(args[1]), 65536, capture=True)
        result = prepare_paired_runtime_source(_json(raw))
        print(json.dumps(result, ensure_ascii=True, sort_keys=True, separators=(",", ":")))
        return 0
    except PairedRuntimeSourceError as error:
        print(json.dumps({"error": error.code}, separators=(",", ":")))
        return 1
    except Exception:
        print('{"error":"PAIRED_RUNTIME_SOURCE_REFUSED"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
