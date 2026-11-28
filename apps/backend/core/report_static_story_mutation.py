"""Pure static-story token/footer simulation, not a complete report budget.

Facts and caller strings are observations. No XML, filesystem, DOCX, dates,
actor, source authorization or catalog decisions are performed here. Generated
business sections, cover fallback and TOC assembly are separate future stages.
"""

from __future__ import annotations

from dataclasses import dataclass

from core.report_template_facts import DisplayAtom, TemplateFacts, dump_template_facts
from core.report_text_mutation import (
    TEXT_MUTATION_RULES,
    TextMutationLimitError,
    footer_total_candidate,
    ordered_token_replace,
)

STATIC_STORY_MUTATION = "legacy-static-story-token-footer-v1"
MAX_STATIC_PARAGRAPH_BYTES = 131_072
MAX_STATIC_DISPLAY_BYTES = 4_194_304


class StaticStoryMutationError(ValueError):
    def __init__(self, code="STATIC_STORY_MUTATION_INVALID"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class MutatedRun:
    run_id: str
    read_text: str
    display_atoms: tuple[DisplayAtom, ...]


@dataclass(frozen=True, slots=True)
class MutatedParagraph:
    paragraph_id: str
    part_name: str
    direct_runs: tuple[MutatedRun, ...]
    display_atoms: tuple[DisplayAtom, ...]
    display_bytes: bytes


@dataclass(frozen=True, slots=True)
class StaticStoryMutation:
    version: str
    text_rules: str
    paragraphs: tuple[MutatedParagraph, ...]
    tokens_replaced: bool
    footer_totals_replaced: int
    paragraph_count: int
    display_byte_length: int


def _written_run(run_id, text):
    # python-docx Run.text setter emits a tab node per tab and a break node
    # per CR or LF. Its subsequent getter therefore normalizes each to LF;
    # CRLF deliberately becomes two breaks. This is dependency-qualified,
    # independently tested behavior, not a claim that XML was interpreted.
    atoms = []
    pending = []
    for character in text:
        if character in "\t\n\r":
            if pending:
                atoms.append(DisplayAtom("text", "".join(pending), run_id))
                pending.clear()
            atoms.append(
                DisplayAtom("tab", "\t", run_id)
                if character == "\t"
                else DisplayAtom("break", "\n", run_id)
            )
        else:
            pending.append(character)
    if pending:
        atoms.append(DisplayAtom("text", "".join(pending), run_id))
    return MutatedRun(run_id, text.replace("\r", "\n"), tuple(atoms))


def mutate_static_stories(facts, ordered_pairs, *, replace_tokens=True, replace_footer_totals=True):
    """Simulate the writer's static mutations against strictly reloaded facts.

    The two stage switches exist for independent writer parity qualification.
    They are observations, not configurable report/admission policy.
    """
    try:
        if (
            type(facts) is not TemplateFacts
            or type(ordered_pairs) is not tuple
            or len(ordered_pairs) > 128
            or type(replace_tokens) is not bool
            or type(replace_footer_totals) is not bool
        ):
            raise StaticStoryMutationError()
        # The serializer whole-field reloads nested dataclasses and topology.
        dump_template_facts(facts)
        for pair in ordered_pairs:
            if type(pair) is not tuple or len(pair) != 2:
                raise StaticStoryMutationError()
            for text in pair:
                if (
                    type(text) is not str
                    or len(text.encode("utf-8")) > 65_536
                    or any(
                        ord(c) < 32
                        and c not in "\t\n\r"
                        or 0xD800 <= ord(c) <= 0xDFFF
                        or ord(c) in (0xFFFE, 0xFFFF)
                        for c in text
                    )
                ):
                    raise StaticStoryMutationError()
        if len(facts.paragraphs) > 10_000:
            raise StaticStoryMutationError("STATIC_STORY_OUTPUT_LIMIT")
        sizes = {}
        total_size = 0
        for paragraph in facts.paragraphs:
            size = sum(len(atom.text.encode("utf-8")) for atom in paragraph.display_atoms)
            total_size += size
            if size > MAX_STATIC_PARAGRAPH_BYTES or total_size > MAX_STATIC_DISPLAY_BYTES:
                raise StaticStoryMutationError("STATIC_STORY_OUTPUT_LIMIT")
            sizes[paragraph.paragraph_id] = size
        states = {}
        for paragraph in facts.paragraphs:
            events, runs = [], {}
            original_atoms = {run.run_id: [] for run in paragraph.direct_runs}
            for atom in paragraph.display_atoms:
                if atom.direct_run_id is not None:
                    original_atoms[atom.direct_run_id].append(atom)
            cursor = 0
            for run in paragraph.direct_runs:
                events.extend(paragraph.display_atoms[cursor : run.atom_start])
                events.append(run.run_id)
                atoms = tuple(original_atoms[run.run_id])
                runs[run.run_id] = MutatedRun(run.run_id, run.read_text, atoms)
                cursor = run.atom_start + len(atoms)
            events.extend(paragraph.display_atoms[cursor:])
            states[paragraph.paragraph_id] = (paragraph, tuple(events), runs)
        changed = False
        if replace_tokens:
            for identity in facts.token_paragraph_visits:
                paragraph, _, runs = states[identity]
                if not paragraph.direct_runs:
                    continue
                combined = "".join(runs[run.run_id].read_text for run in paragraph.direct_runs)
                updated = ordered_token_replace(
                    combined, ordered_pairs, max_output_bytes=MAX_STATIC_PARAGRAPH_BYTES
                )
                if updated != combined:
                    old_owned_size = sum(
                        len(atom.text.encode("utf-8"))
                        for run in runs.values()
                        for atom in run.display_atoms
                    )
                    new_size = sizes[identity] - old_owned_size + len(updated.encode("utf-8"))
                    next_total = total_size - sizes[identity] + new_size
                    if (
                        new_size > MAX_STATIC_PARAGRAPH_BYTES
                        or next_total > MAX_STATIC_DISPLAY_BYTES
                    ):
                        raise StaticStoryMutationError("STATIC_STORY_OUTPUT_LIMIT")
                    sizes[identity], total_size = new_size, next_total
                    changed = True
                    for index, run in enumerate(paragraph.direct_runs):
                        runs[run.run_id] = _written_run(run.run_id, updated if index == 0 else "")
        footer_count = 0
        if replace_footer_totals:
            for identity in facts.footer_paragraph_visits:
                paragraph, _, runs = states[identity]
                preceding = ""
                for run in paragraph.direct_runs:
                    value = runs[run.run_id].read_text
                    cached = footer_total_candidate(value, preceding)
                    if cached is not None:
                        old_size = sum(
                            len(atom.text.encode("utf-8"))
                            for atom in runs[run.run_id].display_atoms
                        )
                        delta = len(cached.encode("utf-8")) - old_size
                        if (
                            sizes[identity] + delta > MAX_STATIC_PARAGRAPH_BYTES
                            or total_size + delta > MAX_STATIC_DISPLAY_BYTES
                        ):
                            raise StaticStoryMutationError("STATIC_STORY_OUTPUT_LIMIT")
                        sizes[identity] += delta
                        total_size += delta
                        runs[run.run_id] = MutatedRun(
                            run.run_id, cached, (DisplayAtom("text", cached, run.run_id),)
                        )
                        footer_count += 1
                    preceding += value
        result, total = [], 0
        for paragraph, events, runs in states.values():
            atoms = tuple(
                atom
                for event in events
                for atom in (runs[event].display_atoms if type(event) is str else (event,))
            )
            display = "".join(atom.text for atom in atoms).encode("utf-8")
            total += len(display)
            if len(display) > MAX_STATIC_PARAGRAPH_BYTES or total > MAX_STATIC_DISPLAY_BYTES:
                raise StaticStoryMutationError("STATIC_STORY_OUTPUT_LIMIT")
            result.append(
                MutatedParagraph(
                    paragraph.paragraph_id,
                    paragraph.part_name,
                    tuple(runs[run.run_id] for run in paragraph.direct_runs),
                    atoms,
                    display,
                )
            )
        return StaticStoryMutation(
            STATIC_STORY_MUTATION,
            TEXT_MUTATION_RULES,
            tuple(result),
            changed,
            footer_count,
            len(result),
            total,
        )
    except StaticStoryMutationError:
        raise
    except TextMutationLimitError:
        raise StaticStoryMutationError("STATIC_STORY_OUTPUT_LIMIT") from None
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError, UnicodeError):
        raise StaticStoryMutationError() from None
