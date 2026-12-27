import uuid
from dataclasses import dataclass, field
from typing import Any, List, Optional, Sequence, Tuple

from app.adapters.llm_adapter import BaseLLMAdapter, LLMResponse
from app.agents.citation_validator import ValidatedQuestionResult, validate_question_and_citations
from app.agents.classifier import AnswerClassifier
from app.agents.data_loader import sanitize_pii_for_llm
from app.agents.prompts import build_question_prompt, prepare_rag_chunks
from app.agents.rag_retriever import (
    RetrieverFn,
    build_retrieval_query,
    normalize_retrieved_chunks,
    retrieve_topic_chunks,
)
from app.models.state import (
    AgentRole,
    AnswerClassificationOutput,
    LLMQuestionOutput,
    RetrievedChunk,
    SharedState,
    StrategyType,
    TurnRecord,
)

TOPIC_SEQUENCE: Tuple[str, ...] = (
    "research_problem",
    "methodology",
    "critical_evaluation",
    "research_contribution",
    "experimental_results",
    "limitations_and_future",
)

TOPIC_DEFAULT_AGENT: dict[str, AgentRole] = {
    "research_problem": "RESEARCH_AGENT",
    "methodology": "METHOD_AGENT",
    "critical_evaluation": "CRITICAL_REVIEWER",
    "research_contribution": "RESEARCH_AGENT",
    "experimental_results": "METHOD_AGENT",
    "limitations_and_future": "CRITICAL_REVIEWER",
}

AGENT_ROTATION: Tuple[AgentRole, ...] = (
    "RESEARCH_AGENT",
    "METHOD_AGENT",
    "CRITICAL_REVIEWER",
)


@dataclass(frozen=True)
class StrategyDecision:
    agent_role: AgentRole
    strategy: StrategyType
    next_topic: str
    next_followups_on_topic: int
    topic_completed: bool
    topic_resolved: bool = False


def _append_unique(items: List[str], value: str) -> None:
    if value and value not in items:
        items.append(value)


@dataclass(frozen=True)
class OrchestratorTurnResult:
    next_state: SharedState
    turn: TurnRecord
    classification: Optional[AnswerClassificationOutput]
    question_response: LLMResponse
    classifier_response: Optional[LLMResponse]
    validation: ValidatedQuestionResult
    retrieval_query: Optional[str] = None
    retrieved_chunks: List[RetrievedChunk] = field(default_factory=list)


def _next_topic_and_agent(
    current_topic: str,
    current_agent: AgentRole,
    covered_topics: Sequence[str] = (),
) -> Tuple[str, AgentRole]:
    next_agent_idx = (AGENT_ROTATION.index(current_agent) + 1) % len(AGENT_ROTATION)
    next_agent = AGENT_ROTATION[next_agent_idx]

    seen = set(covered_topics) | {current_topic}
    # Ưu tiên chủ đề chưa phủ khớp với vai trò kế tiếp, sau đó tới chủ đề bất kỳ chưa phủ
    for topic in TOPIC_SEQUENCE:
        if topic not in seen and TOPIC_DEFAULT_AGENT.get(topic) == next_agent:
            return topic, next_agent
    for topic in TOPIC_SEQUENCE:
        if topic not in seen:
            return topic, next_agent

    # Sau khi đã phủ hết các chủ đề lõi, tiếp tục luân phiên cân bằng qua 3 Agent
    return f"extended_{next_agent.lower()}", next_agent


