from __future__ import annotations

from typing import Any, Callable, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from app.adapters.llm_adapter import (
    BaseLLMAdapter,
    LLMAuthenticationError,
    LLMConfigurationError,
    LLMError,
    LLMResponseValidationError,
    LLMTimeoutError,
    LLMTransientError,
    TechnicalLogger,
    get_llm_adapter,
)
from app.agents.citation_validator import CitationValidationError, validate_question_and_citations
from app.agents.data_loader import validate_domain_context_raw
from app.agents.orchestrator import DefenseOrchestrator, OrchestratorTurnResult
from app.agents.prompts import prepare_rag_chunks
from app.agents.rag_retriever import (
    EmptyRetrievalResultError,
    RetrievalExecutionError,
    RetrievalIntegrationError,
    RetrievalThesisMismatchError,
    RetrieverFn,
)
from app.models.state import (
    AgentRole,
    DomainContext,
    EvidenceChunk,
    InternalAnswerLabel,
    LLMQuestionOutput,
    SharedState,
    StrategyType,
    TechnicalLogRecord,
    validate_non_nil_uuid,
)

AdapterFactory = Callable[[TechnicalLogger], BaseLLMAdapter]

ASSESSMENT_MAPPING: Dict[InternalAnswerLabel, str] = {
    "ADEQUATE": "M1_ADEQUATE",
    "PARTIAL": "M2_PARTIAL",
    "VAGUE": "M3_VAGUE",
    "EVASIVE": "M4_EVASIVE",
    "CONTRADICTORY": "M5_CONTRADICTORY",
}

PublicAnswerAssessment = Literal[
    "M1_ADEQUATE",
    "M2_PARTIAL",
    "M3_VAGUE",
    "M4_EVASIVE",
    "M5_CONTRADICTORY",
]


class DefenseAPIError(RuntimeError):
    """Lỗi nghiệp vụ hoặc hạ tầng được kiểm soát ở tầng Defense API (không lộ secret/stack trace)."""

    def __init__(
        self,
        *,
        status_code: int,
        error_code: str,
        message: str,
        tech_logs: Optional[List[TechnicalLogRecord]] = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.message = message
        self.tech_logs = list(tech_logs or [])


class TechLogDTO(BaseModel):
    call_id: str
    model_name: str
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    latency_ms: int = Field(ge=0)


class DefenseStateSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal[1]
    current_turn_id: str
    state: SharedState

    @field_validator("schema_version", mode="before")
    @classmethod
    def _reject_bool_schema_version(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("schema_version phải là số nguyên 1")
        return value

    @field_validator("current_turn_id")
    @classmethod
    def _check_current_turn_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "current_turn_id")


class DefenseStartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    session_id: str
    thesis_id: str
    condition: Literal["C"] = "C"
    max_followups_per_topic: int = Field(default=3, ge=1, le=3)
    domain_context: DomainContext

    @field_validator("session_id")
    @classmethod
    def _check_session_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "session_id")

    @field_validator("thesis_id")
    @classmethod
    def _check_thesis_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "thesis_id")

    @field_validator("domain_context", mode="before")
    @classmethod
    def _check_domain_raw(cls, value: Any) -> Any:
        if isinstance(value, dict):
            return validate_domain_context_raw(value)
        return value

    @model_validator(mode="after")
    def _check_domain_matches_thesis(self) -> "DefenseStartRequest":
        if self.domain_context.thesis_id.lower() != self.thesis_id.lower():
            raise ValueError("domain_context.thesis_id không khớp thesis_id trong request")
        return self


class DefenseStartResponse(BaseModel):
    session_id: str
    turn_id: str
    turn_index: int
    agent_role: AgentRole
    strategy: StrategyType
    raw_ai_question: str
    evidence_chunks: List[EvidenceChunk]
    tech_log: TechLogDTO
    tech_logs: List[TechnicalLogRecord]
    state_snapshot: DefenseStateSnapshot


class DefenseRespondRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    session_id: str
    thesis_id: str
    turn_id: str
    student_answer: str
    input_mode: Literal["CHAT", "VOICE"] = "CHAT"
    state_snapshot: DefenseStateSnapshot

    @field_validator("session_id")
    @classmethod
    def _check_session_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "session_id")

    @field_validator("thesis_id")
    @classmethod
    def _check_thesis_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "thesis_id")

    @field_validator("turn_id")
    @classmethod
    def _check_turn_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "turn_id")

    @field_validator("student_answer")
    @classmethod
    def _check_student_answer(cls, value: str) -> str:
        if not isinstance(value, str) or not value.strip():
            raise ValueError("student_answer không được để trống")
        return value


