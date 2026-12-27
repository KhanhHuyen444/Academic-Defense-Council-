import uuid
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from app.adapters.llm_adapter import BaseLLMAdapter, LLMResponse
from app.agents.citation_validator import ValidatedQuestionResult, validate_question_and_citations
from app.agents.classifier import AnswerClassifier
from app.agents.prompts import build_question_prompt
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


@dataclass(frozen=True)
class OrchestratorTurnResult:
    next_state: SharedState
    turn: TurnRecord
    classification: Optional[AnswerClassificationOutput]
    question_response: LLMResponse
    classifier_response: Optional[LLMResponse]
    validation: ValidatedQuestionResult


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
        )

    assert classification is not None, "Phải có phân loại câu trả lời cho các lượt sau OPENING"

    max_followups = max(1, state.max_followups_per_topic)
    if state.followups_on_current_topic >= max_followups:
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
        )

    label = classification.classification
    if label in ("PARTIAL", "VAGUE", "EVASIVE"):
        return StrategyDecision(
            agent_role=state.current_agent,
            strategy="CLARIFY",
            next_topic=state.current_topic,
            next_followups_on_topic=state.followups_on_current_topic + 1,
            topic_completed=False,
        )

    if label == "CONTRADICTORY":
        return StrategyDecision(
            agent_role=state.current_agent,
            strategy="PROBE",
            next_topic=state.current_topic,
            next_followups_on_topic=state.followups_on_current_topic + 1,
            topic_completed=False,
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
    )


class DefenseOrchestrator:
    """Điều phối Condition C — Multi-Agent Adaptive trong phạm vi D1.5."""

    def __init__(
        self,
        adapter: BaseLLMAdapter,
        classifier: Optional[AnswerClassifier] = None,
    ) -> None:
        self._adapter = adapter
        self._classifier = classifier or AnswerClassifier(adapter)

    def start_session(
        self,
        state: SharedState,
        retrieved_chunks: Sequence[RetrievedChunk],
    ) -> OrchestratorTurnResult:
        if state.condition != "C":
            raise ValueError("D1.5 chỉ hỗ trợ Condition C")
        if state.domain_context is None:
            raise ValueError("SharedState.domain_context là bắt buộc")
        if state.domain_context.thesis_id.lower() != state.thesis_id.lower():
            raise ValueError("thesis_id trong SharedState không khớp DomainContext")
        if state.history or state.turn_index != 0:
            raise ValueError("start_session chỉ áp dụng cho phiên mới (turn_index=0)")

        decision = select_strategy_and_agent(state, classification=None)
        working = state.model_copy(deep=True)
        system_prompt, user_prompt = build_question_prompt(
            role=decision.agent_role,
            strategy=decision.strategy,
            domain_context=state.domain_context,
            retrieved_chunks=retrieved_chunks,
            state=working,
        )

        raw_output, q_resp = self._adapter.generate_structured(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            schema=LLMQuestionOutput,
            phase="QUESTION_GENERATION",
            agent_role=decision.agent_role,
            strategy=decision.strategy,
        )

        validated = validate_question_and_citations(raw_output, retrieved_chunks)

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
        next_state.history.append(new_turn)

        return OrchestratorTurnResult(
            next_state=next_state,
            turn=new_turn,
            classification=None,
            question_response=q_resp,
            classifier_response=None,
            validation=validated,
        )

    def respond_turn(
        self,
        state: SharedState,
        student_answer: str,
        retrieved_chunks: Sequence[RetrievedChunk],
    ) -> OrchestratorTurnResult:
        if state.condition != "C":
            raise ValueError("D1.5 chỉ hỗ trợ Condition C")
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

        # 1. Phân loại câu trả lời sinh viên (chỉ thực hiện ngoài mutation state)
        classification, c_resp = self._classifier.classify(
            current_question=latest_turn.raw_ai_question,
            student_answer=student_answer,
            domain_context=state.domain_context,
            retrieved_chunks=retrieved_chunks,
            history=state.history[:-1],
        )

        # 2. Chọn strategy & agent hoàn toàn bằng code
        decision = select_strategy_and_agent(state, classification)

        # 3. Chuẩn bị working copy chứa câu trả lời vừa nhận để truyền vào Prompt Builder
        working = state.model_copy(deep=True)
        working.history[-1].student_answer = student_answer
        working.current_topic = decision.next_topic
        working.current_agent = decision.agent_role
        working.followups_on_current_topic = decision.next_followups_on_topic

        unresolved: List[str] = list(working.unresolved_issues)
        if decision.topic_completed:
            if state.current_topic not in working.covered_topics:
                working.covered_topics.append(state.current_topic)
            unresolved = []
        elif classification.classification == "ADEQUATE":
            # Khi sinh viên đã trả lời đạt, giữ cơ hội đào sâu tùy chọn thay vì giữ lỗi thiếu sót cũ
            unresolved = [
                item.strip() for item in classification.probe_opportunities if item.strip()
            ]
        else:
            for item in classification.missing_aspects:
                cleaned = item.strip()
                if cleaned and cleaned not in unresolved:
                    unresolved.append(cleaned)
        working.unresolved_issues = unresolved

        system_prompt, user_prompt = build_question_prompt(
            role=decision.agent_role,
            strategy=decision.strategy,
            domain_context=state.domain_context,
            retrieved_chunks=retrieved_chunks,
            state=working,
        )

        # 4. Sinh câu hỏi & validate citation trước khi xác nhận state mới
        raw_output, q_resp = self._adapter.generate_structured(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            schema=LLMQuestionOutput,
            phase="QUESTION_GENERATION",
            agent_role=decision.agent_role,
            strategy=decision.strategy,
        )

        validated = validate_question_and_citations(raw_output, retrieved_chunks)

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
        working.history.append(new_turn)

        return OrchestratorTurnResult(
            next_state=working,
            turn=new_turn,
            classification=classification,
            question_response=q_resp,
            classifier_response=c_resp,
            validation=validated,
        )
