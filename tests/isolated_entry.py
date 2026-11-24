"""Child-interpreter commands for script entries under the supported runtime.

A payload entry runs from a payload root whose ``apps/backend`` holds the
pinned wheels next to the source. In this source tree the same pinned closure
has to be named explicitly. The runner sets REPORTER_TEST_DEPENDENCY_PATH to
one absolute directory holding exactly the distributions of the lock that
matches the running interpreter (the cp315 lock on CPython 3.15). Nothing is
taken from the interpreter's own path configuration: an embeddable runtime
whose ``._pth`` was edited to add packages is not a supported runtime.

Without the variable the historical command is used unchanged, which is right
for the original venv profile whose site-packages is the installed lock.
"""

import importlib.util
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENVIRONMENT = "REPORTER_TEST_DEPENDENCY_PATH"
_TRANSFER = ROOT / "scripts/rebind_paired_payload_receipt.py"


class DependencyClosureError(AssertionError):
    pass


def _locked_distributions():
    spec = importlib.util.spec_from_file_location("isolated_entry_lock_reader", _TRANSFER)
    reader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reader)
    if sys.version_info[:2] == (3, 15):
        raw = (ROOT / reader.CP315_LOCK_NAME).read_bytes()
        profile = reader.cp315_locked_profile(raw)
    else:
        raw = (ROOT / reader.LOCK_NAME).read_bytes()
        profile = reader.locked_profile(raw)
    return {(name, version) for name, (version, _) in profile.items()}


def dependency_directory():
    """Return the verified closure directory, or None when none is configured."""
    value = os.environ.get(ENVIRONMENT)
    if not value:
        return None
    path = Path(value)
    if not path.is_absolute() or not path.is_dir() or ";" in value:
        raise DependencyClosureError(ENVIRONMENT + " must name one absolute directory")
    present = set()
    for entry in path.iterdir():
        match = re.fullmatch(r"(.+)-([^-]+)\.dist-info", entry.name)
        if entry.name.endswith((".dist-info", ".egg-info")):
            if match is None or not entry.is_dir():
                raise DependencyClosureError("Unrecognised distribution metadata " + entry.name)
            present.add((re.sub(r"[-_.]+", "-", match[1]).lower(), match[2]))
    expected = _locked_distributions()
    if present != expected:
        raise DependencyClosureError(
            "Dependency closure differs from the runtime lock: missing "
            + repr(sorted(expected - present))
            + ", unexpected "
            + repr(sorted(present - expected))
        )
    return path.resolve(strict=True)


def isolated_entry(script, *args, flags=("-I", "-B")):
    """Command list running ``script`` as ``__main__`` in an isolated child.

    With a configured closure the child appends exactly that directory to its
    path before running the script, so the entry's own ``apps/backend`` source
    insertion keeps precedence and no other package location is consulted.
    """
    script = str(Path(script).resolve(strict=True))
    directory = dependency_directory()
    if directory is None:
        return [sys.executable, *flags, script, *map(str, args)]
    bootstrap = (
        "import runpy,sys;sys.path.append({0!r});sys.argv=[{1!r}]+sys.argv[1:];"
        "runpy.run_path({1!r},run_name='__main__')"
    ).format(str(directory), script)
    return [sys.executable, *flags, "-c", bootstrap, *map(str, args)]
