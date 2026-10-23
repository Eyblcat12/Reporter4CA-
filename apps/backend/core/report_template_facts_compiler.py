"""Installation/qualification-only static template compiler.

This compiler is deliberately absent from report/service actor paths. It returns
an access skeleton before dynamic token or footer mutations. It neither grants
catalog approval nor measures the complete generated report or its byte budget.
"""

from __future__ import annotations

import hashlib
import io
import zipfile
from dataclasses import dataclass
from pathlib import Path

from core.report_template_facts import (
    FACTS_BOUNDARY,
    FACTS_COMPILER,
    FACTS_NORMALIZER,
    FACTS_SCHEMA,
    SETTINGS_PROFILE,
    CellTransfer,
    CompilerRuntimeFacts,
    DisplayAtom,
    NumberingFacts,
    ParagraphFacts,
    PartDigest,
    PrototypeTransfer,
    RunFacts,
    SectionFacts,
    SettingsFacts,
    StoryVisit,
    TemplateFacts,
    TemplateFactsError,
    dump_template_facts,
)

_PROTOTYPE_KEYS = (
    "inventory_server",
    "inventory_client",
    "summary_server",
    "summary_client",
    "detail",
    "remediation_client",
    "ioc",
)


@dataclass(frozen=True, slots=True)
class CompiledTemplateFacts:
    facts: TemplateFacts
    canonical_facts: bytes
    prepared_bytes: bytes


