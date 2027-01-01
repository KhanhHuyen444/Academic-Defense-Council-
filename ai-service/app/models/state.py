import math
import re
from typing import List, Literal, Optional
from pydantic import BaseModel, Field, field_validator

ConditionType = Literal["A", "B", "C"]
AgentRole = Literal["RESEARCH_AGENT", "METHOD_AGENT", "CRITICAL_REVIEWER"]
StrategyType = Literal["OPENING", "CLARIFY", "PROBE", "MOVE_ON"]

# Nhãn phân loại câu trả lời nội bộ (không tự ý đưa thành enum công khai trong API Contract)
InternalAnswerLabel = Literal[
    "ADEQUATE",
    "PARTIAL",
    "VAGUE",
    "EVASIVE",
    "CONTRADICTORY",
]

UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)
NIL_UUID = "00000000-0000-0000-0000-000000000000"


def validate_non_nil_uuid(value: str, field_name: str = "id") -> str:
    if not isinstance(value, str) or not UUID_RE.match(value) or value.lower() == NIL_UUID:
        raise ValueError(f"{field_name} phải là UUID hợp lệ khác nil")
    return value.lower()


class DomainContext(BaseModel):
    thesis_id: str
    field: str
    topic: str
    technologies: List[str] = Field(default_factory=list)
    methodology: str = ""
    key_objectives: List[str] = Field(default_factory=list)
    summary: str = ""

    @field_validator("thesis_id")
    @classmethod
    def _check_thesis_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "thesis_id")


class RetrievedChunk(BaseModel):
    chunk_id: str
    page_number: int = Field(ge=1)
    content: str = Field(min_length=1)
    score: float

    @field_validator("chunk_id")
    @classmethod
    def _check_chunk_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "chunk_id")

    @field_validator("score")
    @classmethod
    def _check_score(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("score phải là số hữu hạn")
        return value


class RetrievalPayload(BaseModel):
    thesis_id: str
    chunks: List[RetrievedChunk] = Field(default_factory=list)

    @field_validator("thesis_id")
    @classmethod
    def _check_thesis_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "thesis_id")


class EvidenceChunk(BaseModel):
    chunk_id: str
    page_number: int = Field(ge=1)
    snippet: str = Field(min_length=1)

    @field_validator("chunk_id")
    @classmethod
    def _check_chunk_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "chunk_id")

    @field_validator("snippet")
    @classmethod
    def _check_snippet(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("snippet không được rỗng")
        return value.strip()


class LLMQuestionOutput(BaseModel):
    raw_ai_question: str = Field(min_length=1)
    evidence_chunks: List[EvidenceChunk] = Field(default_factory=list)

    @field_validator("raw_ai_question")
    @classmethod
    def _check_question(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("raw_ai_question không được rỗng")
        return cleaned


class AnswerClassificationOutput(BaseModel):
    classification: InternalAnswerLabel
    rationale: str = Field(min_length=1)
    missing_aspects: List[str] = Field(default_factory=list)
    probe_opportunities: List[str] = Field(default_factory=list)
    contradiction_detected: bool = False

    @field_validator("rationale")
    @classmethod
    def _check_rationale(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("rationale không được rỗng")
        return cleaned


LLMPhase = Literal["QUESTION_GENERATION", "ANSWER_CLASSIFICATION", "ASSESSMENT_EVALUATION"]


class TechnicalLogRecord(BaseModel):
    call_id: str
    model_name: str
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    provider: Optional[str] = Field(default=None, exclude=True)
    total_tokens: Optional[int] = Field(default=None, exclude=True)
    prompt_version: Optional[str] = Field(default=None, exclude=True)
    rubric_version: Optional[str] = Field(default=None, exclude=True)
    latency_ms: int = Field(ge=0)
    phase: LLMPhase
    attempt: int = Field(ge=1)
    status: Literal["SUCCESS", "FAILED"]
    error_code: Optional[str] = None
    agent_role: Optional[AgentRole] = None
    strategy: Optional[StrategyType] = None


class TurnRecord(BaseModel):
    turn_id: str
    turn_index: int
    agent_role: AgentRole
    strategy: StrategyType
    raw_ai_question: str
    student_answer: Optional[str] = None
    evidence_chunks: List[EvidenceChunk] = Field(default_factory=list)


class SharedState(BaseModel):
    session_id: str
    thesis_id: str
    condition: ConditionType = "C"
    turn_index: int = 0
    current_topic: str = "research_problem"
    current_agent: AgentRole = "RESEARCH_AGENT"
    followups_on_current_topic: int = 0
    max_followups_per_topic: int = 3
    covered_topics: List[str] = Field(default_factory=list)
    asked_topics: List[str] = Field(default_factory=list)
    resolved_topics: List[str] = Field(default_factory=list)
    unresolved_issues: List[str] = Field(default_factory=list)
    history: List[TurnRecord] = Field(default_factory=list)
    domain_context: Optional[DomainContext] = None
    last_retrieved_chunks: List[RetrievedChunk] = Field(default_factory=list)
    last_retrieval_query: Optional[str] = None
