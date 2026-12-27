"""
Live Gemini Smoke Test (tối đa 4 lượt gọi API thực tế, trần cứng <= 8 lượt kể cả retry):
1. RESEARCH_AGENT (OPENING)
2. METHOD_AGENT (OPENING/PROBE theo ngữ cảnh)
3. CRITICAL_REVIEWER (OPENING/PROBE theo ngữ cảnh)
4. AnswerClassifier + StrategySelector trên câu trả lời mẫu
"""

import json
import sys
from pathlib import Path

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import TechnicalLogger, get_llm_adapter
from app.agents.citation_validator import validate_question_and_citations
from app.agents.classifier import AnswerClassifier
from app.agents.data_loader import load_and_validate_mock_inputs
from app.agents.orchestrator import DefenseOrchestrator, select_strategy_and_agent
from app.agents.prompts import build_question_prompt, prepare_rag_chunks
from app.models.state import LLMQuestionOutput, SharedState

MAX_API_ATTEMPTS = 8


def run_smoke() -> None:
    domain, retrieval = load_and_validate_mock_inputs()
    chunks = retrieval.chunks
    sent_chunks = prepare_rag_chunks(chunks)
    tlog = TechnicalLogger()
    adapter = get_llm_adapter(technical_logger=tlog, max_total_attempts=MAX_API_ATTEMPTS)

    print(f"=== LIVE GEMINI SMOKE TEST (model={adapter.model_name}) ===")

    # 1. Research Agent OPENING via DefenseOrchestrator
    state_research = SharedState(
        session_id="aaaa1111-1111-4111-8111-111111111111",
        thesis_id=domain.thesis_id,
        condition="C",
        current_agent="RESEARCH_AGENT",
        current_topic="research_problem",
        domain_context=domain,
    )
    orch = DefenseOrchestrator(adapter)
    r_research = orch.start_session(state_research, chunks)
    print("\n--- [1] RESEARCH_AGENT ---")
    print(json.dumps(r_research.turn.model_dump(), ensure_ascii=False, indent=2))

    # 2. Method Agent
    state_method = SharedState(
        session_id="bbbb2222-2222-4222-8222-222222222222",
        thesis_id=domain.thesis_id,
        condition="C",
        current_agent="METHOD_AGENT",
        current_topic="methodology",
        domain_context=domain,
    )
    sys_m, usr_m = build_question_prompt(
        role="METHOD_AGENT",
        strategy="OPENING",
        domain_context=domain,
        retrieved_chunks=chunks,
        state=state_method,
    )
    raw_m, _ = adapter.generate_structured(
        sys_m,
        usr_m,
        LLMQuestionOutput,
        phase="QUESTION_GENERATION",
        agent_role="METHOD_AGENT",
        strategy="OPENING",
    )
    val_m = validate_question_and_citations(raw_m, chunks, sent_chunks=sent_chunks)
    print("\n--- [2] METHOD_AGENT ---")
    print(json.dumps(val_m.output.model_dump(), ensure_ascii=False, indent=2))

    # 3. Critical Reviewer
    state_critical = SharedState(
        session_id="cccc3333-3333-4333-8333-333333333333",
        thesis_id=domain.thesis_id,
        condition="C",
        current_agent="CRITICAL_REVIEWER",
        current_topic="critical_evaluation",
        domain_context=domain,
    )
    sys_c, usr_c = build_question_prompt(
        role="CRITICAL_REVIEWER",
        strategy="PROBE",
        domain_context=domain,
        retrieved_chunks=chunks,
        state=state_critical,
    )
    raw_c, _ = adapter.generate_structured(
        sys_c,
        usr_c,
        LLMQuestionOutput,
        phase="QUESTION_GENERATION",
        agent_role="CRITICAL_REVIEWER",
        strategy="PROBE",
    )
    val_c = validate_question_and_citations(raw_c, chunks, sent_chunks=sent_chunks)
    print("\n--- [3] CRITICAL_REVIEWER ---")
    print(json.dumps(val_c.output.model_dump(), ensure_ascii=False, indent=2))

    # 4. Answer Classifier + Strategy Selector
    sample_answer = (
        "Hệ thống dùng mô hình XGBoost để dự báo nhu cầu cho doanh nghiệp bán lẻ vừa và nhỏ "
        "vì dữ liệu có yếu tố mùa vụ và khuyến mãi, nhưng em chưa trình bày rõ cơ chế đối soát."
    )
    classifier = AnswerClassifier(adapter)
    cls_out, _ = classifier.classify(
        current_question=r_research.turn.raw_ai_question,
        student_answer=sample_answer,
        domain_context=domain,
        retrieved_chunks=chunks,
    )
    decision = select_strategy_and_agent(r_research.next_state, cls_out)
    print("\n--- [4] ANSWER_CLASSIFIER & STRATEGY_SELECTOR ---")
    print(json.dumps(cls_out.model_dump(), ensure_ascii=False, indent=2))
    print(
        "STRATEGY_DECISION:",
        json.dumps(
            {
                "agent_role": decision.agent_role,
                "strategy": decision.strategy,
                "next_topic": decision.next_topic,
                "next_followups_on_topic": decision.next_followups_on_topic,
            },
            ensure_ascii=False,
        ),
    )

    print("\n--- TECHNICAL_LOGS ---")
    print(f"TOTAL_ATTEMPTS: {len(tlog.records)} (HARD_LIMIT={MAX_API_ATTEMPTS})")
    assert len(tlog.records) <= MAX_API_ATTEMPTS, (
        f"Vượt quá giới hạn cứng {MAX_API_ATTEMPTS} API attempts: {len(tlog.records)}"
    )
    for rec in tlog.records:
        print(json.dumps(rec.model_dump(), ensure_ascii=False))


if __name__ == "__main__":
    run_smoke()
