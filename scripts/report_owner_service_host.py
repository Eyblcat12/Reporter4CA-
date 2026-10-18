"""Fixed protected SCM entry: run only with base Python -I -B and --config PATH.

This entry installs no service, writes no ACL and provides no console mode.
It must be packaged under the immutable installed root with its backend sources.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))

if __name__ == "__main__":
    from core.malware_analysis.reporting.report_owner_service import main

    raise SystemExit(main())