def _deny(code="TEMPLATE_FACTS_COMPILATION_INVALID"):
    raise TemplateFactsError(code)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _parts(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or len(names) > 500:
            _deny()
        if sum(info.file_size for info in archive.infolist()) > 64 * 1024 * 1024:
            _deny("TEMPLATE_FACTS_LIMIT")
        return {name: archive.read(name) for name in names if not name.endswith("/")}


def _digests(parts):
    return tuple(PartDigest(name, _sha(data), len(data)) for name, data in sorted(parts.items()))


def _path(element):
    path = []
    parent = element.getparent()
    while parent is not None:
        path.append(parent.index(element))
        element, parent = parent, parent.getparent()
    return tuple(reversed(path))


def _part_names(document):
    return {str(part.partname).lstrip("/") for part in document.part.package.parts}


def _paragraph_key(paragraph):
    return str(paragraph.part.partname).lstrip("/"), _path(paragraph._p)


def _static_access_trace(document, generator):
    """Match actual accessor order, without replacing tokens or footer runs."""
    paragraphs = list(document.paragraphs)
    for table in document.tables:
        paragraphs.extend(generator._iter_table_paragraphs(table))
    stories = []
    for index, section in enumerate(document.sections):
        for role in ("header", "footer"):
            before = _part_names(document)
            story = getattr(section, role)
            current = list(story.paragraphs)  # The actual accessor can create its part.
            name = str(story.part.partname).lstrip("/")
            stories.append(StoryVisit("token", index, role, name, name not in before, True))
            paragraphs.extend(current)
        for story in (section.header, section.footer):
            for table in story.tables:
                paragraphs.extend(generator._iter_table_paragraphs(table))
    token_keys = tuple(_paragraph_key(paragraph) for paragraph in paragraphs)
    # The second traversal cannot introduce first/even-header accesses and must
    # resolve to exactly the same ordered physical identities, aliases included.
    if token_keys != tuple(
        _paragraph_key(p) for p in generator._iter_document_paragraphs(document)
    ):
        _deny("TEMPLATE_FACTS_ACCESS_TRACE_CHANGED")
    seen = set()
    footer_keys = []
    for index, section in enumerate(document.sections):
        for role in ("footer", "first_page_footer", "even_page_footer"):
            before = _part_names(document)
            footer = getattr(section, role)
            name = str(footer.part.partname).lstrip("/")
            processed = name not in seen
            stories.append(StoryVisit("footer", index, role, name, name not in before, processed))
            if not processed:
                continue
            seen.add(name)
            current = list(footer.paragraphs)
            for table in footer.tables:
                current.extend(generator._iter_table_paragraphs(table))
            footer_keys.extend(_paragraph_key(paragraph) for paragraph in current)
    return token_keys, tuple(footer_keys), tuple(stories)


def _prototype_facts(document, generator):
    from lxml import etree

    qn = generator._docx_modules()["qn"]
    Table = generator._docx_modules()["Table"]
    result = []
    prototypes = getattr(document, "_codex_table_prototypes", {})
    for key in _PROTOTYPE_KEYS:
        prototype = prototypes.get(key)
        if prototype is None:
            continue
        table = Table(prototype, document._body)
        if len(table.rows) < 2:
            _deny("TEMPLATE_FACTS_UNSUPPORTED_PROTOTYPE")
        columns = len(table.rows[0].cells)
        if columns < 1:
            _deny("TEMPLATE_FACTS_UNSUPPORTED_PROTOTYPE")
        seen = set()
        cells = []
        for row_index in range(2):
            row = table.rows[row_index]
            if len(row.cells) != columns or len(row._tr.findall(qn("w:tc"))) != columns:
                _deny("TEMPLATE_FACTS_UNSUPPORTED_PROTOTYPE")
            for column_index, cell in enumerate(row.cells):
                tc = cell._tc
                if tc in seen:
                    _deny("TEMPLATE_FACTS_UNSUPPORTED_PROTOTYPE")
                seen.add(tc)
                if (
                    any(
                        node.tag in (qn("w:gridSpan"), qn("w:vMerge"), qn("w:tbl"))
                        for node in tc.iter()
                    )
                    or len(list(tc.iter(qn("w:p")))) != 1
                    or len(cell.paragraphs) != 1
                    or any(child.tag not in (qn("w:tcPr"), qn("w:p")) for child in tc)
                ):
                    _deny("TEMPLATE_FACTS_UNSUPPORTED_PROTOTYPE")
                identity = f"{key}/row{row_index}/cell{column_index}"
                cells.append(
                    CellTransfer(
                        row_index,
                        column_index,
                        identity,
                        identity + "/p0",
                        _sha(etree.tostring(cell.paragraphs[0]._p)),
                    )
                )
        result.append(
            PrototypeTransfer(
                key,
                _sha(etree.tostring(prototype)),
                len(table.rows),
                columns,
                _sha(etree.tostring(table.rows[0]._tr)),
                _sha(etree.tostring(table.rows[1]._tr)),
                tuple(cells),
            )
        )
    return tuple(result), tuple(key for key in _PROTOTYPE_KEYS if key not in prototypes)


def _paragraph_facts(parts, generator):
    from docx.oxml import parse_xml
    from docx.text.run import Run
    from lxml import etree

    qn = generator._docx_modules()["qn"]
    result, identities = [], {}
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    for name, data in sorted(parts.items()):
        if not name.startswith("word/") or not name.endswith(".xml"):
            continue
        root = etree.fromstring(data, parser)
        if root.getroottree().docinfo.doctype:
            _deny("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
        # Registered OOXML classes preserve actual Run.text semantics; a plain
        # lxml element's .text is merely its leading XML text, often None.
        root = parse_xml(data)
        if any(True for _ in root.iter(qn("w:tbl"))):
            _deny("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
        for ordinal, paragraph in enumerate(root.iter(qn("w:p"))):
            if any(ancestor.tag == qn("w:p") for ancestor in paragraph.iterancestors()):
                _deny("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
            identity = f"{name}#p{ordinal}"
            identities[(name, _path(paragraph))] = identity
            direct_runs = list(paragraph.findall(qn("w:r")))
            run_ids = {run: f"{identity}/r{index}" for index, run in enumerate(direct_runs)}
            atoms = []
            starts = {}
            for node in paragraph.iter():
                if node in run_ids:
                    starts[node] = len(atoms)
                if node.tag == qn("w:t"):
                    kind, value = "text", node.text or ""
                elif node.tag == qn("w:tab"):
                    kind, value = "tab", "\t"
                elif node.tag == qn("w:br"):
                    kind, value = "break", "\n"
                else:
                    continue
                origin = next(
                    (run_ids[ancestor] for ancestor in node.iterancestors() if ancestor in run_ids),
                    None,
                )
                atoms.append(DisplayAtom(kind, value, origin))
            runs = tuple(
                RunFacts(run_ids[run], Run(run, None).text, _sha(etree.tostring(run)), starts[run])
                for run in direct_runs
            )
            result.append(
                ParagraphFacts(identity, name, _path(paragraph), None, runs, tuple(atoms))
            )
    return tuple(result), identities


def _section_facts(document, generator):
    from lxml import etree

    qn = generator._docx_modules()["qn"]
    result = []
    body = document.element.body
    for index, section in enumerate(document.sections):
        node = section._sectPr
        ancestor = node
        while ancestor.getparent() is not body:
            ancestor = ancestor.getparent()
            if ancestor is None:
                _deny("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
        columns = node.find(qn("w:cols"))
        # A later interpreter needs an explicit policy for individual column
        # geometries; this profile accepts only the actual simple retained shape.
        if columns is not None and (
            len(columns)
            or columns.get(qn("w:num"), "1") != "1"
            or columns.get(qn("w:equalWidth"), "1") not in {"1", "true", "on"}
        ):
            _deny("TEMPLATE_FACTS_UNSUPPORTED_SHAPE")
        dimensions = []
        for field in (
            "page_width",
            "page_height",
            "left_margin",
            "right_margin",
            "top_margin",
            "bottom_margin",
            "header_distance",
            "footer_distance",
            "gutter",
        ):
            value = getattr(section, field)
            dimensions.append(None if value is None else int(value.twips))
        result.append(
            SectionFacts(
                index,
                list(body).index(ancestor),
                _sha(etree.tostring(node)),
                *dimensions,
                tuple(sorted(columns.attrib.items())) if columns is not None else (),
            )
        )
    return tuple(result)


def _numbering_facts(prepared_bytes, generator):
    document = generator._docx_modules()["Document"](io.BytesIO(prepared_bytes))
    paragraph = document.add_paragraph()
    selected = generator._resolve_heading_numbering_id(paragraph)
    existing = tuple(
        number for number in (22, 25, 26, 27) if generator._numbering_id_exists(paragraph, number)
    )
    return NumberingFacts(
        "word-numbering" if selected is not None else "literal-fallback", selected, existing
    )


def _runtime_facts():
    import platform
    import sys
    import unicodedata

    import docx
    import lxml

    return CompilerRuntimeFacts(
        platform.python_implementation(),
        sys.version.split()[0],
        docx.__version__,
        lxml.__version__,
        unicodedata.unidata_version,
    )


def _implementation_parts():
    root = Path(__file__).resolve().parent
    names = (
        "report_generator.py",
        "report_presentation.py",
        "template_blueprint.py",
        "report_template_facts.py",
        "report_template_facts_compiler.py",
        "report_text_mutation.py",
        "report_display_values.py",
    )
    return _digests({"core/" + name: (root / name).read_bytes() for name in names})


def _compile_observed_source(source_bytes, *, view, settings_profile, docx_profile):
    """Private fixture/installation observation, NOT an alternate source catalog.

    Public compilation checks the exact source catalog before reaching this seam.
    Synthetic qualification tests may call it to exercise the shape classifier;
    such results cannot become installed/catalog-approved facts by themselves.
    """
    implementation_parts = _implementation_parts()
    from core import config
    from core import report_generator as generator

    if (
        type(settings_profile) is not str
        or settings_profile != SETTINGS_PROFILE
        or config.prepared_template_enabled()
        or config.compact_prototype_enabled()
        or config.fast_cell_enabled()
    ):
        _deny("TEMPLATE_FACTS_SETTINGS_MISMATCH")
    document = generator._docx_modules()["Document"](io.BytesIO(source_bytes))
    template_mode = generator._detect_template_mode(document)
    if template_mode == "full":
        generator._capture_template_prototypes(document)
    prototypes, missing = _prototype_facts(document, generator)
    generator._clear_cached_toc_result(document)
    generator._trim_template_body(document)
    generator._enable_field_updates(document)
    generator._configure_document(document, using_template=True)
    # ZIP members are not the active OPC graph. Unreachable source parts may
    # be omitted and their names reused by later lazy story creation.
    pre_access_part_names = tuple(sorted(_part_names(document)))
    token_keys, footer_keys, story_visits = _static_access_trace(document, generator)
    sections = _section_facts(document, generator)
    output = io.BytesIO()
    document.save(output)
    prepared = output.getvalue()
    parts = _parts(prepared)
    paragraphs, identities = _paragraph_facts(parts, generator)
    try:
        token_visits = tuple(identities[key] for key in token_keys)
        footer_visits = tuple(identities[key] for key in footer_keys)
    except KeyError:
        _deny("TEMPLATE_FACTS_ACCESS_TRACE_CHANGED")
    facts = TemplateFacts(
        FACTS_SCHEMA,
        FACTS_COMPILER,
        FACTS_NORMALIZER,
        FACTS_BOUNDARY,
        view,
        _sha(source_bytes),
        len(source_bytes),
        docx_profile,
        template_mode,
        SettingsFacts(settings_profile, False, False, False),
        implementation_parts,
        _digests(_parts(source_bytes)),
        _sha(prepared),
        len(prepared),
        _digests(parts),
        paragraphs,
        token_visits,
        footer_visits,
        story_visits,
        prototypes,
        missing,
        sections,
        _numbering_facts(prepared, generator),
        _runtime_facts(),
        pre_access_part_names,
    )
    canonical = dump_template_facts(facts)
    if _implementation_parts() != implementation_parts:
        _deny("TEMPLATE_FACTS_IMPLEMENTATION_CHANGED")
    return CompiledTemplateFacts(facts, canonical, prepared)


def compile_template_facts(source_bytes, *, view, settings_profile):
    """Compile only exact bundled sources in an explicit all-off setup profile.

    Ambient setting mismatch fails before template parsing. The caller must run
    this installation-only operation in its configured qualification process.
    No metadata, current clock, principal, case or permission enters these facts.
    Qualification requires a fresh process with frozen installed source files;
    file observations before/after compilation are not loaded-code attestation.
    """
    from core import config
    from core.malware_analysis.reporting.docx_safety import MAX_DOCX_BYTES
    from core.malware_analysis.reporting.integrated_docx_profile_v2 import (
        PROFILE_VERSION,
        SOURCE_CATALOG,
        inspect_integrated_template,
    )

    try:
        if (
            type(source_bytes) is not bytes
            or not 0 < len(source_bytes) <= MAX_DOCX_BYTES
            or type(view) is not str
            or view not in SOURCE_CATALOG
            or type(settings_profile) is not str
            or settings_profile != SETTINGS_PROFILE
        ):
            _deny("TEMPLATE_FACTS_INPUT_INVALID")
        if _sha(source_bytes) != SOURCE_CATALOG[view]:
            _deny("TEMPLATE_FACTS_SOURCE_VIEW_INVALID")
        if (
            config.prepared_template_enabled()
            or config.compact_prototype_enabled()
            or config.fast_cell_enabled()
        ):
            _deny("TEMPLATE_FACTS_SETTINGS_MISMATCH")
        inspect_integrated_template(source_bytes, view)
        return _compile_observed_source(
            source_bytes, view=view, settings_profile=settings_profile, docx_profile=PROFILE_VERSION
        )
    except TemplateFactsError:
        raise
    except Exception:
        # Installation diagnostics expose bounded codes, not source paths/text.
        raise TemplateFactsError("TEMPLATE_FACTS_COMPILATION_FAILED") from None
