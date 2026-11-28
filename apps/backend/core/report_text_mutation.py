"""Shared pure textual decisions for the legacy DOCX writer and interpreter.

These helpers intentionally preserve ordered str.replace and Unicode isdigit.
They neither inspect XML nor define formatting, catalog or case permissions.
"""

from __future__ import annotations

TEXT_MUTATION_RULES = "legacy-ordered-token-and-footer-text-v1"


class TextMutationLimitError(ValueError):
    def __init__(self):
        super().__init__("STATIC_STORY_OUTPUT_LIMIT")


def ordered_token_replace(text: str, ordered_pairs, *, max_output_bytes=None) -> str:
    for token, value in ordered_pairs:
        if max_output_bytes is not None:
            # Count before allocating potentially multiplicative replacements.
            resulting_bytes = len(text.encode("utf-8")) + text.count(token) * (
                len(value.encode("utf-8")) - len(token.encode("utf-8"))
            )
            if resulting_bytes > max_output_bytes:
                raise TextMutationLimitError()
        text = text.replace(token, value)
    return text


def footer_total_candidate(value: str, preceding: str) -> str | None:
    stripped = value.strip()
    if stripped.isdigit() and preceding.rstrip().endswith("/"):
        return stripped
    return None
