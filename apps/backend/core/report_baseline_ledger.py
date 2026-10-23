"""Pure dynamic baseline observations; excludes static and owned report content."""

from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID

from core.report_presentation import CaptureSpec, ParagraphSpec, SymbolicAnchor, TableSpec
from core.report_template_facts import PROTOTYPE_KEYS, dump_template_facts


class BaselineLedgerError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class BaselineParagraph:
    operation_index: int
    row_index: int | None
    column_index: int | None
    display_bytes: bytes


@dataclass(frozen=True, slots=True)
class BaselineCapture:
    operation_index: int
    kind: str
    asset_kind: str | None
    asset_id: str | None
    target_operation_index: int | None


@dataclass(frozen=True, slots=True)
class BaselineLedger:
    facts_digest: str
    paragraphs: tuple[BaselineParagraph, ...]
    captures: tuple[BaselineCapture, ...]
    paragraph_count: int
    display_byte_length: int


def measure_baseline(operations, facts):
    """Measure the dynamic baseline only. This grants no template or source rights."""
    digest = sha256(dump_template_facts(facts)).hexdigest()
    if type(operations) is not tuple or len(operations) > 20000:
        raise BaselineLedgerError("BASELINE_OPERATIONS_INVALID")
    prototypes = {item.key: item.columns for item in facts.prototypes}
    paragraphs, captures = [], []
    total = 0
    counters = [0, 0, 0]
    last = None

    def fail():
        raise BaselineLedgerError("BASELINE_INVALID")

    def add(text, index, row=None, column=None):
        nonlocal total
        if text is None:
            text = ""
        if type(text) is not str:
            fail()
        if len(text) > 131072 or len(paragraphs) >= 10000:
            raise BaselineLedgerError("BASELINE_LIMIT")
        if any(
            (ord(c) < 32 and c not in "\t\r\n")
            or 0xD800 <= ord(c) <= 0xDFFF
            or ord(c) in (0xFFFE, 0xFFFF)
            for c in text
        ):
            fail()
        size = len(text.encode("utf-8"))
        if size > 131072 or total + size > 4194304:
            raise BaselineLedgerError("BASELINE_LIMIT")
        total += size
        paragraphs.append(
            BaselineParagraph(index, row, column, text.replace("\r", "\n").encode("utf-8"))
        )

    for index, operation in enumerate(operations):
        if type(operation) is ParagraphSpec:
            if (
                type(operation.kind) is not str
                or operation.kind not in ("heading", "body", "blank", "list")
                or type(operation.text) is not str
                or type(operation.level) is not int
            ):
                fail()
            text = operation.text
            if operation.kind == "heading":
                if operation.level not in (1, 2, 3) or operation.num_id is not None:
                    fail()
                if facts.numbering.heading_mode == "literal-fallback":
                    level = operation.level
                    counters[level - 1] += 1
                    counters[level:] = [0] * (3 - level)
                    if len(text) > 131072:
                        raise BaselineLedgerError("BASELINE_LIMIT")
                    text = ".".join(str(n) for n in counters[:level] if n > 0) + ". " + text
            elif operation.kind == "list":
                if (
                    type(operation.num_id) is not int
                    or operation.num_id < 0
                    or not 0 <= operation.level <= 8
                ):
                    fail()
            elif operation.level != 0 or operation.num_id is not None:
                fail()
            if operation.kind == "blank" and text:
                fail()
            add(text, index)
            last = None if operation.kind == "blank" else index
        elif type(operation) is TableSpec:
            if (
                type(operation.headers) is not tuple
                or not operation.headers
                or len(operation.headers) > 10000
                or any(type(h) is not str for h in operation.headers)
                or type(operation.rows) is not tuple
                or len(operation.rows) > 10000
            ):
                fail()
            columns = len(operation.headers)
            key = operation.prototype_key
            if key is not None and (type(key) is not str or key not in PROTOTYPE_KEYS):
                fail()
            if key in prototypes and prototypes[key] != columns:
                fail()
            if (len(operation.rows) + 1) * columns + len(paragraphs) > 10000:
                raise BaselineLedgerError("BASELINE_LIMIT")
            if (
                type(operation.center_all) is not bool
                or type(operation.left_align_columns) is not frozenset
                or any(
                    type(c) is not int or not 0 <= c < columns for c in operation.left_align_columns
                )
            ):
                fail()
            widths = operation.column_widths_mm
            if widths is not None and (
                type(widths) is not tuple
                or len(widths) != columns
                or any(type(w) is not int or w <= 0 for w in widths)
            ):
                fail()
            for row_index, row in enumerate((operation.headers,) + operation.rows):
                if type(row) is not tuple or len(row) != columns:
                    fail()
                for column, text in enumerate(row):
                    add(text, index, row_index, column)
            last = index
        elif type(operation) is CaptureSpec:
            anchor = operation.anchor
            if (
                type(anchor) is not SymbolicAnchor
                or type(anchor.kind) is not str
                or anchor.kind not in ("asset_placeholder", "group_end", "ioc_end")
            ):
                fail()
            if anchor.kind == "ioc_end":
                if anchor.asset_kind is not None or anchor.asset_id is not None:
                    fail()
            else:
                if type(anchor.asset_kind) is not str or anchor.asset_kind not in (
                    "server",
                    "client",
                ):
                    fail()
                if anchor.kind == "asset_placeholder":
                    if type(anchor.asset_id) is not str or len(anchor.asset_id) != 36:
                        fail()
                    try:
                        if str(UUID(anchor.asset_id)) != anchor.asset_id:
                            fail()
                    except ValueError:
                        fail()
                elif anchor.asset_id is not None:
                    fail()
            captures.append(
                BaselineCapture(index, anchor.kind, anchor.asset_kind, anchor.asset_id, last)
            )
        else:
            fail()
    return BaselineLedger(digest, tuple(paragraphs), tuple(captures), len(paragraphs), total)