class DefenseRespondResponse(BaseModel):
    session_id: str
    next_turn_id: str
    turn_index: int
    should_end_session: bool = False
    answer_assessment: PublicAnswerAssessment
    strategy: StrategyType
    agent_role: AgentRole
    raw_ai_question: str
    evidence_chunks: List[EvidenceChunk]
    tech_log: TechLogDTO
    tech_logs: List[TechnicalLogRecord]
    state_snapshot: DefenseStateSnapshot


def get_technical_logger() -> TechnicalLogger:
    """Tạo TechnicalLogger riêng cho mỗi API request."""
    return TechnicalLogger()


def get_adapter_factory() -> AdapterFactory:
    """Dependency tạo LLM adapter gắn với TechnicalLogger của request."""
    return lambda tlog: get_llm_adapter(technical_logger=tlog)


def get_retriever_fn() -> Optional[RetrieverFn]:
    """Dependency cung cấp retriever (None => mặc định app.rag.pipeline.retrieve_chunks)."""
    return None


def _build_tech_log_dto(result: OrchestratorTurnResult) -> TechLogDTO:
    resp = result.question_response
    return TechLogDTO(
        call_id=resp.call_id,
        model_name=resp.model_name,
        input_tokens=resp.input_tokens,
        output_tokens=resp.output_tokens,
        latency_ms=resp.latency_ms,
    )


def _validate_respond_snapshot(req: DefenseRespondRequest) -> None:
    snapshot = req.state_snapshot
    state = snapshot.state

    try:
        state_session_id = validate_non_nil_uuid(state.session_id, "state.session_id")
        state_thesis_id = validate_non_nil_uuid(state.thesis_id, "state.thesis_id")
    except ValueError as exc:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message=f"Snapshot chứa định danh không hợp lệ: {exc}",
        ) from exc

    if state.condition != "C":
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="Snapshot phải ở điều kiện phản biện C.",
        )
    if state.max_followups_per_topic < 1 or state.max_followups_per_topic > 3:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="max_followups_per_topic trong snapshot phải nằm trong khoảng 1..3.",
        )
    if state.followups_on_current_topic < 0 or state.followups_on_current_topic > state.max_followups_per_topic:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="followups_on_current_topic trong snapshot không hợp lệ.",
        )
    if state.domain_context is None:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="Snapshot thiếu domain_context.",
        )
    if state.domain_context.thesis_id.lower() != state_thesis_id:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="domain_context.thesis_id không khớp với state.thesis_id.",
        )

    if req.session_id.lower() != state_session_id or req.thesis_id.lower() != state_thesis_id:
        raise DefenseAPIError(
            status_code=400,
            error_code="STATE_ID_MISMATCH",
            message="session_id hoặc thesis_id trong request không khớp với state_snapshot.",
        )

    if not state.history:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="Snapshot phải chứa ít nhất 1 lượt hỏi trong history.",
        )
    if state.turn_index != len(state.history):
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="turn_index trong snapshot không khớp với số lượng lượt trong history.",
        )

    seen_turn_ids = set()
    for idx, turn in enumerate(state.history):
        try:
            canonical_tid = validate_non_nil_uuid(turn.turn_id, f"history[{idx}].turn_id")
        except ValueError as exc:
            raise DefenseAPIError(
                status_code=400,
                error_code="INVALID_STATE_SNAPSHOT",
                message=str(exc),
            ) from exc

        if canonical_tid in seen_turn_ids:
            raise DefenseAPIError(
                status_code=400,
                error_code="INVALID_STATE_SNAPSHOT",
                message="Phát hiện turn_id bị trùng lặp trong history của snapshot.",
            )
        seen_turn_ids.add(canonical_tid)

        if turn.turn_index != idx + 1:
            raise DefenseAPIError(
                status_code=400,
                error_code="INVALID_STATE_SNAPSHOT",
                message="Chỉ số turn_index trong history phải liên tục từ 1.",
            )

    for prev_turn in state.history[:-1]:
        if prev_turn.student_answer is None or not prev_turn.student_answer.strip():
            raise DefenseAPIError(
                status_code=400,
                error_code="INVALID_STATE_SNAPSHOT",
                message="Các lượt trước trong history đều phải có câu trả lời hợp lệ.",
            )

    latest_turn = state.history[-1]
    if latest_turn.agent_role != state.current_agent:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="current_agent trong snapshot không khớp với lượt hiện tại.",
        )

    if not state.last_retrieved_chunks or not (state.last_retrieval_query and state.last_retrieval_query.strip()):
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="Snapshot thiếu ngữ cảnh RAG (last_retrieved_chunks hoặc last_retrieval_query) của lượt hiện tại.",
        )

    try:
        sent_chunks = prepare_rag_chunks(state.last_retrieved_chunks)
        validate_question_and_citations(
            LLMQuestionOutput(
                raw_ai_question=latest_turn.raw_ai_question,
                evidence_chunks=latest_turn.evidence_chunks,
            ),
            state.last_retrieved_chunks,
            sent_chunks=sent_chunks,
        )
    except (CitationValidationError, ValidationError) as exc:
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message=f"Citation của lượt hiện tại không khớp với RAG context trong snapshot: {exc}",
        ) from exc

    if snapshot.current_turn_id.lower() != latest_turn.turn_id.lower():
        raise DefenseAPIError(
            status_code=400,
            error_code="INVALID_STATE_SNAPSHOT",
            message="current_turn_id trong snapshot không khớp lượt cuối cùng của history.",
        )

    if latest_turn.student_answer is not None:
        raise DefenseAPIError(
            status_code=409,
            error_code="TURN_ALREADY_ANSWERED",
            message="Lượt hỏi hiện tại trong snapshot đã được trả lời.",
        )

    if req.turn_id.lower() != snapshot.current_turn_id.lower():
        if req.turn_id.lower() in seen_turn_ids:
            raise DefenseAPIError(
                status_code=409,
                error_code="TURN_ALREADY_ANSWERED",
                message="turn_id được gửi đã có câu trả lời trước đó.",
            )
        raise DefenseAPIError(
            status_code=409,
            error_code="TURN_CONFLICT",
            message="turn_id trong request không khớp lượt hiện hành của state_snapshot.",
        )


