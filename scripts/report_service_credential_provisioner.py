"""Fixed SCM-only service-context credential provisioner entry (ADR88).

Runs only when the SCM starts it as the exact sealed service account. No console
mode, no installation, no production host authority.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def _entry():
    try:
        from core.malware_analysis.reporting.service_credential_provisioner import main

        return main()
    except BaseException:
        return 1


if __name__ == "__main__":
    raise SystemExit(_entry())
