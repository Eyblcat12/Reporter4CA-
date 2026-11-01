"""Read-only inspection of this interpreter; no other process or service is read.

Use only after accepting interpreter source for local testing. Exit2 preserves
unexpected native origins as an OPEN environment gate, never a malware verdict.
"""

import json
import sys


class RuntimeInspectionError(RuntimeError):
    pass


def _require(condition, code="PAIRED_RUNTIME_INSPECTION_FAILED"):
    if not condition:
        raise RuntimeInspectionError(code)


def inspect_current_runtime():
    import os

    _require(
        os.name == "nt"
        and sys.version_info[:3] == (3, 12, 16)
        and sys.flags.isolated
        and sys.flags.no_site
        and sys.flags.dont_write_bytecode
        and sys.prefix == sys.base_prefix,
        "PAIRED_RUNTIME_INSPECTION_PROFILE_INVALID",
    )
    import ctypes as C
    import platform
    import sqlite3
    import ssl
    import unicodedata
    from ctypes import wintypes as W
    from pathlib import Path

    runtime = Path(sys.executable).resolve(strict=True).parent
    _require(C.sizeof(C.c_void_p) == 8 and platform.machine().upper() == "AMD64")
    _require(Path(sys.base_prefix).resolve(strict=True) == runtime)
    _require(not list((runtime / "Lib/site-packages").iterdir()))
    stdlib = []
    for name, module in tuple(sys.modules.items()):
        if name == "__main__":
            continue
        origin = getattr(module, "__file__", None)
        if origin and not origin.startswith("<"):
            path = Path(origin).resolve(strict=True)
            _require(path.is_relative_to(runtime), "PAIRED_RUNTIME_STDLIB_ORIGIN_UNEXPECTED")
            stdlib.append(name)
    kernel = C.WinDLL("kernel32", use_last_error=True)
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
    for handle in modules[: needed.value // C.sizeof(W.HMODULE)]:
        text = C.create_unicode_buffer(32768)
        length = kernel.K32GetModuleFileNameExW(process, handle, text, len(text))
        _require(0 < length < len(text))
        path = Path(text.value).resolve(strict=True)
        own = path.is_relative_to(runtime)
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
    _require(
        any(row["name"].lower() == "python312.dll" and row["origin"] == "runtime" for row in loaded)
    )
    return dict(
        contract_version="report-paired-runtime-inspection-v1",
        python_version=platform.python_version(),
        architecture=platform.machine(),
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


def main(argv=None):
    try:
        args = sys.argv[1:] if argv is None else argv
        _require(type(args) is list and not args, "PAIRED_RUNTIME_INSPECTION_ARGUMENTS_INVALID")
        result = inspect_current_runtime()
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