def _map_execution_exception(exc: Exception, tlog: TechnicalLogger) -> DefenseAPIError:
    logs = list(tlog.records)
    if isinstance(exc, DefenseAPIError):
        return DefenseAPIError(
            status_code=exc.status_code,
            error_code=exc.error_code,
            message=exc.message,
            tech_logs=logs or exc.tech_logs,
        )
    if isinstance(exc, RetrievalThesisMismatchError):
        return DefenseAPIError(
            status_code=502,
            error_code="RAG_THESIS_MISMATCH",
            message="Dữ liệu truy xuất từ RAG không khớp thesis_id của phiên phản biện.",
            tech_logs=logs,
        )
    if isinstance(exc, EmptyRetrievalResultError):
        return DefenseAPIError(
            status_code=422,
            error_code="RAG_EMPTY_CHUNKS",
            message="Không tìm thấy đoạn trích dẫn phù hợp trong cơ sở dữ liệu vector cho luận văn này.",
            tech_logs=logs,
        )
    if isinstance(exc, (RetrievalExecutionError, RetrievalIntegrationError)):
        return DefenseAPIError(
            status_code=503,
            error_code="RAG_RETRIEVAL_UNAVAILABLE",
            message="Dịch vụ truy xuất tài liệu RAG tạm thời không khả dụng.",
            tech_logs=logs,
        )
    if isinstance(exc, LLMTimeoutError):
        return DefenseAPIError(
            status_code=504,
            error_code="LLM_TIMEOUT",
            message="Yêu cầu tới mô hình AI bị quá thời gian phản hồi.",
            tech_logs=logs,
        )
    if isinstance(exc, LLMTransientError):
        if exc.error_code == "LLM_RATE_LIMIT":
            return DefenseAPIError(
                status_code=429,
                error_code="LLM_RATE_LIMIT",
                message="Hệ thống AI đang bị giới hạn tần suất gọi, vui lòng thử lại sau.",
                tech_logs=logs,
            )
        return DefenseAPIError(
            status_code=503,
            error_code="LLM_UNAVAILABLE",
            message="Dịch vụ mô hình AI tạm thời không khả dụng.",
            tech_logs=logs,
        )
    if isinstance(exc, (LLMConfigurationError, LLMAuthenticationError)):
        return DefenseAPIError(
            status_code=503,
            error_code="LLM_PROVIDER_MISCONFIGURED",
            message="Cấu hình kết nối nhà cung cấp AI chưa hợp lệ hoặc chưa sẵn sàng.",
            tech_logs=logs,
        )
    if isinstance(exc, CitationValidationError):
        return DefenseAPIError(
            status_code=502,
            error_code="CITATION_VALIDATION_FAILED",
            message="Câu hỏi sinh ra có trích dẫn nguồn không hợp lệ.",
            tech_logs=logs,
        )
    if isinstance(exc, LLMResponseValidationError):
        return DefenseAPIError(
            status_code=502,
            error_code="INVALID_LLM_OUTPUT",
            message="Phản hồi từ mô hình AI không đúng cấu trúc JSON yêu cầu.",
            tech_logs=logs,
        )
    if isinstance(exc, LLMError):
        return DefenseAPIError(
            status_code=502,
            error_code="LLM_PROVIDER_ERROR",
            message="Lỗi xử lý từ nhà cung cấp mô hình AI.",
            tech_logs=logs,
        )
    if isinstance(exc, ValueError):
        return DefenseAPIError(
            status_code=400,
            error_code="INVALID_INPUT",
            message=str(exc),
            tech_logs=logs,
        )
    return DefenseAPIError(
        status_code=500,
        error_code="INTERNAL_ERROR",
        message="Lỗi xử lý nội bộ tại AI Service.",
        tech_logs=logs,
    )


