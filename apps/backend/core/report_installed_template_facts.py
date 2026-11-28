"""Startup-loaded release-pinned static facts; no XML/compiler fallback.

The expected release digest comes from deployment configuration, never a report
request or the bundle itself. This configuration is not case/source permission.
Use in a fresh service process with immutable installed code; filesystem hashes
and package metadata do not attest arbitrary code already loaded in memory.
"""

from __future__ import annotations

import hashlib
import json
import platform
import sys
import unicodedata
from dataclasses import dataclass, field
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from . import config
from .malware_analysis.reporting.integrated_source_catalog_v2 import SOURCE_CATALOG
from .report_template_facts import (
    MAX_FACTS_BYTES,
    SETTINGS_PROFILE,
    CompilerRuntimeFacts,
    dump_template_facts,
    load_template_facts,
)

BUNDLE_SCHEMA = "installed-report-static-facts-v1"
MAX_BUNDLE_BYTES = 3 * MAX_FACTS_BYTES + 1024
MAX_IMPLEMENTATION_BYTES = 4 * 1024 * 1024


class InstalledTemplateFactsError(ValueError):
    def __init__(self, code="INSTALLED_TEMPLATE_FACTS_INVALID"):
        self.code = code
        super().__init__(code)


def _deny(code="INSTALLED_TEMPLATE_FACTS_INVALID"):
    raise InstalledTemplateFactsError(code)


def _canonical(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            _deny()
        result[key] = value
    return result


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _runtime():
    # Distribution metadata only: importing docx/lxml here would violate pre-XML admission.
    return CompilerRuntimeFacts(
        platform.python_implementation(),
        sys.version.split()[0],
        version("python-docx"),
        version("lxml"),
        unicodedata.unidata_version,
    )


def _compatible(facts):
    if (
        config.prepared_template_enabled()
        or config.compact_prototype_enabled()
        or config.fast_cell_enabled()
    ):
        _deny("INSTALLED_TEMPLATE_FACTS_SETTINGS_MISMATCH")
    if facts.compiler_runtime != _runtime():
        _deny("INSTALLED_TEMPLATE_FACTS_RUNTIME_MISMATCH")
    # load_template_facts closes this exact name set before any path is used.
    root = Path(__file__).resolve().parent
    for part in facts.implementation_parts:
        with (root / part.name.removeprefix("core/")).open("rb") as stream:
            data = stream.read(MAX_IMPLEMENTATION_BYTES + 1)
        if (
            len(data) > MAX_IMPLEMENTATION_BYTES
            or len(data) != part.size_bytes
            or _digest(data) != part.sha256
        ):
            _deny("INSTALLED_TEMPLATE_FACTS_IMPLEMENTATION_MISMATCH")


def _decode(data, expected_digest):
    # The external deployment pin must be checked before JSON decoding or filesystem access.
    if (
        type(data) is not bytes
        or not 0 < len(data) <= MAX_BUNDLE_BYTES
        or type(expected_digest) is not str
        or len(expected_digest) != 64
        or any(c not in "0123456789abcdef" for c in expected_digest)
        or _digest(data) != expected_digest
    ):
        _deny("INSTALLED_TEMPLATE_FACTS_RELEASE_MISMATCH")
    payload = json.loads(
        data.decode("utf-8"), object_pairs_hook=_pairs, parse_constant=lambda _: _deny()
    )
    if (
        type(payload) is not dict
        or set(payload) != {"schema", "templates"}
        or payload["schema"] != BUNDLE_SCHEMA
        or type(payload["templates"]) is not dict
        or set(payload["templates"]) != set(SOURCE_CATALOG)
        or _canonical(payload) != data
    ):
        _deny()
    result = {}
    for view, source_hash in SOURCE_CATALOG.items():
        body = payload["templates"][view]
        if type(body) is not dict:
            _deny()
        raw = _canonical(body)
        facts = load_template_facts(
            raw,
            expected_digest=_digest(raw),
            expected_source_sha256=source_hash,
            expected_source_size_bytes=body.get("source_size_bytes"),
            expected_view=view,
            expected_settings_profile=SETTINGS_PROFILE,
        )
        _compatible(facts)
        result[view] = facts
    return result


@dataclass(frozen=True, slots=True)
class InstalledTemplateFactsBundle:
    """Retained deployment configuration, not an actor-constructible authority token.

    Service composition must retain this object; do not deserialize it from API
    payloads. Each resolution revalidates pins and compatibility and returns a
    fresh detached fact graph, never a mutable cache shared with another request.
    """

    data: bytes = field(repr=False)
    release_sha256: str

    def resolve(self, *, view, source_bytes):
        try:
            if (
                type(self) is not InstalledTemplateFactsBundle
                or type(view) is not str
                or view not in SOURCE_CATALOG
            ):
                _deny()
            facts = _decode(self.data, self.release_sha256)[view]
            if (
                type(source_bytes) is not bytes
                or len(source_bytes) != facts.source_size_bytes
                or _digest(source_bytes) != facts.source_sha256
            ):
                _deny("INSTALLED_TEMPLATE_FACTS_SOURCE_MISMATCH")
            return facts
        except InstalledTemplateFactsError:
            raise
        except (
            ValueError,
            TypeError,
            KeyError,
            AttributeError,
            RecursionError,
            OSError,
            PackageNotFoundError,
        ):
            raise InstalledTemplateFactsError() from None


def load_installed_template_facts_bundle(data, *, expected_release_sha256):
    """Load bounded canonical bytes against an externally configured release pin."""
    try:
        _decode(data, expected_release_sha256)
        return InstalledTemplateFactsBundle(data, expected_release_sha256)
    except InstalledTemplateFactsError:
        raise
    except (
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        OSError,
        PackageNotFoundError,
    ):
        raise InstalledTemplateFactsError() from None


def package_template_facts(facts_by_view):
    """Build/install helper only: packaging observations does not approve a release."""
    if type(facts_by_view) is not dict or set(facts_by_view) != set(SOURCE_CATALOG):
        _deny()
    payload = {
        "schema": BUNDLE_SCHEMA,
        "templates": {
            view: json.loads(dump_template_facts(facts_by_view[view])) for view in SOURCE_CATALOG
        },
    }
    data = _canonical(payload)
    # Same closed validation and runtime checks as startup. The resulting digest
    # still needs independent release qualification/configuration by the installer.
    _decode(data, _digest(data))
    return data
