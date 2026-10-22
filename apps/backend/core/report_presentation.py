"""Internal paragraph, table and symbolic capture emission for the DOCX writer.

These frozen containers preserve existing literal cell values without coercion
or text-policy changes. They are not public input validators, prepared-report
budget observations, template capabilities, or authorization decisions.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Literal


@dataclass(frozen=True, slots=True)
class TableSpec:
    headers: tuple[str, ...]
    rows: tuple[tuple[Any, ...], ...]
    prototype_key: str | None
    column_widths_mm: tuple[int, ...] | None
    center_all: bool = False
    left_align_columns: frozenset[int] = frozenset()


@dataclass(frozen=True, slots=True)
class ParagraphSpec:
    kind: Literal["heading", "body", "blank", "list"]
    text: str
    level: int = 0
    num_id: int | None = None


@dataclass(frozen=True, slots=True)
class SymbolicAnchor:
    kind: Literal["asset_placeholder", "group_end", "ioc_end"]
    asset_kind: str | None = None
    asset_id: Any | None = None


@dataclass(frozen=True, slots=True)
class CaptureSpec:
    anchor: SymbolicAnchor


PresentationOperation = ParagraphSpec | TableSpec | CaptureSpec


class ReportPresentation:
    """Explicit internal emission sink; contains no document, XML, IO or rights.

    Values retain historical shallow semantics. The resulting tuple is not yet
    a deeply sealed source snapshot or a complete physical package budget.
    """

    def __init__(self, *, check_cancelled: Callable[[], None] | None = None) -> None:
        self._operations: list[PresentationOperation] = []
        self._check_cancelled = check_cancelled
        self.checkpoint()

    def checkpoint(self) -> None:
        # A trusted caller may stop pure preparation without recording progress
        # or incrementing the real writer's row tracker a second time.
        if self._check_cancelled is not None:
            self._check_cancelled()

    def heading(self, text: str, *, level: int) -> None:
        self.checkpoint()
        self._operations.append(ParagraphSpec("heading", text, level=level))

    def body(self, text: str) -> None:
        self.checkpoint()
        self._operations.append(ParagraphSpec("body", text))

    def blank(self) -> None:
        self.checkpoint()
        self._operations.append(ParagraphSpec("blank", ""))

    def list_item(self, text: str, *, num_id: int, level: int = 0) -> None:
        self.checkpoint()
        self._operations.append(ParagraphSpec("list", text, level=level, num_id=num_id))

    def table(self, spec: TableSpec) -> None:
        self.checkpoint()
        self._operations.append(spec)

    def capture(self, anchor: SymbolicAnchor) -> None:
        self.checkpoint()
        self._operations.append(CaptureSpec(anchor))

    def finish(self) -> tuple[PresentationOperation, ...]:
        return tuple(self._operations)
