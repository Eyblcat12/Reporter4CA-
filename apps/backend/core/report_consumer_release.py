"""Build/startup consumer compatibility from an externally pinned release manifest.

Use immutable application/dependency files in a fresh configured service process.
This detects release drift; filesystem/package-metadata hashes do not attest
arbitrary already-loaded code, an OS compromise, actor permission or release approval.
No report input can select paths, compiler fallbacks or a trusted release digest.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import stat
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from importlib.metadata import distributions
from pathlib import Path
from threading import Lock

SCHEMA = "report-consumer-release-v1"
MAX_MANIFEST_BYTES = 2 * 1024 * 1024
MAX_SOURCE_BYTES = 4 * 1024 * 1024
MAX_TOTAL_SOURCE_BYTES = 32 * 1024 * 1024
MAX_FILES = 4096
_ROOT = Path(__file__).resolve().parents[1]
_PACKAGES = ("api", "core", "plugins")
_SOURCE_READERS = 4
_SOURCE_POOL = ThreadPoolExecutor(max_workers=_SOURCE_READERS, thread_name_prefix="consumer-source")


class ConsumerReleaseError(ValueError):
    def __init__(self, code="CONSUMER_RELEASE_INVALID"):
        self.code = code
        super().__init__(code)


def _deny(code="CONSUMER_RELEASE_INVALID"):
    raise ConsumerReleaseError(code)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _hash(value):
    return type(value) is str and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _canonical(body):
    return json.dumps(
        body, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            _deny()
        result[key] = value
    return result


def _path(name):
    if (
        type(name) is not str
        or len(name) > 512
        or not re.fullmatch(r"[A-Za-z0-9_./-]+", name)
        or any(p in ("", ".", "..") for p in name.split("/"))
        or not name.endswith(".py")
        or (name != "main.py" and (name.split("/")[0] not in _PACKAGES or "/" not in name))
    ):
        _deny()
    return _ROOT.joinpath(*name.split("/"))


def _reject_redirect(status):
    if stat.S_ISLNK(status.st_mode) or getattr(status, "st_file_attributes", 0) & getattr(
        stat, "FILE_ATTRIBUTE_REPARSE_POINT", 1024
    ):
        _deny("CONSUMER_RELEASE_UNSAFE_SOURCE")


def _safe(path):
    if not path.is_relative_to(_ROOT):
        _deny()
    # Service installation paths may not delegate source identity to links.
    leaf = path.lstat()
    _reject_redirect(leaf)
    component = path
    while component != _ROOT:
        component = component.parent
        _reject_redirect(component.lstat())
    return leaf


def _source_names():
    names = {"main.py"}
    pending = [_ROOT / package for package in _PACKAGES]
    entries_seen = directories_seen = 0
    while pending:
        directory = pending.pop()
        directories_seen += 1
        if directories_seen > MAX_FILES:
            _deny()
        _safe(directory)
        with os.scandir(directory) as entries:
            for entry in entries:
                entries_seen += 1
                if entries_seen > 100000:
                    _deny()
                path = Path(entry.path)
                # Every entry gets a fresh no-follow check. Ancestors are
                # checked on directory entry and again before any source read.
                status = path.lstat()
                _reject_redirect(status)
                if stat.S_ISDIR(status.st_mode):
                    pending.append(path)
                elif path.suffix == ".py":
                    if len(names) >= MAX_FILES:
                        _deny()
                    name = path.relative_to(_ROOT).as_posix()
                    _path(name)
                    names.add(name)
    return sorted(names)


def _runtime():
    packages = {}
    for index, distribution in enumerate(distributions()):
        if index >= 2048:
            _deny()
        original_name = distribution.metadata["Name"]
        version = distribution.version
        if (
            type(original_name) is not str
            or not 0 < len(original_name) <= 256
            or type(version) is not str
            or not 0 < len(version) <= 256
        ):
            _deny()
        name = re.sub(r"[-_.]+", "-", original_name).lower()
        if name in packages and packages[name] != version:
            _deny("CONSUMER_RELEASE_RUNTIME_AMBIGUOUS")
        packages[name] = version
        if len(packages) > 2048:
            _deny()
    return dict(
        python_implementation=platform.python_implementation(),
        python_version=sys.version.split()[0],
        unicode_version=unicodedata.unidata_version,
        platform_system=platform.system(),
        platform_machine=platform.machine(),
        pointer_bits=64 if sys.maxsize > 2**32 else 32,
        byte_order=sys.byteorder,
        cache_tag=sys.implementation.cache_tag,
        distributions=packages,
    )


def _sources(names):
    total = 0
    budget_lock = Lock()

    def read_batch(batch):
        nonlocal total
        result = {}
        for name in batch:
            path = _path(name)
            status = _safe(path)
            if not stat.S_ISREG(status.st_mode) or status.st_size > MAX_SOURCE_BYTES:
                _deny("CONSUMER_RELEASE_UNSAFE_SOURCE")
            with budget_lock:
                total += status.st_size
                if total > MAX_TOTAL_SOURCE_BYTES:
                    _deny()
            with path.open("rb") as stream:
                opened = os.fstat(stream.fileno())
                if (
                    not stat.S_ISREG(opened.st_mode)
                    or opened.st_size != status.st_size
                    or (opened.st_dev, opened.st_ino) != (status.st_dev, status.st_ino)
                ):
                    _deny("CONSUMER_RELEASE_UNSAFE_SOURCE")
                data = stream.read(status.st_size + 1)
                if len(data) != status.st_size:
                    _deny("CONSUMER_RELEASE_UNSAFE_SOURCE")
            result[name] = {"sha256": _sha(data), "size_bytes": len(data)}
        return result

    if len(names) < 32:
        return read_batch(names)

    # Use one process-wide pool. Each validation has its own aggregate byte
    # budget and waits for its tasks even when one batch refuses a source.
    futures = [
        _SOURCE_POOL.submit(read_batch, names[index::_SOURCE_READERS])
        for index in range(_SOURCE_READERS)
    ]
    wait(futures)
    return {name: row for future in futures for name, row in future.result().items()}


def _validate(data, digest):
    if (
        type(data) is not bytes
        or not 0 < len(data) <= MAX_MANIFEST_BYTES
        or not _hash(digest)
        or _sha(data) != digest
    ):
        _deny("CONSUMER_RELEASE_PIN_MISMATCH")
    body = json.loads(
        data.decode("utf-8"), object_pairs_hook=_pairs, parse_constant=lambda _: _deny()
    )
    if (
        type(body) is not dict
        or set(body) != {"schema", "sources", "runtime"}
        or body["schema"] != SCHEMA
        or type(body["sources"]) is not dict
        or not 1 <= len(body["sources"]) <= MAX_FILES
        or _canonical(body) != data
    ):
        _deny()
    total = 0
    for name, part in body["sources"].items():
        _path(name)
        if (
            type(part) is not dict
            or set(part) != {"sha256", "size_bytes"}
            or not _hash(part["sha256"])
            or type(part["size_bytes"]) is not int
            or not 0 <= part["size_bytes"] <= MAX_SOURCE_BYTES
        ):
            _deny()
        total += part["size_bytes"]
    if total > MAX_TOTAL_SOURCE_BYTES:
        _deny()
    if _canonical(body["runtime"]) != _canonical(_runtime()):
        _deny("CONSUMER_RELEASE_RUNTIME_MISMATCH")
    names = _source_names()
    if set(names) != set(body["sources"]) or _sources(names) != body["sources"]:
        _deny("CONSUMER_RELEASE_IMPLEMENTATION_MISMATCH")
    return body


@dataclass(frozen=True, slots=True)
class InstalledConsumerRelease:
    data: bytes = field(repr=False)
    release_sha256: str

    def require_current(self):
        """Recheck retained installation config; matching bytes confer no rights."""
        if type(self) is not InstalledConsumerRelease:
            _deny()
        return load_consumer_release(self.data, expected_release_sha256=self.release_sha256)


def load_consumer_release(data, *, expected_release_sha256):
    try:
        _validate(data, expected_release_sha256)
        return InstalledConsumerRelease(data, expected_release_sha256)
    except ConsumerReleaseError:
        raise
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError, OSError):
        raise ConsumerReleaseError() from None


def build_consumer_release():
    """Build qualification artifact; its emitted digest needs external release approval."""
    try:
        names = _source_names()
        body = dict(schema=SCHEMA, sources=_sources(names), runtime=_runtime())
        data = _canonical(body)
        # Refuse source/runtime drift during build; no automatic pin substitution.
        _validate(data, _sha(data))
        return data
    except ConsumerReleaseError:
        raise
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError, OSError):
        raise ConsumerReleaseError() from None
