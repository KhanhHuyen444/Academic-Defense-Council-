"""Rubric 3 pp. 91, 94, 148, 152. Supplied thesis verification, no retrieval."""

from dataclasses import dataclass
from typing import Literal

from pydantic import Field, field_validator

from .annotations import ScopedEvidence
from .evidence import EvidencePackage
from .observations import TextSpan
from .schemas import Identifier


class ThesisCheck(ScopedEvidence):
    """One attributed statement. Checked excerpts document scope, not proof of absence."""

    statement: TextSpan
    claimed_in_thesis: bool | None
    outcome: Literal["unchecked", "missing_source", "incomplete", "outside_scope",
                     "found", "contradiction", "not_found"]
    checked_chunks: tuple[Identifier, ...] = ()
    scope: str | None = None
    scope_verified: bool | None = None
    reason: str = Field(min_length=1)

    @field_validator("reason")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("Missing verification reason")
        return value


@dataclass(frozen=True)
class FlagReview:
    check: ThesisCheck
    proposed_flag: Literal["F-NF"] | None
    disposition: str


def review_flags(package: EvidencePackage, checks: tuple[ThesisCheck, ...], *,
                 preview_v1: bool = False) -> tuple[FlagReview, ...]:
    """No score effects. A missing review inventory is handled by the caller."""
    chunks = {c.chunk_id for c in package.e3 or ()}
    seen = set()
    results = []
    for check in checks:
        if (check.session_id, check.thesis_id) != (package.session_id, package.thesis_id):
            raise ValueError("Thesis check outside session")
        span = check.statement
        turn = package.e1.get_turn(span.turn_index)
        key = span.turn_index, span.start, span.end
        if (span.field != "answer" or span.end > len(turn.answer)
                or not turn.answer[span.start:span.end].strip() or key in seen):
            raise ValueError("Invalid or duplicate statement")
        seen.add(key)
        if span.references_e4 and not any(
                (a.turn_index, a.start, a.end) == key for a in package.e4 or ()):
            raise ValueError("Unknown E4 statement")
        if not set(check.checked_chunks) <= chunks:
            raise ValueError("Unknown checked chunk")
        proposed = None
        if check.claimed_in_thesis is False:
            state = "not_attributed_to_thesis"
        elif check.claimed_in_thesis is None:
            state = "attribution_unknown"
        elif check.outcome in ("unchecked", "missing_source", "incomplete", "outside_scope"):
            state = check.outcome
        elif not check.checked_chunks:
            state = "missing_source"
        elif check.outcome != "not_found":
            state = check.outcome
        elif not check.scope_verified or not (check.scope or "").strip():
            state = "scope_unconfirmed"
        elif preview_v1 is not True:
            state = "preview_disabled"
        else:
            proposed = "F-NF"
            state = "lecturer_review"
        results.append(FlagReview(check, proposed, state))
    return tuple(results)
