"""Trial database provisioning CLI (ADR89); release engineer only, never a service.

  plan           --input <in.json> --credentials <cred.json>
  apply          --input <in.json> --credentials <cred.json> --expected-plan-sha256 <digest>
  verify         --input <in.json> --credentials <cred.json>
  carry-evidence --input <in.json> --credentials <cred.json> --case <case-uuid>
                 --from <first evidence root> --to <second evidence root>

The input is non-secret and belongs in the trial record. The credentials file
holds DSNs (with passwords) for admin and the five LOGINs; keep it outside the
kit and the record. Output is one JSON document; errors are one bounded code.
Run it with the kit runtime: python.exe -I -B <payload>\\scripts\\provision_trial_database.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))

_OPTIONS = {
    "plan": ("--input", "--credentials"),
    "apply": ("--input", "--credentials", "--expected-plan-sha256"),
    "verify": ("--input", "--credentials"),
    "carry-evidence": ("--input", "--credentials", "--case", "--from", "--to"),
}


def _read(path):
    raw = Path(path).read_bytes()
    if not 1 <= len(raw) <= 262144 or raw[:3] == b"\xef\xbb\xbf":
        raise ValueError
    return json.loads(raw.decode("utf-8"))


def _arguments(args):
    if not args or args[0] not in _OPTIONS:
        return None
    names = _OPTIONS[args[0]]
    rest = args[1:]
    if len(rest) != 2 * len(names) or tuple(rest[0::2]) != names:
        return None
    return args[0], dict(zip(names, rest[1::2]))


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    try:
        from core.malware_analysis.persistence import trial_provisioning as t
        from core.malware_analysis.persistence.migrations import PersistenceError

        try:
            parsed = _arguments(args)
            if (
                parsed is None
                or not sys.flags.isolated
                or not sys.flags.dont_write_bytecode
                or any(name.upper().startswith("PG") for name in os.environ)
            ):
                raise t.TrialProvisioningError("TRIAL_DATABASE_ENTRY_INVALID")
            command, options = parsed
            try:
                trial = t.parse_input(_read(options["--input"]))
                credentials = t.parse_credentials(_read(options["--credentials"]))
            except t.TrialProvisioningError:
                raise
            except Exception:
                raise t.TrialProvisioningError("TRIAL_DATABASE_INPUT_INVALID") from None
            from core.malware_analysis.persistence import connect

            try:
                if command == "plan":
                    result = t.plan(trial, credentials, connect)
                elif command == "apply":
                    result = t.apply(
                        trial,
                        credentials,
                        connect,
                        expected_plan_digest=options["--expected-plan-sha256"],
                    )
                elif command == "verify":
                    result = dict(
                        contract_version=t.RECEIPT_CONTRACT,
                        input_sha256=trial.raw_sha256,
                        preflights=t.verify_lanes(trial, credentials, connect),
                    )
                else:
                    result = t.carry_evidence(
                        trial,
                        credentials,
                        connect,
                        case_id=options["--case"],
                        source_root=options["--from"],
                        target_root=options["--to"],
                    )
            except PersistenceError:
                # Connection refused, schema mismatch or unsafe role: no detail.
                raise t.TrialProvisioningError("TRIAL_DATABASE_PERSISTENCE_REFUSED") from None
            except Exception as error:
                # A driver error (permission, constraint, lost connection) after
                # connect: an open admin transaction is rolled back, and a rerun
                # with the same input resumes. Never echo the driver message.
                if type(error).__module__.split(".")[0] != "psycopg":
                    raise
                raise t.TrialProvisioningError("TRIAL_DATABASE_DRIVER_REFUSED") from None
        except t.TrialProvisioningError as error:
            sys.stdout.write(json.dumps(dict(error=error.code)) + "\n")
            return 1
        sys.stdout.write(json.dumps(result, indent=2, sort_keys=True) + "\n")
        return 0
    except BaseException:
        # Never echo a DSN, SQL text or driver message.
        sys.stdout.write(json.dumps(dict(error="TRIAL_DATABASE_FAILED")) + "\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
