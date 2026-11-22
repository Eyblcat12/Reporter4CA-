"""Parent directory for real-file fixtures whose validators pin every ancestor.

The bundle, payload and installer validators record (dev, inode, mtime, nlink)
of each ancestor of a validated root and refuse if one changes while they run.
That guard is product behavior and is not relaxed here. The default fixture
parent lies inside the worktree, which lies inside the user profile; desktop
tools rewrite files there by atomic replacement, so the profile directory's
mtime changes at random and such fixtures fail intermittently.

Set REPORTER_SHORT_FIXTURE_BASE to a short existing directory outside the user
profile and the system temp directory (for example C:\\rptfx), and run one
suite at a time against it. Without it the historical parent is used.
"""

import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PARENT = ROOT / ".verification/malware-analysis"
ENVIRONMENT = "REPORTER_SHORT_FIXTURE_BASE"


def _inside(path, root):
    path, root = os.path.normcase(str(path)), os.path.normcase(str(root.resolve()))
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def configured_base():
    """Return (base, None) for a usable quiet base, else (None, skip reason)."""
    configured = os.environ.get(ENVIRONMENT)
    if not configured:
        return None, (
            f"{ENVIRONMENT} is unset; set it to a short directory outside the "
            "user profile and temp (for example C:\\rptfx)"
        )
    base = Path(configured).resolve(strict=True)
    if any(_inside(base, noisy) for noisy in (Path.home(), Path(tempfile.gettempdir()))):
        return None, (
            f"{ENVIRONMENT} is inside the user profile or temp, whose directory "
            "identity changes during validation"
        )
    return base, None


def fixture_parent():
    """The quiet base when configured and usable, else the historical parent."""
    base, _ = configured_base()
    return base or DEFAULT_PARENT
