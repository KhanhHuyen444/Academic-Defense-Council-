"""Untrusted semantic proposals for Rubric 3 (pp. 89–97, 141–152).

Only structural checks. The application owns the rubric version, scope matching,
source verification, scoring, approval and publication. No provider dependency.
"""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field,
    WithJsonSchema, model_validator,
)

from .anchors import ANCHORS
from .annotations import Contribution, EvidenceStatus
from .indicators import INDICATORS, IndicatorCode
from .observations import TextSpan
from .schemas import Identifier


def _nonblank(value: str) -> str:
    if not value.strip():
        raise ValueError("Expected nonblank text")
    return value


def _uuid_input(value):
    if not isinstance(value, (str, UUID)):
        raise ValueError("Expected UUID text or UUID object")
    return value


Text = Annotated[str, Field(min_length=1), AfterValidator(_nonblank)]
Reference = Annotated[Identifier, BeforeValidator(_uuid_input)]
# Existing IndicatorCode validates membership but does not export an enum.
Code = Annotated[IndicatorCode, WithJsonSchema({"type": "string", "enum": list(INDICATORS)})]
Judgment = Literal["met", "not_met", "unknown", "conflict"]
Gap = Literal["missing_e2", "missing_e3", "missing_d1_catalog", "conflict", "unknown_condition"]


def _condition_pairs():
    # Only numbered predicates accept external findings. Independence, missed
    # extensions and other derived terms are owned by scoring._conditions.
    pairs = {(f"{dimension}.{term[0]}", term)
             for dimension, anchors in ANCHORS.items() for anchor in anchors
             for branch in anchor.alternatives for term in branch if term[0].isdigit()}
    # These two input predicates are consumed separately by scoring._conditions.
    pairs.update({("D5.3", "3.proposes_alternative"), ("D5.4", "4.positions_work")})
    return frozenset(pairs)


CONDITIONS = _condition_pairs()
Condition = Annotated[str, WithJsonSchema(
    {"type": "string", "enum": sorted({term for _, term in CONDITIONS})}
)]


class AnswerSpan(TextSpan):
    field: Literal["answer"]


class QuestionSpan(TextSpan):
    field: Literal["question"]


class Proposal(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class AnnotationProposal(Proposal):
    segment: AnswerSpan
    label: Contribution | None
    indicators: list[Code] = Field(min_length=1)
    ai_spans: list[QuestionSpan] | None
    new_part: AnswerSpan | None
    reason: Text

    @model_validator(mode="after")
    def check_parts(self):
        if self.label in ("N4", "N5") and not self.ai_spans:
            raise ValueError("Repetition or new content requires cited AI content")
        if self.label == "N5" and self.new_part is None:
            raise ValueError("Identify the new part of an N5 segment")
        if self.label == "N4" and self.new_part is not None:
            raise ValueError("A repetition cannot also claim a new part")
        part = self.new_part
        if part and (part.turn_index != self.segment.turn_index
                     or part.start < self.segment.start or part.end > self.segment.end):
            raise ValueError("New part outside the proposed answer segment")
        return self


class ObservationProposal(Proposal):
    indicator: Code
    instance_key: Text
    turn_indices: list[int] = Field(min_length=1)
    spans: list[TextSpan]
    action_turns: list[int] | None
    chunk_ids: list[Reference] | None
    opportunity: Literal["present", "absent", "unknown", "conflict"]
    opportunity_reason: Text
    status: EvidenceStatus | None
    rationale: Text

    @model_validator(mode="after")
    def check_structure(self):
        if len(set(self.turn_indices)) != len(self.turn_indices):
            raise ValueError("Repeated turn in instance")
        if any(s.turn_index not in self.turn_indices for s in self.spans):
            raise ValueError("Span outside the declared instance")
        if not set(self.action_turns or ()).issubset(self.turn_indices):
            raise ValueError("Action outside the declared instance")
        if self.status is not None:
            expected = "absent" if self.status == "E5.1" else "present"
            if self.opportunity != expected:
                raise ValueError("E5 inconsistent with declared opportunity")
            if self.status == "E5.2" and self.indicator not in ("D1.1", "D3.4", "D5.4"):
                raise ValueError("E5.2 outside verification scope")
        return self


class FindingProposal(Proposal):
    indicator: Code
    condition: Condition
    judgment: Judgment
    instance_keys: list[Text] = Field(min_length=1)
    reason: Text

    @model_validator(mode="after")
    def check_condition(self):
        if (self.indicator, self.condition) not in CONDITIONS:
            raise ValueError("Unknown condition for this indicator")
        if len(set(self.instance_keys)) != len(self.instance_keys):
            raise ValueError("Repeated finding citation")
        return self


class ReviewProposal(Proposal):
    indicator: Code
    instance_key: Text
    segment: AnswerSpan
    role: Text
    focal: bool | None
    ai_named_focus: bool | None
    ai_spans: list[QuestionSpan] | None
    student_addition: AnswerSpan | None
    reason: Text

    @model_validator(mode="after")
    def check_attribution(self):
        if self.ai_named_focus and not self.ai_spans:
            raise ValueError("Cite the prompt that named the focus")
        return self


class VerificationCandidate(Proposal):
    statement: AnswerSpan
    attributed_content: Text
    chunk_ids: list[Reference] | None
    reason: Text


class SemanticAnalysis(Proposal):
    """Required nullable inventories: null = not supplied, [] = reported empty.

    'complete' describes the sender's report only. All proposed references and
    claims must still be checked against the application snapshot in 2.4C.
    """

    session_id: Reference
    thesis_id: Reference
    analysis_status: Literal["complete", "partial"]
    gaps: list[Gap]
    observations: list[ObservationProposal] | None
    annotations: list[AnnotationProposal] | None
    findings: list[FindingProposal] | None
    reviews: list[ReviewProposal] | None
    verification_candidates: list[VerificationCandidate] | None

    @model_validator(mode="after")
    def check_report(self):
        inventories = (self.observations, self.annotations, self.findings,
                       self.reviews, self.verification_candidates)
        if self.analysis_status == "complete" and (
                self.gaps or any(rows is None for rows in inventories)
                or any(o.status is None for o in self.observations or ())
                or any(a.label is None for a in self.annotations or ())
                or any(f.judgment in ("unknown", "conflict") for f in self.findings or ())):
            raise ValueError("Unresolved or missing data requires partial analysis")
        keys = [(o.indicator, o.instance_key) for o in self.observations or ()]
        if len(keys) != len(set(keys)):
            raise ValueError("Duplicate instance key within indicator")
        return self
