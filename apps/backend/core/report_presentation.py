"""Internal table emission records shared with the existing DOCX writer.

These frozen containers preserve existing literal cell values without coercion
or text-policy changes. They are not public input validators, prepared-report
budget observations, template capabilities, or authorization decisions.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class TableSpec:
    headers: tuple[str, ...]
    rows: tuple[tuple[Any, ...], ...]
    prototype_key: str | None
    column_widths_mm: tuple[int, ...] | None
    center_all: bool = False
    left_align_columns: frozenset[int] = frozenset()
