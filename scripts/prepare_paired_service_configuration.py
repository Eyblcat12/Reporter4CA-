"""Generate paired config files only; no installation or credential operation."""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def main(argv=None):
    from core.malware_analysis.reporting.owner_fixture_bundle import _absolute, _json, _read
    from core.malware_analysis.reporting.paired_service_configuration import (
        PairedConfigurationError,
        prepare_paired_service_configuration,
    )

    try:
        args = sys.argv[1:] if argv is None else argv
        if type(args) is not list or len(args) != 2 or args[0] != "--input":
            raise ValueError
        _, _, raw = _read(_absolute(args[1]), 65536, capture=True)
        result = prepare_paired_service_configuration(_json(raw))
        print(json.dumps(result, ensure_ascii=True, sort_keys=True, separators=(",", ":")))
        return 0
    except PairedConfigurationError as error:
        print(json.dumps({"error": error.code}, separators=(",", ":")))
        return 1
    except Exception:
        print('{"error":"PAIRED_CONFIGURATION_INPUT_INVALID"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
