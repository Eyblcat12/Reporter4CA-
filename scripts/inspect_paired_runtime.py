"""Read-only inspection of this interpreter; no other process or service is read.

Use only after accepting interpreter source for local testing. Exit2 preserves
unexpected native origins as an OPEN environment gate, never a malware verdict.
"""

import json
import sys

EMBED_315_PROFILE = "cpython3152-embed-win-amd64-v1"
_EMBED_315_TREE_SHA256 = "8a1c9391075813fb5f1bfa84c0fb4575ca8e233cb51a0b6b2ae035dc001a9f2d"
_EMBED_315_FILE_COUNT = 39
_EMBED_315_MAX_FILE_BYTES = 16 * 1024 * 1024


def _require_embedded_tree(runtime):
    import hashlib
    import os
    import stat

    rows = []

    with os.scandir(runtime) as entries:
        for entry in entries:
            _require(len(rows) < _EMBED_315_FILE_COUNT, "PAIRED_RUNTIME_EMBEDDED_TREE_INVALID")
            # DirEntry.stat() omits link count and file identity on Windows.
            info = os.lstat(entry.path)
            _require(
                stat.S_ISREG(info.st_mode)
                and not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                and info.st_nlink == 1
                and 0 < info.st_size <= _EMBED_315_MAX_FILE_BYTES,
                "PAIRED_RUNTIME_EMBEDDED_TREE_INVALID",
            )
            with open(entry.path, "rb") as stream:
                opened = os.fstat(stream.fileno())
                _require(
                    (opened.st_dev, opened.st_ino, opened.st_size, opened.st_nlink)
                    == (info.st_dev, info.st_ino, info.st_size, info.st_nlink),
                    "PAIRED_RUNTIME_EMBEDDED_TREE_INVALID",
                )
                raw = stream.read(_EMBED_315_MAX_FILE_BYTES + 1)
            _require(len(raw) == info.st_size, "PAIRED_RUNTIME_EMBEDDED_TREE_INVALID")
            rows.append((entry.name, len(raw), hashlib.sha256(raw).hexdigest()))
    manifest = json.dumps(sorted(rows), ensure_ascii=True, separators=(",", ":")).encode("ascii")
    _require(
        len(rows) == _EMBED_315_FILE_COUNT
        and hashlib.sha256(manifest).hexdigest() == _EMBED_315_TREE_SHA256,
        "PAIRED_RUNTIME_EMBEDDED_TREE_INVALID",
    )
    return {row[0] for row in rows}


def _is_frozen_stdlib_module(module):
    import _imp
    from importlib.machinery import FrozenImporter

    spec = getattr(module, "__spec__", None)
    return (
        spec is not None
        and sys.modules.get(spec.name) is module
        and spec.origin == "frozen"
        and spec.loader is FrozenImporter
        and _imp.is_frozen(spec.name)
    )


def _stdlib_origin_inside_embedded_tree(origin, *, runtime, runtime_files, zip_members):
    from pathlib import Path

    path = Path(origin)
    if not path.is_absolute() or not path.is_relative_to(runtime):
        return False
    parts = path.relative_to(runtime).parts
    if len(parts) == 1:
        return parts[0] in runtime_files and path.resolve(strict=True) == runtime / parts[0]
    return len(parts) > 1 and parts[0] == "python315.zip" and "/".join(parts[1:]) in zip_members


class RuntimeInspectionError(RuntimeError):
    pass


def _require(condition, code="PAIRED_RUNTIME_INSPECTION_FAILED"):
    if not condition:
        raise RuntimeInspectionError(code)


# SYSTEM_INFO.wProcessorArchitecture and IMAGE_FILE_MACHINE_* names.
_PROCESSOR_ARCHITECTURES = {0: "x86", 5: "ARM", 6: "IA64", 9: "AMD64", 12: "ARM64"}
_IMAGE_FILE_MACHINES = {0x014C: "x86", 0x01C4: "ARM", 0x0200: "IA64", 0x8664: "AMD64", 0xAA64: "ARM64"}
SUPPORTED_ARCHITECTURE = "AMD64"


def _architecture_name(processor_architecture, process_machine=None, native_machine=None):
    """Return the supported native name, or None.

    GetNativeSystemInfo reports AMD64 for an emulated x64 process on ARM64, so
    when IsWow64Process2 is available its native machine must agree and the
    process must not run under WOW64. Without IsWow64Process2 (before Windows
    10 1709) x64 emulation does not exist and GetNativeSystemInfo is final.
    """
    name = _PROCESSOR_ARCHITECTURES.get(processor_architecture)
    if native_machine is not None and (
        process_machine != 0 or _IMAGE_FILE_MACHINES.get(native_machine) != name
    ):
        return None
    return name if name == SUPPORTED_ARCHITECTURE else None


