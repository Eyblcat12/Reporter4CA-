"""Guest-only, stdlib MCP transport inventory; never invokes an IDA tool.

Run with Python 3.11+: python -I -B -S probe_ida_mcp.py --endpoint
http://127.0.0.1:13337/mcp. Output is untrusted server-claimed metadata,
not evidence of tool authority, IDA compatibility, or sample analysis.
"""

from __future__ import annotations

import sys

# Check before importing the remaining stdlib when executed as a standalone file.
if __name__ == "__main__" and (
    sys.version_info < (3, 11)
    or not sys.flags.isolated
    or not sys.flags.no_site
    or not sys.flags.dont_write_bytecode
):
    print('{"error_code":"isolated_python_3_11_required","status":"error"}')
    raise SystemExit(1)

import hashlib
import ipaddress
import json
import math
import re
import socket
import time
from urllib.parse import urlsplit

DEADLINE_SECONDS = 12.0
BODY_LIMIT = 2 * 1024 * 1024
HEADER_LIMIT = 16 * 1024
MAX_PAGES = 8
MAX_TOOLS = 256
SUPPORTED_VERSIONS = frozenset({"2024-11-05", "2025-03-26", "2025-06-18"})
REQUESTED_VERSION = "2025-03-26"
_NAME = re.compile(r"[A-Za-z0-9_.-]{1,128}\Z")
_LABEL = re.compile(r"[A-Za-z0-9_.+ -]{1,128}\Z")
_TOKEN = re.compile(rb"[!#$%&'*+.^_`|~0-9A-Za-z-]+\Z")
_RISK_NAMES = ("py_eval", "debug", "patch", "write", "rename", "set_type")


class ProbeError(Exception):
    """Carries a fixed, non-sensitive diagnostic code only."""


def _fail(code):
    raise ProbeError(code)


def _endpoint(value):
    if not isinstance(value, str) or len(value) > 256:
        _fail("invalid_endpoint")
    if any(ord(c) < 33 or ord(c) > 126 for c in value):
        _fail("invalid_endpoint")
    if any(c in value for c in ("?", "#", "@", "%", "\\")):
        _fail("invalid_endpoint")
    try:
        parts = urlsplit(value)
        if parts.scheme != "http" or parts.path != "/mcp" or not parts.netloc:
            _fail("invalid_endpoint")
        address = ipaddress.ip_address(parts.hostname)
        port = parts.port if parts.port is not None else 80
        if (
            not address.is_loopback
            or not 1 <= port <= 65535
            or (address.version == 6 and address != ipaddress.IPv6Address("::1"))
        ):
            _fail("invalid_endpoint")
        expected = f"[{address}]" if address.version == 6 else str(address)
        if parts.netloc not in (expected, f"{expected}:{port}"):
            _fail("invalid_endpoint")
        return str(address), port, expected if port == 80 else f"{expected}:{port}"
    except (ValueError, TypeError):
        _fail("invalid_endpoint")


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            _fail("duplicate_json_key")
        result[key] = value
    return result


def _constant(_value):
    _fail("nonfinite_json")


def _float(value):
    result = float(value)
    if not math.isfinite(result):
        _fail("nonfinite_json")
    return result


def _decode(data):
    try:
        if data.startswith(b"\xef\xbb\xbf"):
            _fail("invalid_json")
        return json.loads(
            data.decode("utf-8"),
            object_pairs_hook=_pairs,
            parse_constant=_constant,
            parse_float=_float,
        )
    except (UnicodeError, ValueError, RecursionError):
        _fail("invalid_json")


def _canonical(value):
    try:
        return json.dumps(
            value, sort_keys=True, ensure_ascii=True, allow_nan=False, separators=(",", ":")
        ).encode("ascii")
    except (ValueError, RecursionError, UnicodeError):
        _fail("invalid_json")


