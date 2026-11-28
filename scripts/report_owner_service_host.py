"""Fixed protected SCM entry: base Python -I -B and --config ABSOLUTE_PATH.

This entry installs no service, writes no ACL and provides no console mode.
It must be packaged under the immutable installed root with its backend sources.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def _entry():
    args = sys.argv[1:]
    try:
        if (
            len(args) != 2
            or args[0] != "--config"
            or not Path(args[1]).is_absolute()
            or not sys.flags.isolated
            or not sys.flags.dont_write_bytecode
            or sys.prefix != sys.base_prefix
            or os.path.normcase(sys.executable)
            != os.path.normcase(getattr(sys, "_base_executable", ""))
            or any(name.upper().startswith("PG") for name in os.environ)
        ):
            return 1
        root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root / "apps/backend"))
        from core.malware_analysis.reporting.service_render_profile import (
            select_service_render_profile,
        )

        select_service_render_profile()
        from core.malware_analysis.reporting.report_owner_service import main

        return main()
    except BaseException:
        # Missing installed dependencies are a bounded refusal, never fallback.
        return 1


if __name__ == "__main__":
    raise SystemExit(_entry())