def select_strategy_and_agent(
    state: SharedState,
    classification: Optional[AnswerClassificationOutput],
) -> StrategyDecision:
    """Quyết định AgentRole, Strategy và Topic hoàn toàn bằng code theo Condition C."""
    if state.turn_index == 0 or not state.history:
        return StrategyDecision(
            agent_role=state.current_agent,
            strategy="OPENING",
            next_topic=state.current_topic,
            next_followups_on_topic=0,
            topic_completed=False,
            topic_resolved=False,
        )

    assert classification is not None, "Phải có phân loại câu trả lời cho các lượt sau OPENING"

    max_followups = max(1, state.max_followups_per_topic)
    if state.followups_on_current_topic >= max_followups:
        next_topic, next_agent = _next_topic_and_agent(
            state.current_topic,
            state.current_agent,
            state.covered_topics,
        )
        is_resolved = classification.classification == "ADEQUATE"
        return StrategyDecision(
            agent_role=next_agent,
            strategy="MOVE_ON",
            next_topic=next_topic,
            next_followups_on_topic=0,
            topic_completed=is_resolved,
            topic_resolved=is_resolved,
        )

    label = classification.classification
    if label in ("PARTIAL", "VAGUE", "EVASIVE"):
        return StrategyDecision(
            agent_role=state.current_agent,
            strategy="CLARIFY",
            next_topic=state.current_topic,
            next_followups_on_topic=state.followups_on_current_topic + 1,
            topic_completed=False,
            topic_resolved=False,
        )

    if label == "CONTRADICTORY":
        return StrategyDecision(
            agent_role=state.current_agent,
            strategy="PROBE",
            next_topic=state.current_topic,
            next_followups_on_topic=state.followups_on_current_topic + 1,
            topic_completed=False,
            topic_resolved=False,
        )

    # label == "ADEQUATE": nội dung thiết yếu đã đạt; chỉ PROBE tùy chọn khi có
    # probe_opportunities đáng đào sâu, chưa đạt giới hạn follow-up và không lặp PROBE.
    last_item = state.history[-1] if state.history else None
    last_strategy = (
        last_item.get("strategy") if isinstance(last_item, dict) else getattr(last_item, "strategy", None)
    )
    last_was_probe = last_strategy == "PROBE"
    has_probe_opportunity = bool(classification.probe_opportunities)
    if has_probe_opportunity and not last_was_probe:
        return StrategyDecision(
            agent_role=state.current_agent,
            strategy="PROBE",
            next_topic=state.current_topic,
            next_followups_on_topic=state.followups_on_current_topic + 1,
            topic_completed=False,
            topic_resolved=False,
        )

    next_topic, next_agent = _next_topic_and_agent(
        state.current_topic,
        state.current_agent,
        state.covered_topics,
    )
    return StrategyDecision(
        agent_role=next_agent,
        strategy="MOVE_ON",
        next_topic=next_topic,
        next_followups_on_topic=0,
        topic_completed=True,
        topic_resolved=True,
    )


