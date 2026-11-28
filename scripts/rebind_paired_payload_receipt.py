"""Rebind a pinned offline payload receipt after a byte-for-byte VM transfer.

This stdlib-only bootstrap never imports payload code, installs a service, or
claims runtime qualification. Run base Windows Python 3.11+ with -I -B -S.
Origin paths are metadata; only the fixed current script tree is inspected.
"""

import ctypes
import hashlib
import json
import os
import re
import stat
import sys
import unicodedata
from ctypes import wintypes
from email.parser import BytesParser
from email.policy import compat32
from pathlib import Path

SCRIPT = Path(__file__).absolute()
ROOT = SCRIPT.resolve().parents[1]
MAX_BYTES = 4 * 1024 * 1024
LOCK_NAME = "apps/backend/requirements-enterprise.lock.txt"
CP315_LOCK_NAME = "apps/backend/requirements-enterprise-cp315.lock.txt"
CP315_LOCK_SHA256 = "d4ab11b98fd007054dad69e3d1123843dfb0719756e76e387a4db80b532b9577"
CP315_LOCK_LINE = re.compile(r"([a-z0-9][a-z0-9-]*)==([^\s]+) --hash=sha256:([0-9a-f]{64})")
SELF_NAME = "scripts/rebind_paired_payload_receipt.py"
RECEIPT_FIELDS = {
    "contract_version",
    "source_head",
    "payload_root",
    "dependencies",
    "files",
    "payload_digest",
    "service_installed",
    "runtime_qualified",
}
BODY_FIELDS = ("contract_version", "source_head", "payload_root", "dependencies", "files")


class TransferError(RuntimeError):
    pass


def deny():
    raise TransferError("PAIRED_PAYLOAD_TRANSFER_REFUSED") from None


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(info):
    return (
        info.st_dev,
        info.st_ino,
        info.st_mode,
        info.st_size,
        info.st_mtime_ns,
        info.st_nlink,
        getattr(info, "st_file_attributes", 0),
    )


def directory_identity(info):
    # Directory allocation sizes can vary between ordinary Windows queries.
    # File identity still includes size; directory mtime/links/objects stay pinned.
    return (
        info.st_dev,
        info.st_ino,
        info.st_mode,
        info.st_mtime_ns,
        info.st_nlink,
        getattr(info, "st_file_attributes", 0),
    )


def no_streams(target):
    """Refuse NTFS named streams, including streams invisible to scandir."""
    if os.name != "nt":
        deny()

    class StreamData(ctypes.Structure):
        _fields_ = [("size", ctypes.c_longlong), ("name", wintypes.WCHAR * 296)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    first = kernel.FindFirstStreamW
    first.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(StreamData), wintypes.DWORD]
    first.restype = wintypes.HANDLE
    next_stream = kernel.FindNextStreamW
    next_stream.argtypes = [wintypes.HANDLE, ctypes.POINTER(StreamData)]
    next_stream.restype = wintypes.BOOL
    close = kernel.FindClose
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL
    data = StreamData()
    handle = first(str(target), 0, ctypes.byref(data), 0)
    if handle == ctypes.c_void_p(-1).value:
        if ctypes.get_last_error() != 38:  # ERROR_HANDLE_EOF: no streams.
            deny()
        return
    try:
        while True:
            if data.name != "::$DATA":
                deny()
            if not next_stream(handle, ctypes.byref(data)):
                if ctypes.get_last_error() != 38:
                    deny()
                break
    finally:
        if not close(handle):
            deny()


LOCKED_DISTRIBUTIONS = (
    ("annotated-doc", "0.0.5"),
    ("annotated-types", "0.8.0"),
    ("anyio", "4.14.2"),
    ("cffi", "2.1.1"),
    ("click", "8.4.2"),
    ("colorama", "0.4.6"),
    ("cryptography", "50.0.2"),
    ("docxtpl", "0.20.2"),
    ("et-xmlfile", "2.0.0"),
    ("fastapi", "0.139.2"),
    ("h11", "0.16.0"),
    ("httptools", "0.8.0"),
    ("idna", "3.18"),
    ("jinja2", "3.1.6"),
    ("lxml", "6.1.1"),
    ("markupsafe", "3.0.3"),
    ("numpy", "2.5.1"),
    ("openpyxl", "3.1.5"),
    ("pandas", "3.0.3"),
    ("psycopg", "3.3.6"),
    ("psycopg-binary", "3.3.6"),
    ("pycparser", "3.1"),
    ("pydantic", "2.13.4"),
    ("pydantic-core", "2.46.4"),
    ("pyjwt", "2.15.1"),
    ("python-dateutil", "2.9.0.post0"),
    ("python-docx", "1.2.0"),
    ("python-dotenv", "1.2.2"),
    ("python-multipart", "0.0.32"),
    ("pyyaml", "6.0.3"),
    ("six", "1.17.0"),
    ("starlette", "1.3.1"),
    ("typing-extensions", "4.16.0"),
    ("typing-inspection", "0.4.2"),
    ("tzdata", "2026.3"),
    ("uvicorn", "0.51.0"),
    ("watchfiles", "1.2.0"),
    ("websockets", "17.0.1"),
)


