"""Prepare exact three-view resources under isolated payload Python (-I -B -S).

No service/vault/network/DB/credentials. Source/dependency receipt is externally
pinned and verified before payload imports. This build observation is never
release approval, installed runtime attestation or application readiness.
"""

import hashlib
import json
import os
import re
import stat
import sys
import sysconfig
import unicodedata
from importlib.metadata import distributions
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 4 * 1024 * 1024


class PreparationError(RuntimeError):
    pass


def deny():
    raise PreparationError("PAIRED_RESOURCE_PREPARATION_REFUSED") from None


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def sha(value):
    if type(value) is not str or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        deny()
    return value


def path(value, *, exists=True):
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
            or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", part)
        ):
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
            or re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", part)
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
    before = source.stat()
    if (
        not stat.S_ISREG(before.st_mode)
        or before.st_nlink != 1
        or not 0 <= before.st_size <= maximum
    ):
        deny()

    def identity(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_nlink

    with source.open("rb") as stream:
        if identity(os.fstat(stream.fileno())) != identity(before):
            deny()
        raw = stream.read(maximum + 1)
        if len(raw) != before.st_size or identity(os.fstat(stream.fileno())) != identity(before):
            deny()
    if identity(source.stat()) != identity(before):
        deny()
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


def inventory(root, files, *, allow_resources=None):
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
    actual, actual_directories = set(), set()
    pending = [root]
    objects = 0
    while pending:
        directory = pending.pop()
        path(str(directory))
        with os.scandir(directory) as entries:
            for entry in entries:
                objects += 1
                if objects > 60000 or entry.is_symlink() or entry.is_junction():
                    deny()
                target = Path(entry.path)
                name = target.relative_to(root).as_posix()
                if allow_resources is not None and (
                    name == allow_resources or name.startswith(allow_resources + "/")
                ):
                    continue
                if entry.is_dir(follow_symlinks=False):
                    actual_directories.add(name)
                    pending.append(target)
                elif entry.is_file(follow_symlinks=False):
                    actual.add(name)
                else:
                    deny()
    if actual != set(expected) or actual_directories != expected_directories:
        deny()
    for name, row in expected.items():
        raw = read(root / name, 64 * 1024 * 1024)
        if len(raw) != row["size_bytes"] or digest(raw) != row["sha256"]:
            deny()
    return expected


def runtime(expected, backend):
    actual = {}
    for dist in distributions():
        name = re.sub(r"[-_.]+", "-", dist.metadata["Name"]).lower()
        if name in actual or not Path(dist.locate_file("")).resolve().is_relative_to(backend):
            deny()
        actual[name] = dist.version
    if actual != expected:
        deny()
    return actual


def resource_profile(contract):
    if contract == "report-paired-resources-input-v1" and sys.version_info[:2] == (3, 12):
        return "report-paired-service-payload-v1", None, "report-paired-resources-observation-v1"
    if (
        contract == "report-paired-resources-input-v2"
        and sys.implementation.name == "cpython"
        and tuple(sys.version_info) == (3, 15, 2, "final", 0)
        and sysconfig.get_platform() == "win-amd64"
        and sysconfig.get_config_var("Py_GIL_DISABLED") == 0
    ):
        return (
            "report-paired-service-payload-v2",
            "cpython3152-win-amd64-wheels-v1",
            "report-paired-resources-observation-v2",
        )
    deny()


def prepare(body):
    if (
        not sys.flags.isolated
        or not sys.flags.no_site
        or not sys.flags.dont_write_bytecode
        or sys.prefix != sys.base_prefix
        or os.path.normcase(sys.executable)
        != os.path.normcase(getattr(sys, "_base_executable", ""))
        or sys.maxsize <= 2**32
        or os.name != "nt"
        or any("site-packages" in item.lower() for item in sys.path)
    ):
        deny()
    if (
        set(body)
        != {
            "contract_version",
            "payload_receipt",
            "payload_receipt_sha256",
            "templates",
            "output_relative",
        }
    ):
        deny()
    payload_version, wheel_profile, observation_version = resource_profile(body["contract_version"])
    receipt_raw = read(path(body["payload_receipt"]), MAX_BYTES)
    if digest(receipt_raw) != sha(body["payload_receipt_sha256"]):
        deny()
    receipt = decode(receipt_raw)
    if (
        set(receipt)
        != {
            "contract_version",
            "source_head",
            "payload_root",
            "dependencies",
            "files",
            "payload_digest",
            "service_installed",
            "runtime_qualified",
        }
        or receipt["contract_version"] != payload_version
        or receipt["service_installed"] is not False
        or receipt["runtime_qualified"] is not False
        or type(receipt["source_head"]) is not str
        or re.fullmatch(r"[0-9a-f]{40}", receipt["source_head"]) is None
    ):
        deny()
    pinned = {
        name: receipt[name]
        for name in ("contract_version", "source_head", "payload_root", "dependencies", "files")
    }
    if digest(canonical(pinned)) != sha(receipt["payload_digest"]):
        deny()
    root = path(receipt["payload_root"])
    if root != ROOT:
        deny()
    output_relative = relative(body["output_relative"])
    if "/" in output_relative or output_relative.casefold() in ("apps", "scripts", "licenses"):
        deny()
    output = path(str(root / output_relative), exists=False)
    if output.exists():
        deny()
    inventory(root, receipt["files"])
    backend = root / "apps/backend"
    base = Path(sys.base_prefix).resolve()
    if any(not Path(item).resolve().is_relative_to(base) for item in sys.path if item):
        deny()
    # No payload import occurred before exact full-tree verification above.
    sys.path.insert(0, str(backend))
    from core.malware_analysis.reporting.paired_payload_builder import validate_dependency_pins

    pins = validate_dependency_pins(receipt["dependencies"], profile=wheel_profile)
    expected = {pin.distribution: pin.version for pin in pins}
    runtime(expected, backend)
    from core.malware_analysis.reporting.service_render_profile import select_service_render_profile

    select_service_render_profile()
    from core.malware_analysis.reporting.integrated_render_request_v2 import (
        OWNED_LAYOUT_NO_EMPTY_IOC_TABLE_V2,
    )
    from core.malware_analysis.reporting.integrated_source_catalog_v2 import SOURCE_CATALOG
    from core.report_consumer_release import build_consumer_release, load_consumer_release
    from core.report_installed_template_facts import (
        load_installed_template_facts_bundle,
        package_template_facts,
    )
    from core.report_template_facts import SETTINGS_PROFILE
    from core.report_template_facts_compiler import compile_template_facts

    templates = body["templates"]
    if type(templates) is not dict or set(templates) != set(SOURCE_CATALOG):
        deny()
    facts, data = {}, {}
    for view in ("full", "server_only", "client_only"):
        row = templates[view]
        if (
            type(row) is not dict
            or set(row) != {"path", "sha256"}
            or sha(row["sha256"]) != SOURCE_CATALOG[view]
        ):
            deny()
        raw = read(path(row["path"]), 25 * 1024 * 1024)
        if digest(raw) != SOURCE_CATALOG[view]:
            deny()
        data[view + ".docx"] = raw
        facts[view] = compile_template_facts(
            raw, view=view, settings_profile=SETTINGS_PROFILE
        ).facts
    facts_raw = package_template_facts(facts)
    load_installed_template_facts_bundle(facts_raw, expected_release_sha256=digest(facts_raw))
    consumer_raw = build_consumer_release()
    load_consumer_release(
        consumer_raw, expected_release_sha256=digest(consumer_raw)
    ).require_current()
    data["installed-facts.json"], data["consumer-release.json"] = facts_raw, consumer_raw
    manifest = {
        "contract_version": "report-owner-worker-resources-v1",
        "templates": {
            view: {"file": view + ".docx", "sha256": SOURCE_CATALOG[view]}
            for view in SOURCE_CATALOG
        },
        "installed_facts": {"file": "installed-facts.json", "sha256": digest(facts_raw)},
        "consumer_release": {"file": "consumer-release.json", "sha256": digest(consumer_raw)},
    }
    if payload_version == "report-paired-service-payload-v2":
        manifest["contract_version"] = "report-owner-worker-resources-v2"
        manifest["owned_layout_profile"] = OWNED_LAYOUT_NO_EMPTY_IOC_TABLE_V2
    data["worker-resources.json"] = canonical(manifest)
    runtime(expected, backend)
    for module in tuple(sys.modules.values()):
        name = getattr(module, "__file__", None)
        if name and not name.startswith("<"):
            origin = Path(name).resolve()
            if (not origin.is_relative_to(root) and not origin.is_relative_to(base)) or (
                origin.is_relative_to(base) and "site-packages" in str(origin).lower()
            ):
                deny()
    inventory(root, receipt["files"])
    if any(len(str(output / name)) > 240 for name in data):
        deny()
    output.mkdir()
    for name, raw in data.items():
        with (output / name).open("xb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        if read(output / name, 25 * 1024 * 1024) != raw:
            deny()
    inventory(root, receipt["files"], allow_resources=output_relative)
    return {
        "contract_version": observation_version,
        "source_head": receipt["source_head"],
        "payload_digest": receipt["payload_digest"],
        "resources_root": str(output),
        "files": [
            {"relative_path": name, "size_bytes": len(raw), "sha256": digest(raw)}
            for name, raw in sorted(data.items())
        ],
        "python_version": sys.version.split()[0],
        "distributions": expected,
        "service_installed": False,
        "runtime_qualified": False,
    }


def main(argv=None):
    try:
        args = sys.argv[1:] if argv is None else argv
        if type(args) is not list or len(args) != 2 or args[0] != "--input":
            deny()
        result = prepare(decode(read(path(args[1]), 65536)))
        print(json.dumps(result, sort_keys=True, separators=(",", ":")))
        return 0
    except BaseException:
        print('{"error":"PAIRED_RESOURCE_PREPARATION_REFUSED"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
