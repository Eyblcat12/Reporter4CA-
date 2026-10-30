"""Read-only Windows lab/runtime inventory, not service or MCP qualification.

Uses stdlib/OS query APIs only. No process command lines, sample/database bytes,
credentials, network probes, installation, process execution or settings writes.
"""

import ctypes as C
import json
import os
import re
import socket
import struct
import sys
from ctypes import wintypes as W
from pathlib import Path


class InventoryError(RuntimeError):
    pass


def deny():
    raise InventoryError("VM_INVENTORY_UNAVAILABLE") from None


class Row4(C.Structure):
    _fields_ = [
        (name, W.DWORD) for name in ("state", "local", "port", "remote", "remote_port", "pid")
    ]


class Row6(C.Structure):
    _fields_ = [
        ("local", C.c_ubyte * 16),
        ("scope", W.DWORD),
        ("port", W.DWORD),
        ("remote", C.c_ubyte * 16),
        ("remote_scope", W.DWORD),
        ("remote_port", W.DWORD),
        ("state", W.DWORD),
        ("pid", W.DWORD),
    ]


class Times(C.Structure):
    _fields_ = [("low", W.DWORD), ("high", W.DWORD)]


class Windows:
    def __init__(self):
        if os.name != "nt":
            deny()
        self.k = C.WinDLL("kernel32", use_last_error=True)
        self.i = C.WinDLL("iphlpapi", use_last_error=True)
        bindings = (
            (self.k, "K32EnumProcesses", W.BOOL, [C.c_void_p, W.DWORD, C.POINTER(W.DWORD)]),
            (self.k, "OpenProcess", W.HANDLE, [W.DWORD, W.BOOL, W.DWORD]),
            (
                self.k,
                "QueryFullProcessImageNameW",
                W.BOOL,
                [W.HANDLE, W.DWORD, W.LPWSTR, C.POINTER(W.DWORD)],
            ),
            (self.k, "GetProcessTimes", W.BOOL, [W.HANDLE, *([C.POINTER(Times)] * 4)]),
            (self.k, "CloseHandle", W.BOOL, [W.HANDLE]),
            (
                self.i,
                "GetExtendedTcpTable",
                W.DWORD,
                [C.c_void_p, C.POINTER(W.DWORD), W.BOOL, W.ULONG, C.c_int, W.ULONG],
            ),
        )
        for library, name, result, args in bindings:
            function = getattr(library, name)
            function.restype, function.argtypes = result, args

    def process(self, pid):
        handle = self.k.OpenProcess(0x1000, False, pid)
        if not handle:
            return None
        try:
            name, size = C.create_unicode_buffer(32768), W.DWORD(32768)
            creation, exit_time, kernel, user = Times(), Times(), Times(), Times()
            if not self.k.QueryFullProcessImageNameW(handle, 0, name, C.byref(size)):
                return None
            if not self.k.GetProcessTimes(
                handle, C.byref(creation), C.byref(exit_time), C.byref(kernel), C.byref(user)
            ):
                return None
            leaf = Path(name.value).name
            if re.fullmatch(r"(?i)ida(?:t)?(?:64)?\.exe", leaf) is None:
                return None
            return {
                "pid": int(pid),
                "image_name": leaf,
                "creation_filetime": (int(creation.high) << 32) | creation.low,
            }
        finally:
            if not self.k.CloseHandle(handle):
                deny()

    def ida_processes(self):
        buffer = (W.DWORD * 32768)()
        size = W.DWORD()
        if (
            not self.k.K32EnumProcesses(buffer, C.sizeof(buffer), C.byref(size))
            or size.value >= C.sizeof(buffer)
            or size.value % C.sizeof(W.DWORD)
        ):
            deny()
        records = []
        for pid in buffer[: size.value // C.sizeof(W.DWORD)]:
            if pid:
                record = self.process(pid)
                if record is not None:
                    records.append(record)
        return records

    def listeners(self, family):
        size = W.DWORD()
        status = self.i.GetExtendedTcpTable(None, C.byref(size), False, family, 3, 0)
        if status != 122 or not 4 <= size.value <= 1024 * 1024:
            deny()
        for _ in range(3):
            buffer = C.create_string_buffer(size.value)
            status = self.i.GetExtendedTcpTable(buffer, C.byref(size), False, family, 3, 0)
            if status == 122 and 4 <= size.value <= 1024 * 1024:
                continue
            if status or size.value > len(buffer):
                deny()
            return parse_table(buffer.raw[: size.value], family)
        deny()


def parse_table(raw, family):
    row_type = {socket.AF_INET: Row4, socket.AF_INET6: Row6}.get(family)
    if row_type is None or type(raw) is not bytes or not 4 <= len(raw) <= 1024 * 1024:
        deny()
    count = struct.unpack_from("<I", raw)[0]
    if count > 32768 or 4 + count * C.sizeof(row_type) > len(raw):
        deny()
    records = []
    for index in range(count):
        row = row_type.from_buffer_copy(raw, 4 + index * C.sizeof(row_type))
        if not row.pid:
            deny()
        port = socket.ntohs(row.port & 0xFFFF)
        if not 1 <= port <= 65535:
            deny()
        address = (
            socket.inet_ntoa(struct.pack("<I", row.local))
            if family == socket.AF_INET
            else socket.inet_ntop(socket.AF_INET6, bytes(row.local))
        )
        record = {
            "pid": int(row.pid),
            "reported_state": int(row.state),
            "address": address,
            "port": port,
            "family": "ipv4" if family == socket.AF_INET else "ipv6",
        }
        if family == socket.AF_INET6:
            record["scope_id"] = socket.ntohl(int(row.scope))
        records.append(record)
    return records


def inspect():
    if (
        os.name != "nt"
        or not sys.flags.isolated
        or not sys.flags.dont_write_bytecode
        or not sys.flags.no_site
        or sys.version_info < (3, 11)
    ):
        deny()
    windows = Windows()
    processes = windows.ida_processes()
    owned = {record["pid"]: record for record in processes}
    listeners = [
        row
        for family in (socket.AF_INET, socket.AF_INET6)
        for row in windows.listeners(family)
        if row["pid"] in owned
    ]
    # Re-observe actual creation identity after endpoint enumeration. PID alone
    # is not ownership/authentication. A changed IDA process makes the snapshot
    # inconclusive; never attribute its replacement's port to the old process.
    current = []
    for record in processes:
        if windows.process(record["pid"]) != record:
            deny()
        current.append(
            dict(record, listeners=[row for row in listeners if row["pid"] == record["pid"]])
        )
    version = sys.getwindowsversion()
    return {
        "contract_version": "reporter-vm-inventory-v1",
        "windows_kernel": {"major": version.major, "minor": version.minor, "build": version.build},
        "python": {
            "implementation": sys.implementation.name,
            "version": sys.version.split()[0],
            "pointer_bits": C.sizeof(C.c_void_p) * 8,
            "base_interpreter": os.path.normcase(sys.executable)
            == os.path.normcase(getattr(sys, "_base_executable", "")),
        },
        "reporter_python_profile_matches": sys.version_info[:2] == (3, 12)
        and C.sizeof(C.c_void_p) == 8
        and os.path.normcase(sys.executable)
        == os.path.normcase(getattr(sys, "_base_executable", "")),
        "ida_processes": current,
        "ida_embedded_python": "not_inspected",
        "mcp_server_identity": "not_handshaken",
        "mcp_compatibility_qualified": False,
        "reporter_runtime_qualified": False,
        "observation_limit": "native listener-table candidates only; inaccessible processes omitted; row state retained verbatim; port ownership does not identify a protocol or grant authority",
    }


def main(argv=None):
    try:
        args = sys.argv[1:] if argv is None else argv
        if type(args) is not list or args:
            deny()
        print(json.dumps(inspect(), sort_keys=True, separators=(",", ":")))
        return 0
    except BaseException:
        print('{"error":"VM_INVENTORY_UNAVAILABLE"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
