"""Independent annotations for one evaluator. No inferred labels or scores."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .indicators import IndicatorCode
from .schemas import Identifier


class ScopedEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    session_id: Identifier
    thesis_id: Identifier


# E4, PDF p. 93 (C2), p. 146. N4 records repetition, never independent credit.
Contribution = Literal["N1", "N2", "N3", "N4", "N5"]


class ContributionAnnotation(ScopedEvidence):
    """One segment of the original answer, using Python [start:end] code points."""

    turn_index: int
    start: Annotated[int, Field(ge=0)]
    end: int
    label: Contribution
    ai_turn_indices: tuple[int, ...] = ()
    indicators: tuple[IndicatorCode, ...] = ()

    @model_validator(mode="after")
    def nonempty_span(self):
        if self.end <= self.start:
            raise ValueError("Expected a nonempty answer segment")
        return self


# E5, PDF pp. 94–95, 147. None means pending, outside the rubric vocabulary.
EvidenceStatus = Literal["E5.1", "E5.2", "E5.3", "E5.4"]


class IndicatorEvidence(ScopedEvidence):
    """One supplied session-level observation per indicator, with optional citations."""

    indicator: IndicatorCode
    status: EvidenceStatus | None = None
    turn_indices: tuple[int, ...] = ()
    chunk_ids: tuple[Identifier, ...] = ()

    @model_validator(mode="after")
    def check_verification_scope(self):
        if self.status == "E5.2" and self.indicator not in {"D1.1", "D3.4", "D5.4"}:
            raise ValueError("E5.2 applies only to D1.1, D3.4 or D5.4 (PDF p. 94)")
        return self