class _Budget:
    def __init__(self):
        self.deadline = time.monotonic() + DEADLINE_SECONDS
        self.body_bytes = 0

    def remaining(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            _fail("deadline_exceeded")
        return remaining

    def charge(self, count):
        self.body_bytes += count
        if self.body_bytes > BODY_LIMIT:
            _fail("body_limit_exceeded")
        self.remaining()


class _Wire:
    """Minimal HTTP/1.1 reader with an absolute deadline on every socket read."""

    def __init__(self, sock, budget):
        self.sock = sock
        self.budget = budget
        self.buffer = bytearray()

    def receive(self, limit=8192):
        self.sock.settimeout(self.budget.remaining())
        return self.sock.recv(limit)

    def until(self, marker, limit):
        while True:
            index = self.buffer.find(marker)
            if index >= 0:
                end = index + len(marker)
                if end > limit:
                    _fail("http_framing_limit")
                result = bytes(self.buffer[:end])
                del self.buffer[:end]
                return result
            if len(self.buffer) >= limit:
                _fail("http_framing_limit")
            # Read framing bytes without speculatively buffering response bodies.
            chunk = self.receive(1)
            if not chunk:
                _fail("truncated_http")
            self.buffer.extend(chunk)

    def exact(self, count):
        while len(self.buffer) < count:
            chunk = self.receive(min(8192, count - len(self.buffer)))
            if not chunk:
                _fail("truncated_http")
            self.buffer.extend(chunk)
        result = bytes(self.buffer[:count])
        del self.buffer[:count]
        return result

    def headers(self):
        lines = self.until(b"\r\n\r\n", HEADER_LIMIT)[:-4].split(b"\r\n")
        if not re.fullmatch(rb"HTTP/1\.[01] [1-5][0-9]{2}(?: [\x20-\x7e]*)?", lines[0]):
            _fail("invalid_http")
        if len(lines) > 33:
            _fail("http_header_limit")
        headers = {}
        for line in lines[1:]:
            if len(line) > 4096 or b":" not in line:
                _fail("invalid_http_header")
            key, value = line.split(b":", 1)
            if not _TOKEN.fullmatch(key) or any(c < 32 or c > 126 for c in value):
                _fail("invalid_http_header")
            key = key.decode("ascii").lower()
            if key in headers:
                _fail("duplicate_http_header")
            headers[key] = value.decode("ascii").strip()
        return int(lines[0][9:12]), headers

    def body(self, headers):
        encoding = headers.get("content-encoding", "identity").lower()
        if encoding != "identity":
            _fail("unsupported_content_encoding")
        transfer = headers.get("transfer-encoding")
        length = headers.get("content-length")
        if transfer and length is not None:
            _fail("ambiguous_http_body")
        if transfer:
            if transfer.lower() != "chunked":
                _fail("unsupported_transfer_encoding")
            while True:
                line = self.until(b"\r\n", 128)[:-2]
                if not re.fullmatch(rb"[0-9a-fA-F]{1,8}", line):
                    _fail("invalid_chunk")
                count = int(line, 16)
                if count == 0:
                    # Reject trailers instead of processing any returned credentials.
                    if self.until(b"\r\n", HEADER_LIMIT) != b"\r\n":
                        _fail("unsupported_http_trailers")
                    return
                if count > BODY_LIMIT - self.budget.body_bytes:
                    _fail("body_limit_exceeded")
                while count:
                    chunk = self.exact(min(count, 8192))
                    count -= len(chunk)
                    self.budget.charge(len(chunk))
                    yield chunk
                if self.exact(2) != b"\r\n":
                    _fail("invalid_chunk")
        elif length is not None:
            if not re.fullmatch(r"[0-9]{1,10}", length):
                _fail("invalid_content_length")
            count = int(length)
            if count > BODY_LIMIT - self.budget.body_bytes:
                _fail("body_limit_exceeded")
            while count:
                chunk = self.exact(min(count, 8192))
                count -= len(chunk)
                self.budget.charge(len(chunk))
                yield chunk
        else:
            while True:
                if self.buffer:
                    chunk = bytes(self.buffer)
                    self.buffer.clear()
                else:
                    chunk = self.receive(min(8192, BODY_LIMIT - self.budget.body_bytes + 1))
                if not chunk:
                    return
                self.budget.charge(len(chunk))
                yield chunk


def _rpc(message, expected_id):
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
        _fail("invalid_rpc_envelope")
    if "method" in message:
        _fail("unexpected_server_method")
    if type(message.get("id")) is not int or message["id"] != expected_id:
        _fail("unexpected_rpc_id")
    if "error" in message:
        _fail("rpc_error")
    if set(message) != {"jsonrpc", "id", "result"} or not isinstance(message["result"], dict):
        _fail("invalid_rpc_envelope")
    return message["result"]


def _sse(chunks, expected_id):
    pending = bytearray()
    data = []
    event = ""
    events = 0
    # Parse complete SSE events incrementally so a persistent stream need not close.
    for chunk in chunks:
        pending.extend(chunk)
        while b"\n" in pending:
            end = pending.index(10)
            line = bytes(pending[:end]).removesuffix(b"\r")
            del pending[: end + 1]
            if not line:
                if data:
                    events += 1
                    if events > 32 or event not in ("", "message"):
                        _fail("invalid_sse_event")
                    return _rpc(_decode(b"\n".join(data)), expected_id)
                event = ""
                continue
            if line.startswith(b":"):
                continue
            field, _, value = line.partition(b":")
            if value.startswith(b" "):
                value = value[1:]
            if field == b"data":
                data.append(value)
            elif field == b"event":
                try:
                    event = value.decode("ascii")
                except UnicodeError:
                    _fail("invalid_sse_event")
            elif field not in (b"id", b"retry"):
                _fail("invalid_sse_field")
    _fail("incomplete_sse")


class _Transport:
    def __init__(self, endpoint, budget):
        self.host, self.port, self.host_header = _endpoint(endpoint)
        self.budget = budget
        self.session = None
        self.protocol = None
        self.cleanup = "not_applicable"

    def exchange(self, method, payload=None, expected_id=None):
        # Only these exact protocol messages can reach the socket.
        if method == "POST":
            if not isinstance(payload, dict):
                _fail("local_method_refused")
            operation = payload.get("method")
            if operation == "initialize":
                valid = payload == {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": REQUESTED_VERSION,
                        "capabilities": {},
                        "clientInfo": {"name": "ida-loopback-metadata-probe", "version": "1"},
                    },
                }
                valid = valid and expected_id == 1 and self.protocol is None
            elif operation == "notifications/initialized":
                valid = payload == {"jsonrpc": "2.0", "method": "notifications/initialized"}
                valid = valid and expected_id is None and self.protocol is not None
            elif operation == "tools/list":
                valid = (
                    set(payload) <= {"jsonrpc", "id", "method", "params"}
                    and payload.get("jsonrpc") == "2.0"
                    and type(expected_id) is int
                    and payload.get("id") == expected_id
                    and expected_id >= 2
                    and self.protocol is not None
                )
                params = payload.get("params", {})
                valid = valid and isinstance(params, dict) and set(params) <= {"cursor"}
                if valid and "cursor" in params:
                    valid = _valid_cursor(params["cursor"])
            else:
                valid = False
            if not valid:
                _fail("local_method_refused")
        elif method != "DELETE" or payload is not None or not self.session or not self.protocol:
            _fail("local_method_refused")
        body = b"" if payload is None else _canonical(payload)
        headers = [
            f"{method} /mcp HTTP/1.1",
            f"Host: {self.host_header}",
            "Accept: application/json, text/event-stream",
            "Connection: close",
            f"Content-Length: {len(body)}",
        ]
        if method == "POST":
            headers.append("Content-Type: application/json")
        if self.protocol:
            headers.append(f"MCP-Protocol-Version: {self.protocol}")
        if self.session:
            headers.append(f"MCP-Session-Id: {self.session}")
        family = socket.AF_INET6 if ":" in self.host else socket.AF_INET
        with socket.socket(family, socket.SOCK_STREAM) as sock:
            sock.settimeout(self.budget.remaining())
            sock.connect((self.host, self.port))
            sock.settimeout(self.budget.remaining())
            sock.sendall("\r\n".join(headers).encode("ascii") + b"\r\n\r\n" + body)
            wire = _Wire(sock, self.budget)
            status, received = wire.headers()
            if 300 <= status < 400:
                _fail("redirect_refused")
            if method == "DELETE":
                if status == 405:
                    return "unsupported"
                if status not in (200, 202, 204):
                    _fail("cleanup_http_status")
                for _chunk in wire.body(received):
                    pass
                return "http_success_observed"
            if expected_id is None:
                if status != 202:
                    _fail("notification_http_status")
                if b"".join(wire.body(received)):
                    _fail("unexpected_notification_body")
                return None
            if status != 200:
                _fail("http_status")
            session = received.get("mcp-session-id")
            if expected_id == 1 and session is not None:
                self.cleanup = "initialization_session_unresolved"
            if session is not None:
                if not 1 <= len(session) <= 128 or not re.fullmatch(r"[\x21-\x7e]+", session):
                    _fail("invalid_session_header")
                if self.session is not None and session != self.session:
                    _fail("session_changed")
            content_type = received.get("content-type", "").split(";", 1)[0].strip().lower()
            chunks = wire.body(received)
            if content_type == "application/json":
                result = _rpc(_decode(b"".join(chunks)), expected_id)
            elif content_type == "text/event-stream":
                result = _sse(chunks, expected_id)
            else:
                _fail("unsupported_content_type")
            self.budget.remaining()
            if expected_id == 1:
                self.session = session
            return result

    def close_session(self):
        if self.session is None:
            return
        if self.protocol is None:
            self.cleanup = "initialization_session_unresolved"
            self.session = None
            return
        self.cleanup = "attempt_failed"
        try:
            self.budget.remaining()
            self.cleanup = self.exchange("DELETE")
        except ProbeError as error:
            if error.args == ("deadline_exceeded",):
                self.cleanup = "deadline_exhausted"
        except (OSError, ValueError, RecursionError):
            pass
        finally:
            self.session = None


