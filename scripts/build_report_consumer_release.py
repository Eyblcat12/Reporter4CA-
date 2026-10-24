"""Build consumer release observation for external qualification and deployment pins."""

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))
from core.report_consumer_release import build_consumer_release


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="New file; existing releases are never overwritten",
    )
    args = parser.parse_args()
    data = build_consumer_release()
    with args.output.open("xb") as output:
        output.write(data)
    body = json.loads(data)
    print(
        json.dumps(
            dict(
                schema=body["schema"],
                source_files=len(body["sources"]),
                size_bytes=len(data),
                release_sha256=hashlib.sha256(data).hexdigest(),
            ),
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
