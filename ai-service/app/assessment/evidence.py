"""Internal Rubric 3 evidence, PDF pp. 89–95, 146–147. No I/O or scoring."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .annotations import ContributionAnnotation, IndicatorEvidence, ScopedEvidence
from .indicators import IndicatorCode
from .schemas import AssessmentRequest, Identifier, TranscriptTurn


class EvidenceTurn(TranscriptTurn, frozen=True):
    """One API question/answer pair, retaining its original index and text."""


class TranscriptEvidence(ScopedEvidence):
    turns: tuple[EvidenceTurn, ...]

    @classmethod
    def from_request(cls, request: AssessmentRequest) -> "TranscriptEvidence":
        return cls(
            session_id=request.session_id,
            thesis_id=request.thesis_id,
            turns=tuple(EvidenceTurn(**turn.model_dump()) for turn in request.transcript),
        )

    @model_validator(mode="after")
    def unique_indices(self):
        if len({turn.turn_index for turn in self.turns}) != len(self.turns):
            raise ValueError("Duplicate turn_index in E1")
        return self

    def get_turn(self, turn_index: int) -> EvidenceTurn:
        if type(turn_index) is int:
            for turn in self.turns:
                if turn.turn_index == turn_index:
                    return turn
        raise ValueError(f"Unknown E1 turn_index: {turn_index}")


# E2 vocabulary from PDF p. 89. No mapping from strategy or agent_role.
AIAction = Literal[
    "Câu hỏi mở", "Hỏi sâu", "Làm rõ", "Chất vấn", "Chuyển vấn đề",
    "Cung cấp hoặc gợi ý nội dung",
]


class AIActionEvidence(ScopedEvidence):
    turn_index: int
    actions: tuple[AIAction, ...]  # Empty only when explicitly supplied.


class ThesisEvidence(ScopedEvidence):
    """One session-bound excerpt from retrieval (§4.2), not a new RAG DTO."""

    chunk_id: Identifier
    content: str = Field(min_length=1)
    page_number: int | None = Field(default=None, ge=1)
    turn_indices: tuple[int, ...] = ()
    indicators: tuple[IndicatorCode, ...] = ()


class StoredChunk(BaseModel):
    """Read-only source projection for comparing cited document chunks."""
    model_config = ConfigDict(frozen=True, strict=True, extra="forbid")
    thesis_id: UUID
    chunk_id: UUID
    page_number: int = Field(ge=1)
    content: str = Field(min_length=1)


class EvidencePackage(ScopedEvidence):
    """One evaluator's snapshot. None = not supplied, () = explicitly empty.

    Consistency does not imply completeness, veracity or eligibility for scoring.
    """

    e1: TranscriptEvidence
    e2: tuple[AIActionEvidence, ...] | None = None
    e3: tuple[ThesisEvidence, ...] | None = None
    e4: tuple[ContributionAnnotation, ...] | None = None
    e5: tuple[IndicatorEvidence, ...] | None = None

    @model_validator(mode="after")
    def check_references(self):
        for layer in ((self.e1,), self.e2, self.e3, self.e4, self.e5):
            for item in layer or ():
                if item.session_id != self.session_id or item.thesis_id != self.thesis_id:
                    raise ValueError("Evidence session_id or thesis_id mismatch")

        actions = set()
        for item in self.e2 or ():
            self.e1.get_turn(item.turn_index)
            if item.turn_index in actions:
                raise ValueError("Group E2 actions by turn_index")
            actions.add(item.turn_index)

        chunks = {}
        for source in self.e3 or ():
            for index in source.turn_indices:
                self.e1.get_turn(index)
            identity = (source.content, source.page_number)
            if chunks.setdefault(source.chunk_id, identity) != identity:
                raise ValueError("Conflicting E3 content or page for chunk_id")

        segments = {}
        for note in self.e4 or ():
            answer = self.e1.get_turn(note.turn_index).answer
            if note.end > len(answer):
                raise ValueError("E4 segment exceeds original answer")
            span = (note.turn_index, note.start, note.end)
            if segments.setdefault(span, note.label) != note.label:
                raise ValueError("Conflicting E4 labels for the same segment")
            for index in note.ai_turn_indices:
                self.e1.get_turn(index)

        seen = set()
        for observation in self.e5 or ():
            if observation.indicator in seen:
                raise ValueError("Duplicate E5 session indicator")
            seen.add(observation.indicator)
            for index in observation.turn_indices:
                self.e1.get_turn(index)
            for chunk_id in observation.chunk_ids:
                if chunk_id not in chunks:
                    raise ValueError(f"Unknown E3 chunk_id: {chunk_id}")
        return self