def _valid_cursor(value):
    return (
        isinstance(value, str)
        and 1 <= len(value) <= 1024
        and all(32 <= ord(c) <= 126 for c in value)
    )


def _inventory(transport):
    tools = {}
    cursors = set()
    cursor = None
    counts = {
        key: 0 for key in ("readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint")
    }
    for page in range(MAX_PAGES):
        request = {"jsonrpc": "2.0", "id": page + 2, "method": "tools/list"}
        if cursor is not None:
            request["params"] = {"cursor": cursor}
        result = transport.exchange("POST", request, page + 2)
        page_tools = result.get("tools")
        if not isinstance(page_tools, list):
            _fail("invalid_tools_shape")
        if len(tools) + len(page_tools) > MAX_TOOLS:
            _fail("tool_limit_exceeded")
        for tool in page_tools:
            if not isinstance(tool, dict):
                _fail("invalid_tool_shape")
            name = tool.get("name")
            schema = tool.get("inputSchema")
            if (
                not isinstance(name, str)
                or not _NAME.fullmatch(name)
                or not isinstance(schema, dict)
                or schema.get("type") != "object"
            ):
                _fail("invalid_tool_shape")
            if name in tools:
                _fail("duplicate_tool_name")
            schemas = {"inputSchema": schema}
            if "outputSchema" in tool:
                output = tool["outputSchema"]
                if not isinstance(output, dict) or output.get("type") != "object":
                    _fail("invalid_tool_shape")
                schemas["outputSchema"] = output
            annotations = tool.get("annotations", {})
            if not isinstance(annotations, dict):
                _fail("invalid_annotations")
            for key in counts:
                if key in annotations and type(annotations[key]) is not bool:
                    _fail("invalid_annotations")
                counts[key] += annotations.get(key) is True
            tools[name] = {
                "name": name,
                "schema_sha256": hashlib.sha256(_canonical(schemas)).hexdigest(),
            }
        if "nextCursor" not in result:
            inventory = [tools[name] for name in sorted(tools)]
            return {
                "tools": inventory,
                "tool_count": len(inventory),
                "pages_observed": page + 1,
                "canonical_inventory_sha256": hashlib.sha256(_canonical(inventory)).hexdigest(),
                "annotation_true_hints": counts,
                "high_risk_name_hint_count": sum(
                    any(term in name.lower() for term in _RISK_NAMES) for name in tools
                ),
                "hints_are_authority_proof": False,
            }
        cursor = result["nextCursor"]
        if not _valid_cursor(cursor):
            _fail("invalid_cursor")
        if cursor in cursors:
            _fail("repeated_cursor")
        cursors.add(cursor)
    _fail("pagination_limit_exceeded")