def sha(value):
    if type(value) is not str or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        deny()
    return value


def path(value, *, exists=True, inspect=True):
    if type(value) is not str or not 1 <= len(value) <= 4096:
        deny()
    result = Path(value)
    if not result.is_absolute() or str(result) != os.path.abspath(value):
        deny()
    # The fixed Windows profile allows local drive roots only, never UNC,
    # extended/device aliases, ADS, trailing-dot/space or reserved components.
    if not re.fullmatch(r"[A-Za-z]:\\", result.anchor):
        deny()
    for part in result.parts[1:]:
        if (
            part in (".", "..")
            or part.endswith((".", " "))
            or any(
                unicodedata.category(char) in {"Cc", "Cs"} or char in '<>:"\\|?*' for char in part
            )
            or re.fullmatch(
                r"(?i)(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\..*)?",
                part,
            )
        ):
            deny()
    if unicodedata.normalize("NFC", value) != value:
        deny()
    if not inspect:
        return result
    if os.path.normcase(str(result.resolve(strict=False))) != os.path.normcase(str(result)):
        deny()
    for component in (*reversed(result.parents), result):
        try:
            info = component.lstat()
        except FileNotFoundError:
            if exists:
                deny()
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            deny()
        if component != result and not stat.S_ISDIR(info.st_mode):
            deny()
    return result


def relative(value):
    if (
        type(value) is not str
        or not 1 <= len(value) <= 240
        or "\\" in value
        or unicodedata.normalize("NFC", value) != value
    ):
        deny()
    parts = value.split("/")
    if len(parts) > 32:
        deny()
    for part in parts:
        if (
            not 1 <= len(part) <= 120
            or part in (".", "..")
            or part.endswith((".", " "))
            or any(
                unicodedata.category(char) in {"Cc", "Cs"} or char in '<>:"\\|?*' for char in part
            )
            or re.fullmatch(
                r"(?i)(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\..*)?",
                part,
            )
        ):
            deny()
    leaf = parts[-1].casefold()
    if (
        leaf.endswith((".pth", "._pth", ".pyc", ".pyo", ".so"))
        or leaf == "pyvenv.cfg"
        or re.fullmatch(r"(?:sitecustomize|usercustomize)(?:\..*)?", leaf)
    ):
        deny()
    return value


def read(source, maximum):
    source = path(str(source))
    no_streams(source)
    before = source.lstat()
    if (
        not stat.S_ISREG(before.st_mode)
        or before.st_nlink != 1
        or not 0 <= before.st_size <= maximum
    ):
        deny()

    with source.open("rb") as stream:
        if identity(os.fstat(stream.fileno())) != identity(before):
            deny()
        raw = stream.read(maximum + 1)
        if len(raw) != before.st_size or identity(os.fstat(stream.fileno())) != identity(before):
            deny()
    if identity(path(str(source)).lstat()) != identity(before):
        deny()
    no_streams(source)
    return raw


