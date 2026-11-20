"""Build a fresh offline paired-service payload; no install/download/secret IO."""

import json
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def main(argv=None):
    from core.malware_analysis.reporting.paired_payload_builder import (
        CP315_WHEEL_PROFILE,
        PairedPayloadError,
        _path,
        _read_file,
        build_paired_service_payload,
    )

    try:
        arguments = sys.argv[1:] if argv is None else argv
        if type(arguments) is not list or len(arguments) != 2 or arguments[0] != "--input":
            raise ValueError
        raw = _read_file(_path(arguments[1]), 65536)
        if not raw or raw.startswith(b"\xef\xbb\xbf") or b"\x00" in raw:
            raise ValueError

        def pairs(items):
            result = {}
            for key, value in items:
                if key in result:
                    raise ValueError
                result[key] = value
            return result

        def constant(value):
            raise ValueError

        body = json.loads(
            raw.decode("utf-8", "strict"), object_pairs_hook=pairs, parse_constant=constant
        )
        if (
            type(body) is not dict
            or set(body)
            != {"contract_version", "source_root", "expected_source_head", "wheels", "output_root"}
            or body["contract_version"]
            not in (
                "report-paired-service-payload-input-v1",
                "report-paired-service-payload-input-v2",
            )
            or type(body["wheels"]) is not dict
        ):
            raise ValueError
        profile = (
            CP315_WHEEL_PROFILE
            if body["contract_version"] == "report-paired-service-payload-input-v2"
            else None
        )
        result = build_paired_service_payload(
            **{key: value for key, value in body.items() if key != "contract_version"},
            profile=profile,
        )
        print(json.dumps(asdict(result), ensure_ascii=True, sort_keys=True, separators=(",", ":")))
        return 0
    except PairedPayloadError as error:
        print(json.dumps({"error": error.code}, separators=(",", ":")))
        return 1
    except Exception:
        print('{"error":"PAIRED_PAYLOAD_CLI_INPUT_INVALID"}')
        return 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        print('{"error":"PAIRED_PAYLOAD_CLI_INPUT_INVALID"}')
        raise SystemExit(1)
