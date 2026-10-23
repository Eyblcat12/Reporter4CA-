"""Pure closed static-template observations; never catalog or case authority.

An external digest parameter is an observation supplied by a future trusted
catalog boundary. Supplying matching bytes and hashes alone grants nothing.
No XML, filesystem, DOCX, cache, actor or authorization dependency belongs here.
"""

from __future__ import annotations

import hashlib
import json
import types
from dataclasses import dataclass, fields
from typing import Literal, get_args, get_origin, get_type_hints

FACTS_SCHEMA = "report-template-static-facts-v1"
FACTS_COMPILER = "report-template-static-compiler-v1"
FACTS_NORMALIZER = "legacy-toc-trim-static-access-v1"
FACTS_BOUNDARY = "after-static-setup-and-access-before-token-or-footer-mutation"
SETTINGS_PROFILE = "unprepared-compact-off-fast-off-v1"
MAX_FACTS_BYTES = 4 * 1024 * 1024
PROTOTYPE_KEYS = frozenset(
    {
        "inventory_server",
        "inventory_client",
        "summary_server",
        "summary_client",
        "detail",
        "remediation_client",
        "ioc",
    }
)


class TemplateFactsError(ValueError):
    def __init__(self, code="TEMPLATE_FACTS_INVALID"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class PartDigest:
    name: str
    sha256: str
    size_bytes: int


@dataclass(frozen=True, slots=True)
class SettingsFacts:
    profile: Literal["unprepared-compact-off-fast-off-v1"]
    prepared: Literal[False]
    compact: Literal[False]
    fast_cell: Literal[False]


@dataclass(frozen=True, slots=True)
class DisplayAtom:
    kind: Literal["text", "tab", "break"]
    text: str
    direct_run_id: str | None


@dataclass(frozen=True, slots=True)
class RunFacts:
    run_id: str
    read_text: str
    xml_sha256: str
    atom_start: int


@dataclass(frozen=True, slots=True)
class ParagraphFacts:
    paragraph_id: str
    part_name: str
    path: tuple[int, ...]
    parent_paragraph_id: str | None
    direct_runs: tuple[RunFacts, ...]
    display_atoms: tuple[DisplayAtom, ...]


@dataclass(frozen=True, slots=True)
class StoryVisit:
    stage: Literal["token", "footer"]
    section_index: int
    role: Literal["header", "footer", "first_page_footer", "even_page_footer"]
    part_name: str
    created: bool
    processed: bool


@dataclass(frozen=True, slots=True)
class CellTransfer:
    row_index: int
    column_index: int
    physical_cell_id: str
    paragraph_id: str
    paragraph_xml_sha256: str


@dataclass(frozen=True, slots=True)
class PrototypeTransfer:
    key: str
    source_table_sha256: str
    source_row_count: int
    columns: int
    header_row_sha256: str
    data_row_sha256: str
    cells: tuple[CellTransfer, ...]


@dataclass(frozen=True, slots=True)
class SectionFacts:
    section_index: int
    body_child_index: int
    sect_pr_sha256: str
    page_width_twips: int | None
    page_height_twips: int | None
    left_margin_twips: int | None
    right_margin_twips: int | None
    top_margin_twips: int | None
    bottom_margin_twips: int | None
    header_distance_twips: int | None
    footer_distance_twips: int | None
    gutter_twips: int | None
    column_attributes: tuple[tuple[str, str], ...]


@dataclass(frozen=True, slots=True)
class NumberingFacts:
    heading_mode: Literal["word-numbering", "literal-fallback"]
    resolved_heading_num_id: int | None
    existing_list_ids: tuple[int, ...]


@dataclass(frozen=True, slots=True)
class CompilerRuntimeFacts:
    python_implementation: str
    python_version: str
    python_docx_version: str
    lxml_version: str
    unicode_version: str


@dataclass(frozen=True, slots=True)
class TemplateFacts:
    schema: Literal["report-template-static-facts-v1"]
    compiler: Literal["report-template-static-compiler-v1"]
    normalizer: Literal["legacy-toc-trim-static-access-v1"]
    boundary: Literal["after-static-setup-and-access-before-token-or-footer-mutation"]
    view: Literal["full", "server_only", "client_only"]
    source_sha256: str
    source_size_bytes: int
    docx_profile: Literal["integrated-layout-fields-v2.1"]
    template_mode: Literal["full", "cover"]
    settings: SettingsFacts
    implementation_parts: tuple[PartDigest, ...]
    source_parts: tuple[PartDigest, ...]
    prepared_sha256: str
    prepared_size_bytes: int
    prepared_parts: tuple[PartDigest, ...]
    paragraphs: tuple[ParagraphFacts, ...]
    token_paragraph_visits: tuple[str, ...]
    footer_paragraph_visits: tuple[str, ...]
    story_visits: tuple[StoryVisit, ...]
    prototypes: tuple[PrototypeTransfer, ...]
    missing_prototype_keys: tuple[str, ...]
    sections: tuple[SectionFacts, ...]
    numbering: NumberingFacts
    compiler_runtime: CompilerRuntimeFacts
    pre_access_part_names: tuple[str, ...]


_RECORDS = (
    PartDigest,
    SettingsFacts,
    DisplayAtom,
    RunFacts,
    ParagraphFacts,
    StoryVisit,
    CellTransfer,
    PrototypeTransfer,
    SectionFacts,
    NumberingFacts,
    CompilerRuntimeFacts,
    TemplateFacts,
)


_RECORD_HINTS = {record: get_type_hints(record) for record in _RECORDS}


def _fail(code="TEMPLATE_FACTS_INVALID"):
    raise TemplateFactsError(code)


def _encode(value, depth=0, budget=None):
    if budget is None:
        budget = [0, 0]
    budget[0] += 1
    if depth > 32 or budget[0] > 200_000:
        _fail("TEMPLATE_FACTS_LIMIT")

    def charge(size):
        budget[1] += size
        if budget[1] > MAX_FACTS_BYTES:
            _fail("TEMPLATE_FACTS_LIMIT")

    kind = type(value)
    if kind in _RECORDS:
        record_fields = fields(kind)
        charge(2 + max(0, len(record_fields) - 1))
        charge(sum(len(field.name.encode("utf-8")) + 3 for field in record_fields))
        return {
            field.name: _encode(getattr(value, field.name), depth + 1, budget)
            for field in record_fields
        }
    if kind is tuple:
        if len(value) > 20_000:
            _fail("TEMPLATE_FACTS_LIMIT")
        charge(2 + max(0, len(value) - 1))
        return [_encode(item, depth + 1, budget) for item in value]
    if kind is str:
        if len(value) > 65_536 or len(value.encode("utf-8")) > 65_536:
            _fail("TEMPLATE_FACTS_LIMIT")
        charge(len(json.dumps(value, ensure_ascii=False).encode("utf-8")))
        return value
    if kind is int:
        if not -(2**63) < value < 2**63:
            _fail()
        charge(len(str(value)))
        return value
    if kind in (bool, type(None)):
        charge(4 if value is True or value is None else 5)
        return value
    _fail()


def _decode(value, annotation, depth=0):
    if depth > 32:
        _fail()
    origin = get_origin(annotation)
    arguments = get_args(annotation)
    if origin is Literal:
        if not any(type(value) is type(option) and value == option for option in arguments):
            _fail()
        return value
    if origin is types.UnionType:
        for option in arguments:
            try:
                return _decode(value, option, depth + 1)
            except TemplateFactsError:
                continue
        _fail()
    if origin is tuple:
        if type(value) is not list or len(value) > 20_000:
            _fail()
        if len(arguments) == 2 and arguments[1] is Ellipsis:
            return tuple(_decode(item, arguments[0], depth + 1) for item in value)
        if len(arguments) != len(value):
            _fail()
        return tuple(
            _decode(item, expected, depth + 1)
            for item, expected in zip(value, arguments, strict=True)
        )
    if annotation in _RECORDS:
        if type(value) is not dict or set(value) != {field.name for field in fields(annotation)}:
            _fail()
        hints = _RECORD_HINTS[annotation]
        return annotation(
            **{name: _decode(item, hints[name], depth + 1) for name, item in value.items()}
        )
    if annotation in (str, int, bool, type(None)):
        if type(value) is not annotation:
            _fail()
        if annotation is str and (
            len(value.encode("utf-8")) > 65_536
            or any(ord(character) < 32 and character not in "\t\n\r" for character in value)
        ):
            _fail()
        if annotation is int and not -(2**63) < value < 2**63:
            _fail()
        return value
    _fail()


def _sha(value):
    return type(value) is str and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _validate(facts):
    if type(facts) is not TemplateFacts:
        _fail()
    if not _sha(facts.source_sha256) or not _sha(facts.prepared_sha256):
        _fail()
    if facts.source_size_bytes < 1 or facts.prepared_size_bytes < 1:
        _fail()
    for field in fields(CompilerRuntimeFacts):
        value = getattr(facts.compiler_runtime, field.name)
        if not 1 <= len(value) <= 64 or any(not 33 <= ord(character) <= 126 for character in value):
            _fail()
    for group in (facts.source_parts, facts.prepared_parts, facts.implementation_parts):
        if not group or len({part.name for part in group}) != len(group):
            _fail()
        if tuple(part.name for part in group) != tuple(sorted(part.name for part in group)):
            _fail()
        for part in group:
            if (
                not _sha(part.sha256)
                or part.size_bytes < 0
                or not part.name
                or part.name.startswith(("/", "\\"))
                or "\\" in part.name
                or any(ord(character) < 32 for character in part.name)
                or any(piece in ("", ".", "..") for piece in part.name.split("/"))
            ):
                _fail()
    required_parts = {
        "[Content_Types].xml",
        "_rels/.rels",
        "word/document.xml",
        "word/styles.xml",
        "word/settings.xml",
        "word/numbering.xml",
    }
    for group in (facts.source_parts, facts.prepared_parts):
        if not required_parts.issubset({part.name for part in group}):
            _fail()
    expected_implementation = {
        "core/" + name
        for name in (
            "report_generator.py",
            "report_presentation.py",
            "template_blueprint.py",
            "report_template_facts.py",
            "report_template_facts_compiler.py",
            "report_text_mutation.py",
            "report_display_values.py",
        )
    }
    if {part.name for part in facts.implementation_parts} != expected_implementation:
        _fail()
    paragraph_ids = {item.paragraph_id for item in facts.paragraphs}
    if len(paragraph_ids) != len(facts.paragraphs):
        _fail()
    part_names = {part.name for part in facts.prepared_parts}
    all_runs = set()
    paragraph_counts = {}
    physical_paths = set()
    for paragraph in facts.paragraphs:
        ordinal = paragraph_counts.get(paragraph.part_name, 0)
        if paragraph.paragraph_id != f"{paragraph.part_name}#p{ordinal}":
            _fail()
        paragraph_counts[paragraph.part_name] = ordinal + 1
        if (paragraph.part_name, paragraph.path) in physical_paths:
            _fail()
        physical_paths.add((paragraph.part_name, paragraph.path))
        if tuple(run.run_id for run in paragraph.direct_runs) != tuple(
            f"{paragraph.paragraph_id}/r{index}" for index in range(len(paragraph.direct_runs))
        ):
            _fail()
        if paragraph.part_name not in part_names or not paragraph.paragraph_id.startswith(
            paragraph.part_name + "#p"
        ):
            _fail()
        if any(index < 0 for index in paragraph.path):
            _fail()
        if paragraph.parent_paragraph_id is not None:
            _fail("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
        runs = {run.run_id for run in paragraph.direct_runs}
        if len(runs) != len(paragraph.direct_runs) or all_runs.intersection(runs):
            _fail()
        all_runs.update(runs)
        if any(not _sha(run.xml_sha256) for run in paragraph.direct_runs):
            _fail()
        run_atoms = {run_id: [] for run_id in runs}
        for index, atom in enumerate(paragraph.display_atoms):
            if atom.direct_run_id is not None:
                if atom.direct_run_id not in runs:
                    _fail()
                run_atoms[atom.direct_run_id].append(index)
            if (atom.kind == "tab" and atom.text != "\t") or (
                atom.kind == "break" and atom.text != "\n"
            ):
                _fail()
        # A run can be empty, or contain only non-display nodes. Its physical
        # insertion boundary must survive independently of emitting atoms.
        previous_end = 0
        for run in paragraph.direct_runs:
            owned = run_atoms[run.run_id]
            if not previous_end <= run.atom_start <= len(paragraph.display_atoms):
                _fail()
            if owned and owned != list(range(run.atom_start, run.atom_start + len(owned))):
                _fail()
            previous_end = run.atom_start + len(owned)
    if any(
        item not in paragraph_ids
        for item in (*facts.token_paragraph_visits, *facts.footer_paragraph_visits)
    ):
        _fail()
    if (
        not facts.pre_access_part_names
        or facts.pre_access_part_names != tuple(sorted(set(facts.pre_access_part_names)))
        or not set(facts.pre_access_part_names).issubset(part_names)
    ):
        _fail()
    known_story_parts = set(facts.pre_access_part_names)
    seen_footer_parts = set()
    for visit in facts.story_visits:
        prefix = "word/header" if visit.role == "header" else "word/footer"
        suffix = visit.part_name.removeprefix(prefix).removesuffix(".xml")
        if (
            not visit.part_name.startswith(prefix)
            or not visit.part_name.endswith(".xml")
            or not suffix.isascii()
            or not suffix.isdecimal()
            or int(suffix) < 1
        ):
            _fail()
        if visit.created != (visit.part_name not in known_story_parts):
            _fail()
        known_story_parts.add(visit.part_name)
        if visit.stage == "footer":
            if visit.processed != (visit.part_name not in seen_footer_parts):
                _fail()
            seen_footer_parts.add(visit.part_name)
        if visit.part_name not in part_names or not 0 <= visit.section_index < len(facts.sections):
            _fail()
        if visit.stage == "token" and (
            not visit.processed or visit.role not in ("header", "footer")
        ):
            _fail()
    if tuple(section.section_index for section in facts.sections) != tuple(
        range(len(facts.sections))
    ):
        _fail()
    for section in facts.sections:
        if not _sha(section.sect_pr_sha256) or section.body_child_index < 0:
            _fail()
        attributes = dict(section.column_attributes)
        word = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        if (
            len(attributes) != len(section.column_attributes)
            or attributes.get(word + "num", "1") != "1"
            or attributes.get(word + "equalWidth", "1") not in ("1", "true", "on")
        ):
            _fail("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
    if not facts.sections:
        _fail()
    expected_visits = [
        ("token", index, role)
        for index in range(len(facts.sections))
        for role in ("header", "footer")
    ]
    expected_visits += [
        ("footer", index, role)
        for index in range(len(facts.sections))
        for role in ("footer", "first_page_footer", "even_page_footer")
    ]
    if [
        (visit.stage, visit.section_index, visit.role) for visit in facts.story_visits
    ] != expected_visits:
        _fail()

    # This compiler profile rejects retained tables and nested paragraphs.
    # Token traversal therefore visits direct main paragraphs, then each
    # section's direct default header/footer paragraphs; aliases are repeated.
    def direct(part, depth):
        return tuple(
            p.paragraph_id for p in facts.paragraphs if p.part_name == part and len(p.path) == depth
        )

    expected_token = list(direct("word/document.xml", 2))
    for visit in facts.story_visits:
        if visit.stage == "token":
            expected_token.extend(direct(visit.part_name, 1))
    expected_footer = []
    for visit in facts.story_visits:
        if visit.stage == "footer" and visit.processed:
            expected_footer.extend(direct(visit.part_name, 1))
    if facts.token_paragraph_visits != tuple(
        expected_token
    ) or facts.footer_paragraph_visits != tuple(expected_footer):
        _fail()
    numbering = facts.numbering
    allowed_list_ids = (22, 25, 26, 27)
    if numbering.existing_list_ids != tuple(
        value for value in allowed_list_ids if value in numbering.existing_list_ids
    ):
        _fail()
    if (
        numbering.heading_mode == "word-numbering"
        and (numbering.resolved_heading_num_id is None or numbering.resolved_heading_num_id < 1)
        or numbering.heading_mode == "literal-fallback"
        and numbering.resolved_heading_num_id is not None
    ):
        _fail()
    keys = {prototype.key for prototype in facts.prototypes}
    if (
        len(keys) != len(facts.prototypes)
        or keys.intersection(facts.missing_prototype_keys)
        or len(set(facts.missing_prototype_keys)) != len(facts.missing_prototype_keys)
        or keys.union(facts.missing_prototype_keys) != PROTOTYPE_KEYS
    ):
        _fail()
    for prototype in facts.prototypes:
        if (
            prototype.columns < 1
            or prototype.source_row_count < 2
            or len(prototype.cells) != 2 * prototype.columns
        ):
            _fail()
        if not all(
            _sha(value)
            for value in (
                prototype.source_table_sha256,
                prototype.header_row_sha256,
                prototype.data_row_sha256,
            )
        ):
            _fail()
        expected_columns = (
            4
            if prototype.key in ("inventory_server", "inventory_client", "remediation_client")
            else 3
        )
        if prototype.columns != expected_columns:
            _fail()
        expected = [(row, column) for row in range(2) for column in range(prototype.columns)]
        if [(cell.row_index, cell.column_index) for cell in prototype.cells] != expected:
            _fail()
        for cell in prototype.cells:
            identity = f"{prototype.key}/row{cell.row_index}/cell{cell.column_index}"
            if cell.physical_cell_id != identity or cell.paragraph_id != identity + "/p0":
                _fail()
        if len({cell.physical_cell_id for cell in prototype.cells}) != len(expected):
            _fail("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
        if any(not _sha(cell.paragraph_xml_sha256) for cell in prototype.cells):
            _fail()
    return facts


def _canonical(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def dump_template_facts(facts):
    """Canonical observation bytes; serialization does not certify these facts."""
    try:
        payload = _encode(facts)
        _validate(_decode(payload, TemplateFacts))
        data = _canonical(payload)
        if len(data) > MAX_FACTS_BYTES:
            _fail("TEMPLATE_FACTS_LIMIT")
        return data
    except TemplateFactsError:
        raise
    except (
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        OverflowError,
        UnicodeError,
    ):
        raise TemplateFactsError() from None


def _pairs(items):
    result = {}
    for key, value in items:
        if key in result:
            _fail()
        result[key] = value
    return result


def load_template_facts(
    data,
    *,
    expected_digest,
    expected_source_sha256,
    expected_source_size_bytes,
    expected_view,
    expected_settings_profile,
):
    """Load strict observations against external pins, never establish trust."""
    try:
        if (
            type(data) is not bytes
            or len(data) > MAX_FACTS_BYTES
            or not _sha(expected_digest)
            or not _sha(expected_source_sha256)
            or type(expected_source_size_bytes) is not int
            or expected_source_size_bytes < 1
            or type(expected_view) is not str
            or expected_view not in ("full", "server_only", "client_only")
            or type(expected_settings_profile) is not str
            or expected_settings_profile != SETTINGS_PROFILE
        ):
            _fail()
        if hashlib.sha256(data).hexdigest() != expected_digest:
            _fail("TEMPLATE_FACTS_PIN_MISMATCH")
        payload = json.loads(
            data.decode("utf-8"), object_pairs_hook=_pairs, parse_constant=lambda _: _fail()
        )
        if _canonical(payload) != data:
            _fail("TEMPLATE_FACTS_NONCANONICAL")
        facts = _validate(_decode(payload, TemplateFacts))
        if (
            facts.source_sha256 != expected_source_sha256
            or facts.source_size_bytes != expected_source_size_bytes
            or facts.view != expected_view
            or facts.settings.profile != expected_settings_profile
        ):
            _fail("TEMPLATE_FACTS_PIN_MISMATCH")
        return facts
    except TemplateFactsError:
        raise
    except (
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        OverflowError,
        UnicodeError,
    ):
        raise TemplateFactsError() from None