router = APIRouter(prefix="/defense", tags=["defense"])


@router.post("/start", response_model=DefenseStartResponse)
def defense_start(
    payload: DefenseStartRequest,
    tlog: TechnicalLogger = Depends(get_technical_logger),
    adapter_factory: AdapterFactory = Depends(get_adapter_factory),
    retriever_fn: Optional[RetrieverFn] = Depends(get_retriever_fn),
) -> DefenseStartResponse:
    initial_state = SharedState(
        session_id=payload.session_id,
        thesis_id=payload.thesis_id,
        condition=payload.condition,
        max_followups_per_topic=payload.max_followups_per_topic,
        domain_context=payload.domain_context,
    )

    try:
        adapter = adapter_factory(tlog)
        orchestrator = DefenseOrchestrator(adapter=adapter, retriever_fn=retriever_fn, top_k=4)
        result = orchestrator.start_session(initial_state)
    except Exception as exc:
        raise _map_execution_exception(exc, tlog) from exc

    return DefenseStartResponse(
        session_id=result.next_state.session_id,
        turn_id=result.turn.turn_id,
        turn_index=result.turn.turn_index,
        agent_role=result.turn.agent_role,
        strategy=result.turn.strategy,
        raw_ai_question=result.turn.raw_ai_question,
        evidence_chunks=result.turn.evidence_chunks,
        tech_log=_build_tech_log_dto(result),
        tech_logs=list(tlog.records),
        state_snapshot=DefenseStateSnapshot(
            schema_version=1,
            current_turn_id=result.turn.turn_id,
            state=result.next_state,
        ),
    )


@router.post("/respond", response_model=DefenseRespondResponse)
def defense_respond(
    payload: DefenseRespondRequest,
    tlog: TechnicalLogger = Depends(get_technical_logger),
    adapter_factory: AdapterFactory = Depends(get_adapter_factory),
    retriever_fn: Optional[RetrieverFn] = Depends(get_retriever_fn),
) -> DefenseRespondResponse:
    _validate_respond_snapshot(payload)
    restored_state = payload.state_snapshot.state.model_copy(deep=True)

    try:
        adapter = adapter_factory(tlog)
        orchestrator = DefenseOrchestrator(adapter=adapter, retriever_fn=retriever_fn, top_k=4)
        result = orchestrator.respond_turn(restored_state, payload.student_answer)
    except Exception as exc:
        raise _map_execution_exception(exc, tlog) from exc

    assert result.classification is not None
    mapped_assessment: PublicAnswerAssessment = ASSESSMENT_MAPPING[result.classification.classification]  # type: ignore[assignment]

    return DefenseRespondResponse(
        session_id=result.next_state.session_id,
        next_turn_id=result.turn.turn_id,
        turn_index=result.turn.turn_index,
        should_end_session=False,
        answer_assessment=mapped_assessment,
        strategy=result.turn.strategy,
        agent_role=result.turn.agent_role,
        raw_ai_question=result.turn.raw_ai_question,
        evidence_chunks=result.turn.evidence_chunks,
        tech_log=_build_tech_log_dto(result),
        tech_logs=list(tlog.records),
        state_snapshot=DefenseStateSnapshot(
            schema_version=1,
            current_turn_id=result.turn.turn_id,
            state=result.next_state,
        ),
    )


def defense_api_exception_response(exc: DefenseAPIError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": exc.error_code,
                "message": exc.message,
            },
            "tech_logs": [rec.model_dump() for rec in exc.tech_logs],
        },
    )


def format_defense_validation_error(request: Request, errors: List[Dict[str, Any]]) -> JSONResponse:
    locs = [".".join(str(p) for p in err.get("loc", ())) for err in errors]
    is_snapshot_err = any("state_snapshot" in loc for loc in locs)
    code = "INVALID_STATE_SNAPSHOT" if is_snapshot_err else "INVALID_INPUT"
    summary_fields = ", ".join(loc for loc in locs[:4] if loc) or "request"
    return JSONResponse(
        status_code=400,
        content={
            "error": {
                "code": code,
                "message": f"Dữ liệu đầu vào không hợp lệ tại: {summary_fields}",
            },
            "tech_logs": [],
        },
    )