def decode(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                deny()
            result[key] = value
        return result

    if not raw or raw.startswith(b"\xef\xbb\xbf") or b"\x00" in raw:
        deny()
    result = json.loads(
        raw.decode("utf-8", "strict"), object_pairs_hook=pairs, parse_constant=lambda value: deny()
    )
    if type(result) is not dict:
        deny()
    return result


def canonical(body):
    return json.dumps(
        body, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode("utf-8")


def inventory(root, files):
    if type(files) is not list or not 1 <= len(files) <= 30000:
        deny()
    expected, spelling, total = {}, set(), 0
    for row in files:
        if type(row) is not dict or set(row) != {"relative_path", "size_bytes", "sha256"}:
            deny()
        name = relative(row["relative_path"])
        if (
            name.casefold() in spelling
            or type(row["size_bytes"]) is not int
            or not 0 <= row["size_bytes"] <= 64 * 1024 * 1024
        ):
            deny()
        spelling.add(name.casefold())
        sha(row["sha256"])
        total += row["size_bytes"]
        if total > 3 * 1024**3:
            deny()
        expected[name] = row
    expected_directories = {
        "/".join(name.split("/")[:index])
        for name in expected
        for index in range(1, len(name.split("/")))
    }
    all_names = set(expected) | expected_directories
    if len({name.casefold() for name in all_names}) != len(all_names):
        deny()
    actual, actual_directories = set(), set()
    pending = [root]
    objects = 0
    while pending:
        directory = pending.pop()
        path(str(directory))
        no_streams(directory)
        before = directory.lstat()
        with os.scandir(directory) as entries:
            for entry in entries:
                objects += 1
                if (
                    objects > 60000
                    or entry.is_symlink()
                    or getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0) & 0x400
                ):
                    deny()
                target = Path(entry.path)
                name = target.relative_to(root).as_posix()
                relative(name)
                if entry.is_dir(follow_symlinks=False):
                    actual_directories.add(name)
                    pending.append(target)
                elif entry.is_file(follow_symlinks=False):
                    actual.add(name)
                else:
                    deny()
        if directory_identity(path(str(directory)).lstat()) != directory_identity(before):
            deny()
    if actual != set(expected) or actual_directories != expected_directories:
        deny()
    for name, row in expected.items():
        raw = read(root / name, 64 * 1024 * 1024)
        if len(raw) != row["size_bytes"] or digest(raw) != row["sha256"]:
            deny()
    return expected


def locked_profile(raw):
    if not raw or len(raw) > 2 * 1024 * 1024 or raw.startswith(b"\xef\xbb\xbf") or b"\x00" in raw:
        deny()
    result, current = {}, None
    for line in raw.decode("utf-8", "strict").splitlines():
        value = line.strip()
        if not value or value.startswith("#"):
            continue
        match = re.fullmatch(r"([a-z0-9][a-z0-9._-]*)==([^\s\\]+)(?: \\)?", value)
        if match:
            if current is not None and not result[current][1]:
                deny()
            name = re.sub(r"[-_.]+", "-", match[1]).lower()
            if name in result:
                deny()
            current = name
            result[name] = (match[2], set())
        else:
            match = re.fullmatch(r"--hash=sha256:([0-9a-f]{64})(?: \\)?", value)
            if match is None or current is None or match[1] in result[current][1]:
                deny()
            result[current][1].add(match[1])
    if (
        current is None
        or not result[current][1]
        or tuple((name, row[0]) for name, row in result.items()) != LOCKED_DISTRIBUTIONS
    ):
        deny()
    return result


def cp315_locked_profile(raw):
    if digest(raw) != CP315_LOCK_SHA256:
        deny()
    result = {}
    for line in raw.decode("ascii", "strict").splitlines():
        match = CP315_LOCK_LINE.fullmatch(line)
        if match is None or match[1] in result:
            deny()
        result[match[1]] = match[2], {match[3]}
    if len(result) != 33:
        deny()
    return result


def dependencies(root, rows, files, *, cp315=False):
    """Check pinned original lock bytes and inert dist-info METADATA only."""
    lock_name = CP315_LOCK_NAME if cp315 else LOCK_NAME
    if type(rows) is not list or lock_name not in files:
        deny()
    raw = read(root / lock_name, 2 * 1024 * 1024)
    if digest(raw) != files[lock_name]["sha256"]:
        deny()
    profile = cp315_locked_profile(raw) if cp315 else locked_profile(raw)
    if len(rows) != len(profile):
        deny()
    seen, directories = set(), set()
    for row in rows:
        if type(row) is not dict or set(row) != {"distribution", "version", "wheel_sha256"}:
            deny()
        name = row["distribution"]
        if type(name) is not str or name not in profile or name in seen:
            deny()
        version, hashes = profile[name]
        if row["version"] != version or sha(row["wheel_sha256"]) not in hashes:
            deny()
        seen.add(name)
        directory = "apps/backend/" + name.replace("-", "_") + "-" + version + ".dist-info"
        directories.add(directory)
        metadata_name = directory + "/METADATA"
        if metadata_name not in files:
            deny()
        raw = read(root / metadata_name, 1024 * 1024)
        if digest(raw) != files[metadata_name]["sha256"]:
            deny()
        metadata = BytesParser(policy=compat32).parsebytes(raw)
        if (
            metadata.defects
            or len(metadata.get_all("Name", [])) != 1
            or metadata.get_all("Version", []) != [version]
            or type(metadata["Name"]) is not str
            or re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", metadata["Name"]) is None
            or re.sub(r"[-_.]+", "-", metadata["Name"]).lower() != name
        ):
            deny()
    actual = {
        "/".join(parts[: index + 1])
        for name in files
        for parts in [name.split("/")]
        for index, part in enumerate(parts)
        if part.casefold().endswith((".dist-info", ".egg-info"))
    }
    if actual != directories:
        deny()


def receipt_document(raw, external_pin, *, contract_version="report-paired-service-payload-v1"):
    if digest(raw) != sha(external_pin):
        deny()
    receipt = decode(raw)
    if (
        set(receipt) != RECEIPT_FIELDS
        or receipt["contract_version"] != contract_version
        or receipt["service_installed"] is not False
        or receipt["runtime_qualified"] is not False
        or type(receipt["source_head"]) is not str
        or re.fullmatch(r"[0-9a-f]{40}", receipt["source_head"]) is None
    ):
        deny()
    # The original machine/root need not exist on the destination VM.
    path(receipt["payload_root"], inspect=False)
    if digest(canonical({key: receipt[key] for key in BODY_FIELDS})) != sha(
        receipt["payload_digest"]
    ):
        deny()
    return receipt


def require_runtime():
    if (
        os.name != "nt"
        or sys.version_info < (3, 11)
        or sys.maxsize <= 2**32
        or not sys.flags.isolated
        or not sys.flags.no_site
        or not sys.flags.dont_write_bytecode
        or sys.prefix != sys.base_prefix
        or os.path.normcase(sys.executable)
        != os.path.normcase(getattr(sys, "_base_executable", ""))
        or any("site-packages" in item.lower() for item in sys.path)
    ):
        deny()
    base = path(str(Path(sys.base_prefix).resolve()))
    if any(not Path(item).resolve().is_relative_to(base) for item in sys.path if item):
        deny()


def rebind(body):
    require_runtime()
    if (
        type(body) is not dict
        or set(body)
        != {"contract_version", "origin_receipt", "origin_receipt_sha256", "output_receipt"}
        or body["contract_version"] not in (
            "report-paired-payload-transfer-input-v1",
            "report-paired-payload-transfer-input-v2",
        )
    ):
        deny()
    cp315 = body["contract_version"] == "report-paired-payload-transfer-input-v2"
    payload_version = (
        "report-paired-service-payload-v2" if cp315 else "report-paired-service-payload-v1"
    )
    root = path(str(ROOT))
    if path(str(SCRIPT)) != root / SELF_NAME:
        deny()
    origin = path(body["origin_receipt"])
    output = path(body["output_receipt"], exists=False)
    if (
        origin.is_relative_to(root)
        or output.is_relative_to(root)
        or output == origin
        or output.exists()
        or not path(str(output.parent)).is_dir()
    ):
        deny()
    origin_raw = read(origin, MAX_BYTES)
    receipt = receipt_document(
        origin_raw, body["origin_receipt_sha256"], contract_version=payload_version
    )
    files = inventory(root, receipt["files"])
    if (
        SELF_NAME not in files
        or digest(read(SCRIPT, 64 * 1024 * 1024)) != files[SELF_NAME]["sha256"]
    ):
        deny()
    dependencies(root, receipt["dependencies"], files, cp315=cp315)
    rebound = dict(receipt, payload_root=str(root))
    rebound["payload_digest"] = digest(canonical({key: rebound[key] for key in BODY_FIELDS}))
    result_raw = canonical(rebound)
    if len(result_raw) > MAX_BYTES:
        deny()
    # Recheck the whole tree and immutable origin before the sole write.
    inventory(root, receipt["files"])
    if read(origin, MAX_BYTES) != origin_raw:
        deny()
    output = path(str(output), exists=False)
    with output.open("xb") as stream:
        stream.write(result_raw)
        stream.flush()
        os.fsync(stream.fileno())
    if read(output, MAX_BYTES) != result_raw or read(origin, MAX_BYTES) != origin_raw:
        deny()
    return {
        "contract_version": (
            "report-paired-payload-transfer-observation-v2"
            if cp315
            else "report-paired-payload-transfer-observation-v1"
        ),
        "origin_receipt_sha256": digest(origin_raw),
        "receipt_sha256": digest(result_raw),
        "origin_payload_root": receipt["payload_root"],
        "payload_root": str(root),
        "source_head": receipt["source_head"],
        "file_count": len(files),
        "dependency_count": len(receipt["dependencies"]),
        "service_installed": False,
        "runtime_qualified": False,
    }


def main(argv=None):
    try:
        args = sys.argv[1:] if argv is None else argv
        if type(args) is not list or len(args) != 2 or args[0] != "--input":
            deny()
        result = rebind(decode(read(path(args[1]), 65536)))
        print(json.dumps(result, sort_keys=True, separators=(",", ":")))
        return 0
    except BaseException:
        print('{"error":"PAIRED_PAYLOAD_TRANSFER_REFUSED"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
