"""Public payloads for API_CONTRACT §4.5. No scoring or database access."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.state import AgentRole


# Accept UUID strings from already-decoded JSON as well as model_validate_json.
Identifier = Annotated[UUID, Field(strict=False)]
Score = Annotated[int, Field(ge=1, le=4, strict=True)] | Literal["NE-O", "NE-V"]


class _Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class TranscriptTurn(_Payload):
    turn_index: Annotated[int, Field(ge=0)]
    agent_role: AgentRole
    question: str
    answer: str  # An empty answer alone cannot explain why the turn ended.


class AssessmentRequest(_Payload):
    session_id: Identifier
    thesis_id: Identifier
    transcript: list[TranscriptTurn]

    @field_validator("session_id", "thesis_id")
    @classmethod
    def non_nil_ids(cls, value: UUID) -> UUID:
        if value.int == 0:
            raise ValueError("UUID must not be nil")
        return value

    @field_validator("transcript")
    @classmethod
    def unique_turns(cls, turns: list[TranscriptTurn]) -> list[TranscriptTurn]:
        if len({turn.turn_index for turn in turns}) != len(turns):
            raise ValueError("Duplicate turn_index in transcript")
        return turns


class DimensionEvaluation(_Payload):
    score: Score
    evidence_turns: list[int]
    rationale: str

    @field_validator("rationale")
    @classmethod
    def nonblank_rationale(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A rationale must contain text")
        return value


class Dimensions(_Payload):
    D1: DimensionEvaluation
    D2: DimensionEvaluation
    D3: DimensionEvaluation
    D4: DimensionEvaluation
    D5: DimensionEvaluation


class AssessmentResponse(_Payload):
    session_id: Identifier
    scorer_type: Literal["AI_PRE_HITL"]
    dimensions: Dimensions
    overall_feedback: str

    @field_validator("overall_feedback")
    @classmethod
    def nonblank_feedback(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Overall feedback must contain text")
        return value