class DefenseOrchestrator:
    """Điều phối Condition C — Multi-Agent Adaptive trong phạm vi D1.5 & D2.1."""

    def __init__(
        self,
        adapter: BaseLLMAdapter,
        classifier: Optional[AnswerClassifier] = None,
        retriever_fn: Optional[RetrieverFn] = None,
        top_k: int = 4,
    ) -> None:
        self._adapter = adapter
        self._classifier = classifier or AnswerClassifier(adapter)
        self._retriever_fn = retriever_fn
        self._top_k = max(1, top_k)

    def start_session(
        self,
        state: SharedState,
        retrieved_chunks: Optional[Sequence[Any]] = None,
    ) -> OrchestratorTurnResult:
        if state.condition != "C":
            raise ValueError("Chỉ hỗ trợ Condition C")
        if state.domain_context is None:
            raise ValueError("SharedState.domain_context là bắt buộc")
        if state.domain_context.thesis_id.lower() != state.thesis_id.lower():
            raise ValueError("thesis_id trong SharedState không khớp DomainContext")
        if state.history or state.turn_index != 0:
            raise ValueError("start_session chỉ áp dụng cho phiên mới (turn_index=0)")

        decision = select_strategy_and_agent(state, classification=None)
        working = state.model_copy(deep=True)

        retrieval_query: Optional[str] = None
        if retrieved_chunks is None:
            retrieval_query = build_retrieval_query(
                domain_context=state.domain_context,
                agent_role=decision.agent_role,
                current_topic=decision.next_topic,
                strategy=decision.strategy,
            )
            active_chunks = retrieve_topic_chunks(
                thesis_id=state.thesis_id,
                domain_context=state.domain_context,
                query=retrieval_query,
                top_k=self._top_k,
                retriever_fn=self._retriever_fn,
            )
        else:
            active_chunks = normalize_retrieved_chunks(retrieved_chunks)

        system_prompt, user_prompt = build_question_prompt(
            role=decision.agent_role,
            strategy=decision.strategy,
            domain_context=state.domain_context,
            retrieved_chunks=active_chunks,
            state=working,
        )

        sent_chunks = prepare_rag_chunks(active_chunks)
        raw_output, q_resp = self._adapter.generate_structured(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            schema=LLMQuestionOutput,
            phase="QUESTION_GENERATION",
            agent_role=decision.agent_role,
            strategy=decision.strategy,
        )

        validated = validate_question_and_citations(
            raw_output,
            active_chunks,
            sent_chunks=sent_chunks,
        )

        new_turn = TurnRecord(
            turn_id=str(uuid.uuid4()),
            turn_index=1,
            agent_role=decision.agent_role,
            strategy=decision.strategy,
            raw_ai_question=validated.output.raw_ai_question,
            student_answer=None,
            evidence_chunks=validated.output.evidence_chunks,
        )

        next_state = state.model_copy(deep=True)
        next_state.turn_index = 1
        next_state.current_agent = decision.agent_role
        next_state.current_topic = decision.next_topic
        next_state.followups_on_current_topic = 0
        next_state.last_retrieved_chunks = list(active_chunks)
        next_state.last_retrieval_query = retrieval_query
        _append_unique(next_state.asked_topics, decision.next_topic)
        next_state.history.append(new_turn)

        return OrchestratorTurnResult(
            next_state=next_state,
            turn=new_turn,
            classification=None,
            question_response=q_resp,
            classifier_response=None,
            validation=validated,
            retrieval_query=retrieval_query,
            retrieved_chunks=list(active_chunks),
        )

    @staticmethod
    def _resolve_prior_evidence_chunks(
        state: SharedState,
        latest_turn: TurnRecord,
    ) -> List[RetrievedChunk]:
        if state.last_retrieved_chunks:
            return list(state.last_retrieved_chunks)
        return [
            RetrievedChunk(
                chunk_id=ev.chunk_id,
                page_number=ev.page_number,
                content=ev.snippet,
                score=1.0,
            )
            for ev in latest_turn.evidence_chunks
        ]

    def respond_turn(
        self,
        state: SharedState,
        student_answer: str,
        retrieved_chunks: Optional[Sequence[Any]] = None,
    ) -> OrchestratorTurnResult:
        if state.condition != "C":
            raise ValueError("Chỉ hỗ trợ Condition C")
        if state.domain_context is None:
            raise ValueError("SharedState.domain_context là bắt buộc")
        if state.domain_context.thesis_id.lower() != state.thesis_id.lower():
            raise ValueError("thesis_id trong SharedState không khớp DomainContext")
        if not state.history:
            raise ValueError("Chưa có lượt hỏi mở đầu trong SharedState")
        if not student_answer or not student_answer.strip():
            raise ValueError("student_answer không được rỗng")

        latest_turn = state.history[-1]
        if latest_turn.student_answer is not None:
            raise ValueError("Lượt hỏi hiện tại đã có câu trả lời")

        explicit_chunks = (
            normalize_retrieved_chunks(retrieved_chunks)
            if retrieved_chunks is not None
            else None
        )
        classification_chunks = (
            explicit_chunks
            if explicit_chunks is not None
            else self._resolve_prior_evidence_chunks(state, latest_turn)
        )

        # 1. Phân loại câu trả lời sinh viên dựa trên ngữ cảnh & bằng chứng của câu hỏi trước (chỉ gọi 1 lần)
        classification, c_resp = self._classifier.classify(
            current_question=latest_turn.raw_ai_question,
            student_answer=student_answer,
            domain_context=state.domain_context,
            retrieved_chunks=classification_chunks,
            history=state.history[:-1],
            current_evidence_chunks=latest_turn.evidence_chunks,
            current_topic=state.current_topic,
            current_agent_role=latest_turn.agent_role,
            current_strategy=latest_turn.strategy,
        )

        # 2. Chọn strategy & chủ đề/agent tiếp theo hoàn toàn bằng code
        decision = select_strategy_and_agent(state, classification)

        # 3. Chuẩn bị working copy (chỉ commit nếu retrieval + LLM + validation thành công)
        working = state.model_copy(deep=True)
        working.history[-1].student_answer = student_answer
        working.current_topic = decision.next_topic
        working.current_agent = decision.agent_role
        working.followups_on_current_topic = decision.next_followups_on_topic
        _append_unique(working.asked_topics, state.current_topic)

        topic_prefix = f"[{state.current_topic}] "
        unresolved: List[str] = [sanitize_pii_for_llm(item) for item in working.unresolved_issues]

        if decision.strategy == "MOVE_ON":
            _append_unique(working.covered_topics, state.current_topic)
            _append_unique(working.asked_topics, decision.next_topic)
            if decision.topic_resolved:
                _append_unique(working.resolved_topics, state.current_topic)
                unresolved = [item for item in unresolved if not item.startswith(topic_prefix)]
            else:
                added_any = False
                for item in classification.missing_aspects:
                    cleaned = sanitize_pii_for_llm(item).strip()
                    if cleaned:
                        tagged = f"{topic_prefix}{cleaned}"
                        _append_unique(unresolved, tagged)
                        added_any = True
                if not added_any:
                    fallback_note = f"{topic_prefix}{sanitize_pii_for_llm(classification.rationale).strip()}"
                    _append_unique(unresolved, fallback_note)
        elif classification.classification == "ADEQUATE":
            unresolved = [item for item in unresolved if not item.startswith(topic_prefix)]
        else:
            for item in classification.missing_aspects:
                cleaned = sanitize_pii_for_llm(item).strip()
                if cleaned:
                    _append_unique(unresolved, f"{topic_prefix}{cleaned}")
        working.unresolved_issues = unresolved

        # 4. Adaptive Retrieval cho chủ đề & strategy mới (nếu không truyền explicit chunks)
        retrieval_query: Optional[str] = None
        if explicit_chunks is None:
            focus_terms: Sequence[str] = ()
            if decision.strategy == "CLARIFY":
                focus_terms = classification.missing_aspects or working.unresolved_issues
            elif decision.strategy == "PROBE":
                focus_terms = classification.probe_opportunities or classification.missing_aspects

            retrieval_query = build_retrieval_query(
                domain_context=state.domain_context,
                agent_role=decision.agent_role,
                current_topic=decision.next_topic,
                strategy=decision.strategy,
                focus_terms=focus_terms,
            )
            active_chunks = retrieve_topic_chunks(
                thesis_id=state.thesis_id,
                domain_context=state.domain_context,
                query=retrieval_query,
                top_k=self._top_k,
                retriever_fn=self._retriever_fn,
            )
        else:
            active_chunks = explicit_chunks

        system_prompt, user_prompt = build_question_prompt(
            role=decision.agent_role,
            strategy=decision.strategy,
            domain_context=state.domain_context,
            retrieved_chunks=active_chunks,
            state=working,
        )

        # 5. Sinh câu hỏi & validate citation trên đúng chunks vừa retrieve trước khi xác nhận state mới
        sent_chunks = prepare_rag_chunks(active_chunks)
        raw_output, q_resp = self._adapter.generate_structured(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            schema=LLMQuestionOutput,
            phase="QUESTION_GENERATION",
            agent_role=decision.agent_role,
            strategy=decision.strategy,
        )

        validated = validate_question_and_citations(
            raw_output,
            active_chunks,
            sent_chunks=sent_chunks,
        )

        next_turn_index = state.turn_index + 1
        new_turn = TurnRecord(
            turn_id=str(uuid.uuid4()),
            turn_index=next_turn_index,
            agent_role=decision.agent_role,
            strategy=decision.strategy,
            raw_ai_question=validated.output.raw_ai_question,
            student_answer=None,
            evidence_chunks=validated.output.evidence_chunks,
        )

        working.turn_index = next_turn_index
        working.last_retrieved_chunks = list(active_chunks)
        working.last_retrieval_query = retrieval_query
        working.history.append(new_turn)

        return OrchestratorTurnResult(
            next_state=working,
            turn=new_turn,
            classification=classification,
            question_response=q_resp,
            classifier_response=c_resp,
            validation=validated,
            retrieval_query=retrieval_query,
            retrieved_chunks=list(active_chunks),
        )
