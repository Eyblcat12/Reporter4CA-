"""Administrator preparation for one service-context credential provisioning run.

Validates the operator's protected secret drop with the consuming service's own
parsers, then writes one new non-secret provisioner config and prints the exact
sc.exe sequence. It never touches the vault, SCM, ACLs or the drop itself.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))


def _entry():
    if not sys.flags.isolated or not sys.flags.dont_write_bytecode:
        sys.stdout.write('{"error": "CREDENTIAL_PROVISION_ENTRY_INVALID"}\n')
        return 1
    try:
        from core.malware_analysis.reporting.service_credential_provisioner import prepare_main

        return prepare_main()
    except BaseException:
        sys.stdout.write('{"error": "CREDENTIAL_PROVISION_FAILED"}\n')
        return 1


if __name__ == "__main__":
    raise SystemExit(_entry())
