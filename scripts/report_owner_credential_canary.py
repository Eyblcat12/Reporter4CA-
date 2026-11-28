"""Fixed SCM-only benign credential-canary entry; no installation or owner runtime."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def _entry():
    try:
        from core.malware_analysis.reporting.owner_credential_canary import main

        return main()
    except BaseException:
        return 1


if __name__ == "__main__":
    raise SystemExit(_entry())