def _native_architecture(kernel=None):
    """Native Windows architecture through kernel32 only.

    platform.machine() runs a WMI query through COM on CPython 3.12+. On a host
    with AMSI or an audio overlay that loads MpOav.dll or AudioDevProps2.dll
    from outside System32 into this process, and the module audit below would
    then report the inspector's own side effect.
    """
    import ctypes as C
    from ctypes import wintypes as W

    class SystemInfo(C.Structure):
        _fields_ = [
            ("wProcessorArchitecture", W.WORD),
            ("wReserved", W.WORD),
            ("dwPageSize", W.DWORD),
            ("lpMinimumApplicationAddress", C.c_void_p),
            ("lpMaximumApplicationAddress", C.c_void_p),
            ("dwActiveProcessorMask", C.c_size_t),
            ("dwNumberOfProcessors", W.DWORD),
            ("dwProcessorType", W.DWORD),
            ("dwAllocationGranularity", W.DWORD),
            ("wProcessorLevel", W.WORD),
            ("wProcessorRevision", W.WORD),
        ]

    if kernel is None:
        kernel = C.WinDLL("kernel32", use_last_error=True)
    kernel.GetNativeSystemInfo.restype = None
    kernel.GetNativeSystemInfo.argtypes = [C.POINTER(SystemInfo)]
    info = SystemInfo()
    kernel.GetNativeSystemInfo(C.pointer(info))
    process_machine = native_machine = None
    try:
        wow64 = kernel.IsWow64Process2
    except AttributeError:
        wow64 = None
    if wow64 is not None:
        kernel.GetCurrentProcess.restype = W.HANDLE
        kernel.GetCurrentProcess.argtypes = []
        wow64.restype = W.BOOL
        wow64.argtypes = [W.HANDLE, C.POINTER(W.USHORT), C.POINTER(W.USHORT)]
        process, native = W.USHORT(), W.USHORT()
        _require(
            wow64(kernel.GetCurrentProcess(), C.pointer(process), C.pointer(native)),
            "PAIRED_RUNTIME_ARCHITECTURE_UNSUPPORTED",
        )
        process_machine, native_machine = process.value, native.value
    name = _architecture_name(info.wProcessorArchitecture, process_machine, native_machine)
    _require(name is not None, "PAIRED_RUNTIME_ARCHITECTURE_UNSUPPORTED")
    return name