def run_probe(endpoint):
    """Return bounded metadata or fixed error codes; never return server error text."""
    receipt = {
        "status": "error",
        "capability_authority": "unverified",
        "mcp_compatibility_qualified": False,
        "sample_analysis_performed": False,
        "transport_session_cleanup": "not_applicable",
    }
    transport = None
    try:
        budget = _Budget()
        transport = _Transport(endpoint, budget)
        result = transport.exchange(
            "POST",
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": REQUESTED_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "ida-loopback-metadata-probe", "version": "1"},
                },
            },
            1,
        )
        version = result.get("protocolVersion")
        server = result.get("serverInfo")
        if (
            not isinstance(version, str)
            or version not in SUPPORTED_VERSIONS
            or not isinstance(result.get("capabilities"), dict)
            or not isinstance(server, dict)
        ):
            _fail("invalid_initialize_result")
        for key in ("name", "version"):
            if not isinstance(server.get(key), str) or not _LABEL.fullmatch(server[key]):
                _fail("invalid_server_info")
        transport.protocol = version
        receipt["server_claims"] = {
            "protocolVersion": version,
            "name": server["name"],
            "version": server["version"],
        }
        transport.exchange("POST", {"jsonrpc": "2.0", "method": "notifications/initialized"})
        receipt.update(_inventory(transport))
        budget.remaining()
        receipt["status"] = "metadata_observed"
    except ProbeError as error:
        receipt["error_code"] = error.args[0]
    except (TimeoutError, socket.timeout):
        receipt["error_code"] = "deadline_exceeded"
    except OSError:
        receipt["error_code"] = "connection_failed"
    except (ValueError, TypeError, RecursionError, OverflowError):
        receipt["error_code"] = "invalid_server_response"
    finally:
        if transport is not None:
            transport.close_session()
            receipt["transport_session_cleanup"] = transport.cleanup
    return receipt


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2 or args[0] != "--endpoint":
        result = {"status": "error", "error_code": "invalid_arguments"}
    else:
        try:
            result = run_probe(args[1])
        except KeyboardInterrupt:
            result = {"status": "error", "error_code": "interrupted"}
        except Exception:
            result = {"status": "error", "error_code": "internal_error"}
    print(json.dumps(result, sort_keys=True, ensure_ascii=True, allow_nan=False))
    return 0 if result["status"] == "metadata_observed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
