"""Fixed protected API SCM entry; no installation or console mode."""

import os
import sys
from pathlib import Path


def _entry():
    # Reject interactive/unknown arguments before importing optional installed
    # dependencies. Missing dependencies still exit silently without a fallback.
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
        from core.malware_analysis.http_boundary.api_service import main

        return main()
    except BaseException:
        return 1


if __name__ == "__main__":
    raise SystemExit(_entry())
