from typing import Dict, List, Optional, Sequence, Tuple

from app.adapters.llm_adapter import BaseLLMAdapter, LLMResponse
from app.agents.data_loader import sanitize_pii_for_llm
from app.agents.prompts import build_classifier_prompt
from app.models.state import (
    AgentRole,
    AnswerClassificationOutput,
    DomainContext,
    EvidenceChunk,
    RetrievedChunk,
    StrategyType,
    TurnRecord,
)


class AnswerClassifier:
    """Phân loại câu trả lời sinh viên theo 5 nhóm nghiệp vụ nội bộ."""

    def __init__(self, adapter: BaseLLMAdapter) -> None:
        self._adapter = adapter

    def classify(
        self,
        *,
        current_question: str,
        student_answer: str,
        domain_context: DomainContext,
        retrieved_chunks: Sequence[RetrievedChunk],
        history: Optional[Sequence[TurnRecord]] = None,
        current_evidence_chunks: Sequence[EvidenceChunk] = (),
        current_topic: Optional[str] = None,
        current_agent_role: Optional[AgentRole] = None,
        current_strategy: Optional[StrategyType] = None,
    ) -> Tuple[AnswerClassificationOutput, LLMResponse]:
        if not student_answer or not student_answer.strip():
            raise ValueError("student_answer không được để trống khi phân loại")

        recent_summary: List[Dict[str, object]] = []
        if history:
            for turn in history[-3:]:
                recent_summary.append(
                    {
                        "turn_index": turn.turn_index,
                        "agent_role": turn.agent_role,
                        "strategy": turn.strategy,
                        "question": sanitize_pii_for_llm(turn.raw_ai_question),
                        "answer": sanitize_pii_for_llm(turn.student_answer)
                        if turn.student_answer
                        else None,
                    }
                )

        system_prompt, user_prompt = build_classifier_prompt(
            current_question=current_question,
            student_answer=student_answer,
            domain_context=domain_context,
            retrieved_chunks=retrieved_chunks,
            recent_history_summary=recent_summary,
            current_evidence_chunks=current_evidence_chunks,
            current_topic=current_topic,
            current_agent_role=current_agent_role,
            current_strategy=current_strategy,
        )

        return self._adapter.generate_structured(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            schema=AnswerClassificationOutput,
            phase="ANSWER_CLASSIFICATION",
        )