def inspect_current_runtime(profile=None):
    import os

    _require(profile in (None, EMBED_315_PROFILE), "PAIRED_RUNTIME_INSPECTION_PROFILE_INVALID")
    embedded = profile == EMBED_315_PROFILE
    expected_version = (3, 15, 2) if embedded else (3, 12, 16)

    _require(
        os.name == "nt"
        and sys.version_info[:3] == expected_version
        and sys.flags.isolated
        and sys.flags.no_site
        and sys.flags.dont_write_bytecode
        and sys.prefix == sys.base_prefix,
        "PAIRED_RUNTIME_INSPECTION_PROFILE_INVALID",
    )
    import ctypes as C
    import sqlite3
    import ssl
    import unicodedata
    from ctypes import wintypes as W
    from pathlib import Path

    runtime = Path(sys.executable).resolve(strict=True).parent
    kernel = C.WinDLL("kernel32", use_last_error=True)
    _require(C.sizeof(C.c_void_p) == 8, "PAIRED_RUNTIME_ARCHITECTURE_UNSUPPORTED")
    # Checked once; the observation reports this same value.
    architecture = _native_architecture(kernel)
    _require(Path(sys.base_prefix).resolve(strict=True) == runtime)
    if embedded:
        from zipfile import ZipFile

        _require(
            sys.implementation.name == "cpython"
            and sys.implementation.cache_tag == "cpython-315"
            and sys._is_gil_enabled()
            and unicodedata.unidata_version == "17.0.0"
            and Path(sys.executable) == runtime / "python.exe"
            and sys.path == [str(runtime / "python315.zip"), str(runtime)],
            "PAIRED_RUNTIME_INSPECTION_PROFILE_INVALID",
        )
        runtime_files = _require_embedded_tree(runtime)
        with ZipFile(runtime / "python315.zip") as stdlib_zip:
            zip_members = {entry.filename for entry in stdlib_zip.infolist() if not entry.is_dir()}
    else:
        _require(not list((runtime / "Lib/site-packages").iterdir()))
    stdlib = []
    frozen_stdlib = []
    for name, module in tuple(sys.modules.items()):
        if name == "__main__":
            continue
        if embedded and _is_frozen_stdlib_module(module):
            # FrozenImporter can set __file__ to an unshipped Lib source name.
            frozen_stdlib.append(name)
            continue
        origin = getattr(module, "__file__", None)
        if origin and not origin.startswith("<"):
            if embedded:
                confined = _stdlib_origin_inside_embedded_tree(
                    origin, runtime=runtime, runtime_files=runtime_files, zip_members=zip_members
                )
            else:
                confined = Path(origin).resolve(strict=True).is_relative_to(runtime)
            _require(confined, "PAIRED_RUNTIME_STDLIB_ORIGIN_UNEXPECTED")
            stdlib.append(name)
    kernel.GetCurrentProcess.restype = W.HANDLE
    kernel.GetCurrentProcess.argtypes = []
    kernel.K32EnumProcessModules.restype = W.BOOL
    kernel.K32EnumProcessModules.argtypes = [
        W.HANDLE,
        C.POINTER(W.HMODULE),
        W.DWORD,
        C.POINTER(W.DWORD),
    ]
    kernel.K32GetModuleFileNameExW.restype = W.DWORD
    kernel.K32GetModuleFileNameExW.argtypes = [W.HANDLE, W.HMODULE, W.LPWSTR, W.DWORD]
    kernel.GetWindowsDirectoryW.restype = W.UINT
    kernel.GetWindowsDirectoryW.argtypes = [W.LPWSTR, W.UINT]
    windows = C.create_unicode_buffer(32768)
    length = kernel.GetWindowsDirectoryW(windows, len(windows))
    _require(0 < length < len(windows))
    windows_root = Path(windows.value).resolve(strict=True)
    system_roots = (windows_root / "System32", windows_root / "WinSxS")
    process, needed, modules = kernel.GetCurrentProcess(), W.DWORD(), (W.HMODULE * 1024)()
    _require(kernel.K32EnumProcessModules(process, modules, C.sizeof(modules), C.byref(needed)))
    _require(needed.value % C.sizeof(W.HMODULE) == 0 and needed.value <= C.sizeof(modules))
    loaded, unexpected = [], []
    runtime_dll = runtime / ("python315.dll" if embedded else "python312.dll")
    exact_runtime_dll_loaded = False
    for handle in modules[: needed.value // C.sizeof(W.HMODULE)]:
        text = C.create_unicode_buffer(32768)
        length = kernel.K32GetModuleFileNameExW(process, handle, text, len(text))
        _require(0 < length < len(text))
        path = Path(text.value).resolve(strict=True)
        own = path.is_relative_to(runtime)
        exact_runtime_dll_loaded |= path == runtime_dll
        expected = own or any(path.is_relative_to(base) for base in system_roots)
        if not expected:
            unexpected.append(str(path))
        loaded.append(
            dict(
                name=path.name,
                origin="runtime"
                if own
                else ("WindowsSystem" if expected else "outside_required_origin_set"),
            )
        )
    if embedded:
        _require(exact_runtime_dll_loaded)
        _require_embedded_tree(runtime)
    else:
        _require(
            any(
                row["name"].lower() == "python312.dll" and row["origin"] == "runtime"
                for row in loaded
            )
        )
    result = dict(
        contract_version="report-paired-runtime-inspection-v1",
        python_version="%d.%d.%d" % sys.version_info[:3],
        architecture=architecture,
        pointer_bits=C.sizeof(C.c_void_p) * 8,
        unicode_version=unicodedata.unidata_version,
        isolated_no_site_no_bytecode=True,
        base_prefix_matches_runtime=True,
        site_packages_empty=True,
        stdlib_module_origins_confined=True,
        stdlib_file_module_count=len(stdlib),
        native_module_origins_confined=not unexpected,
        unexpected_module_paths=unexpected,
        native_modules=loaded,
        openssl_version=ssl.OPENSSL_VERSION,
        sqlite_version=sqlite3.sqlite_version,
        runtime_executed_for_local_probe=True,
        clean_external_machine_base_qualified=False,
        runtime_qualified=False,
        service_installed=False,
        operator_ready=False,
    )
    if embedded:
        result.update(
            contract_version="report-paired-runtime-inspection-v2",
            profile_id=EMBED_315_PROFILE,
            runtime_tree_sha256=_EMBED_315_TREE_SHA256,
            stdlib_archive="python315.zip",
            interpreter_cache_tag=sys.implementation.cache_tag,
            standard_gil=True,
            frozen_stdlib_module_count=len(frozen_stdlib),
        )
    return result


def main(argv=None):
    try:
        args = sys.argv[1:] if argv is None else argv
        _require(
            type(args) is list and args in ([], ["--profile", EMBED_315_PROFILE]),
            "PAIRED_RUNTIME_INSPECTION_ARGUMENTS_INVALID",
        )
        result = inspect_current_runtime(profile=args[1] if args else None)
        print(json.dumps(result, ensure_ascii=True, sort_keys=True, separators=(",", ":")))
        return 0 if result["native_module_origins_confined"] else 2
    except RuntimeInspectionError as error:
        print(json.dumps({"error": str(error)}, separators=(",", ":")))
        return 1
    except Exception:
        print('{"error":"PAIRED_RUNTIME_INSPECTION_FAILED"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
