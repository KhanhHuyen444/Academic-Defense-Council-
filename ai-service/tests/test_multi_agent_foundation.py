import json
import os
import random
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Dict, List, Optional, Type
from unittest.mock import patch

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import (
    BaseLLMAdapter,
    GeminiAdapter,
    LLMAuthenticationError,
    LLMConfigurationError,
    LLMResponse,
    LLMResponseValidationError,
    LLMTimeoutError,
    LLMTransientError,
    TechnicalLogger,
    get_llm_adapter,
)
from app.agents.citation_validator import CitationValidationError, validate_question_and_citations
from app.agents.classifier import AnswerClassifier
from app.agents.data_loader import (
    InputValidationError,
    load_and_validate_mock_inputs,
    sanitize_pii_for_llm,
    validate_domain_context_raw,
)
from app.agents.orchestrator import DefenseOrchestrator, select_strategy_and_agent
from app.agents.prompts import (
    BASE_SYSTEM_PROMPT_V1,
    PROMPT_VERSION,
    ROLE_PROMPTS_V1,
    build_question_prompt,
)
from app.models.state import (
    AnswerClassificationOutput,
    LLMQuestionOutput,
    RetrievedChunk,
    SharedState,
    TurnRecord,
)


class ScriptedMockAdapter(BaseLLMAdapter):
    def __init__(self, responses: List[object], technical_logger: Optional[TechnicalLogger] = None):
        super().__init__(technical_logger=technical_logger)
        self._responses = list(responses)
        self.calls: List[Dict[str, object]] = []

    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        json_mode: bool = False,
        response_schema: Optional[Type] = None,
        *,
        phase="QUESTION_GENERATION",
        agent_role=None,
        strategy=None,
    ) -> LLMResponse:
        self.calls.append(
            {
                "system_prompt": system_prompt,
                "user_prompt": user_prompt,
                "json_mode": json_mode,
                "response_schema": response_schema,
                "phase": phase,
                "agent_role": agent_role,
                "strategy": strategy,
            }
        )
        if not self._responses:
            raise AssertionError("ScriptedMockAdapter hết dữ liệu mẫu")
        nxt = self._responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        text = nxt if isinstance(nxt, str) else json.dumps(nxt, ensure_ascii=False)
        resp = LLMResponse(
            call_id=f"mock-call-{len(self.calls)}",
            text=text,
            model_name="mock-model",
            input_tokens=120,
            output_tokens=40,
            latency_ms=15,
        )
        self.technical_logger.record(
            self._build_success_log(resp, phase=phase, agent_role=agent_role, strategy=strategy)
        )
        return resp

    @staticmethod
    def _build_success_log(resp: LLMResponse, *, phase, agent_role, strategy):
        from app.models.state import TechnicalLogRecord

        return TechnicalLogRecord(
            call_id=resp.call_id,
            model_name=resp.model_name,
            input_tokens=resp.input_tokens,
            output_tokens=resp.output_tokens,
            latency_ms=resp.latency_ms,
            phase=phase,
            attempt=1,
            status="SUCCESS",
            agent_role=agent_role,
            strategy=strategy,
        )


class _FakeRateLimitError(Exception):
    def __init__(self, message: str, *, status_code: int = 429, retry_after=None):
        super().__init__(message)
        self.status_code = status_code
        self.retry_after = retry_after


class _FakeAuthError(Exception):
    def __init__(self, message: str = "API_KEY_INVALID"):
        super().__init__(message)
        self.status_code = 401


class _FakeModels:
    def __init__(self, outcomes: List[object]):
        self._outcomes = list(outcomes)
        self.calls = 0

    def generate_content(self, **kwargs):
        self.calls += 1
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class _FakeClient:
    def __init__(self, outcomes: List[object]):
        self.models = _FakeModels(outcomes)


class _FakeSDKResp:
    def __init__(self, text: str, prompt_tokens: Optional[int] = 100, cand_tokens: Optional[int] = 30):
        self.text = text
        if prompt_tokens is None and cand_tokens is None:
            self.usage_metadata = None
        else:
            self.usage_metadata = type(
                "Usage",
                (),
                {"prompt_token_count": prompt_tokens, "candidates_token_count": cand_tokens},
            )()


class TestDataLoaderAndValidation(unittest.TestCase):
    def test_loads_binh_mock_files_and_sanitizes_pii(self):
        domain, retrieval = load_and_validate_mock_inputs()
        self.assertEqual(domain.thesis_id, retrieval.thesis_id)
        self.assertEqual(domain.field, "Hệ thống thông tin quản lý")
        self.assertIn("XGBoost", domain.topic)
        self.assertEqual(len(retrieval.chunks), 10)

        page1 = next(c for c in retrieval.chunks if c.page_number == 1)
        self.assertIn("Nguyễn Thái Bình", page1.content)
        sanitized = sanitize_pii_for_llm(page1.content)
        self.assertNotIn("Nguyễn Thái Bình", sanitized)
        self.assertIn("[ĐÃ ẨN ĐỊNH DANH]", sanitized)

    def test_rejects_missing_files_and_mismatched_thesis_id(self):
        with self.assertRaises(FileNotFoundError):
            load_and_validate_mock_inputs(domain_path=Path("khong_ton_tai.json"))

        domain, retrieval = load_and_validate_mock_inputs()
        with tempfile.TemporaryDirectory() as tmp:
            d_path = Path(tmp) / "d.json"
            c_path = Path(tmp) / "c.json"
            d_data = domain.model_dump()
            c_data = retrieval.model_dump()
            c_data["thesis_id"] = "22222222-2222-4222-8222-222222222222"
            d_path.write_text(json.dumps(d_data), encoding="utf-8")
            c_path.write_text(json.dumps(c_data), encoding="utf-8")
            with self.assertRaises(InputValidationError):
                load_and_validate_mock_inputs(domain_path=d_path, chunks_path=c_path)

    def test_domain_context_requires_all_seven_fields_non_null_and_non_nil_uuid(self):
        domain, _ = load_and_validate_mock_inputs()
        raw = domain.model_dump()
        del raw["summary"]
        with self.assertRaises(InputValidationError):
            validate_domain_context_raw(raw)

        raw2 = domain.model_dump()
        raw2["summary"] = None
        with self.assertRaises(InputValidationError):
            validate_domain_context_raw(raw2)

        raw3 = domain.model_dump()
        raw3["thesis_id"] = "00000000-0000-0000-0000-000000000000"
        with self.assertRaises(InputValidationError):
            validate_domain_context_raw(raw3)


class TestGeminiAdapterAndRetry(unittest.TestCase):
    def test_env_precedence_prefers_process_env_then_local_env_then_root_env(self):
        from app.adapters import llm_adapter

        with tempfile.TemporaryDirectory() as tmp:
            root_dir = Path(tmp)
            ai_dir = root_dir / "ai-service"
            adapters_dir = ai_dir / "app" / "adapters"
            adapters_dir.mkdir(parents=True)
            fake_module_file = adapters_dir / "llm_adapter.py"
            fake_module_file.write_text("", encoding="utf-8")

            (root_dir / ".env").write_text(
                "LLM_MODEL=from-root\nROOT_ONLY=yes\n", encoding="utf-8"
            )
            (ai_dir / ".env").write_text(
                "LLM_MODEL=from-ai-service\nLOCAL_ONLY=yes\n", encoding="utf-8"
            )

            with patch.object(llm_adapter, "__file__", str(fake_module_file)):
                with patch.dict(os.environ, {}, clear=True):
                    llm_adapter.load_ai_service_env()
                    self.assertEqual(os.getenv("LLM_MODEL"), "from-ai-service")
                    self.assertEqual(os.getenv("ROOT_ONLY"), "yes")
                    self.assertEqual(os.getenv("LOCAL_ONLY"), "yes")

                with patch.dict(os.environ, {"LLM_MODEL": "from-shell"}, clear=True):
                    llm_adapter.load_ai_service_env()
                    self.assertEqual(os.getenv("LLM_MODEL"), "from-shell")

    def test_reads_env_and_rejects_missing_or_placeholder_config_without_retry(self):
        with patch("app.adapters.llm_adapter.load_ai_service_env"):
            with patch.dict(os.environ, {"LLM_PROVIDER": "gemini", "LLM_API_KEY": "", "LLM_MODEL": "gemini-2.5-flash-lite"}, clear=False):
                with self.assertRaises(LLMConfigurationError):
                    get_llm_adapter()
            with patch.dict(
                os.environ,
                {"LLM_PROVIDER": "gemini", "LLM_API_KEY": "real-key-123", "LLM_MODEL": ""},
                clear=False,
            ):
                with self.assertRaises(LLMConfigurationError):
                    get_llm_adapter()
            with patch.dict(
                os.environ,
                {"LLM_PROVIDER": "unknown", "LLM_API_KEY": "real-key-123", "LLM_MODEL": "x"},
                clear=False,
            ):
                with self.assertRaises(LLMConfigurationError):
                    get_llm_adapter()

    def test_retries_429_respects_retry_after_and_exponential_backoff(self):
        slept: List[float] = []
        fake_client = _FakeClient(
            [
                _FakeRateLimitError("429 too many requests", status_code=429, retry_after="2.5"),
                _FakeRateLimitError("503 service unavailable", status_code=503, retry_after=None),
                _FakeSDKResp(
                    json.dumps(
                        {"raw_ai_question": "Câu hỏi thử?", "evidence_chunks": []},
                        ensure_ascii=False,
                    ),
                    prompt_tokens=None,
                    cand_tokens=None,
                ),
            ]
        )
        tlog = TechnicalLogger()
        adapter = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            base_backoff_seconds=1.0,
            jitter_seconds=0.25,
            client_factory=lambda _k: fake_client,
            sleep_fn=slept.append,
            rng=random.Random(42),
            technical_logger=tlog,
        )
        parsed, resp = adapter.generate_structured("sys", "usr", LLMQuestionOutput)
        self.assertEqual(parsed.raw_ai_question, "Câu hỏi thử?")
        self.assertEqual(fake_client.models.calls, 3)
        self.assertEqual(slept[0], 2.5)
        self.assertGreaterEqual(slept[1], 2.0)
        self.assertLessEqual(slept[1], 2.25)
        self.assertIsNone(resp.input_tokens)
        self.assertIsNone(resp.output_tokens)
        self.assertEqual([r.status for r in tlog.records], ["FAILED", "FAILED", "SUCCESS"])
        self.assertEqual([r.attempt for r in tlog.records], [1, 2, 3])

    def test_timeout_exhausts_after_two_retries_and_no_retry_on_auth_error(self):
        slept: List[float] = []
        timeout_client = _FakeClient([TimeoutError("timed out"), TimeoutError("timed out"), TimeoutError("timed out")])
        tlog = TechnicalLogger()
        adapter = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: timeout_client,
            sleep_fn=slept.append,
            technical_logger=tlog,
        )
        with self.assertRaises(LLMTimeoutError):
            adapter.generate("sys", "usr")
        self.assertEqual(timeout_client.models.calls, 3)
        self.assertEqual(len(slept), 2)
        self.assertEqual(len(tlog.records), 3)

        auth_client = _FakeClient([_FakeAuthError()])
        auth_adapter = GeminiAdapter(
            api_key="bad-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: auth_client,
            sleep_fn=slept.append,
        )
        with self.assertRaises(LLMAuthenticationError):
            auth_adapter.generate("sys", "usr")
        self.assertEqual(auth_client.models.calls, 1)

        not_found_client = _FakeClient([_FakeRateLimitError("404 NOT_FOUND model unavailable", status_code=404)])
        nf_adapter = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: not_found_client,
            sleep_fn=slept.append,
        )
        with self.assertRaises(LLMConfigurationError):
            nf_adapter.generate("sys", "usr")
        self.assertEqual(not_found_client.models.calls, 1)

    def test_rejects_empty_and_invalid_json_schema_without_fallback(self):
        bad_client = _FakeClient([_FakeSDKResp("{invalid json")])
        tlog = TechnicalLogger()
        adapter = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: bad_client,
            technical_logger=tlog,
        )
        with self.assertRaises(LLMResponseValidationError):
            adapter.generate_structured("sys", "usr", LLMQuestionOutput)
        self.assertEqual(tlog.records[-1].error_code, "SCHEMA_VALIDATION_ERROR")

        empty_client = _FakeClient([_FakeSDKResp("   ")])
        adapter2 = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: empty_client,
        )
        with self.assertRaises(LLMResponseValidationError):
            adapter2.generate("sys", "usr")


class TestCitationValidation(unittest.TestCase):
    def setUp(self):
        _, retrieval = load_and_validate_mock_inputs()
        self.chunks = retrieval.chunks

    def test_accepts_whitespace_normalized_snippet_and_rejects_bad_citations(self):
        c0 = self.chunks[0]
        valid = LLMQuestionOutput(
            raw_ai_question="Quy trình đối chứng được thực hiện ra sao?",
            evidence_chunks=[
                {
                    "chunk_id": c0.chunk_id.upper(),
                    "page_number": c0.page_number,
                    "snippet": "Design Science Research kết hợp thực nghiệm đối chứng trên dữ liệu bán hàng lịch sử",
                }
            ],
        )
        res = validate_question_and_citations(valid, self.chunks)
        self.assertTrue(res.evidence_available)
        self.assertEqual(res.output.evidence_chunks[0].chunk_id, c0.chunk_id)

        bad_id = LLMQuestionOutput(
            raw_ai_question="Câu hỏi?",
            evidence_chunks=[
                {"chunk_id": "99999999-9999-4999-8999-999999999999", "page_number": 5, "snippet": "Design"}
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(bad_id, self.chunks)

        bad_page = LLMQuestionOutput(
            raw_ai_question="Câu hỏi?",
            evidence_chunks=[
                {"chunk_id": c0.chunk_id, "page_number": 99, "snippet": "Design Science Research"}
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(bad_page, self.chunks)

        bad_snippet = LLMQuestionOutput(
            raw_ai_question="Câu hỏi?",
            evidence_chunks=[
                {"chunk_id": c0.chunk_id, "page_number": c0.page_number, "snippet": "Dữ kiện bịa đặt không có"}
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(bad_snippet, self.chunks)

        paraphrase_citation = LLMQuestionOutput(
            raw_ai_question="Phương pháp đánh giá thực nghiệm cho thấy mức độ cải thiện vận hành ra sao?",
            evidence_chunks=[
                {
                    "chunk_id": self.chunks[6].chunk_id,
                    "page_number": self.chunks[6].page_number,
                    "snippet": "tỷ lệ hết hàng đột xuất giảm từ 14% xuống 5,6%",
                }
            ],
        )
        res_paraphrase = validate_question_and_citations(paraphrase_citation, self.chunks)
        self.assertTrue(res_paraphrase.evidence_available)
        self.assertFalse(res_paraphrase.heuristic_keyword_overlap)
        self.assertTrue(len(res_paraphrase.heuristic_warnings) >= 1)

    def test_handles_empty_retrieved_chunks_explicitly(self):
        empty_ok = LLMQuestionOutput(raw_ai_question="Câu hỏi tổng quan?", evidence_chunks=[])
        res = validate_question_and_citations(empty_ok, [])
        self.assertFalse(res.evidence_available)
        self.assertEqual(res.output.evidence_chunks, [])

        fake_ev = LLMQuestionOutput(
            raw_ai_question="Câu hỏi?",
            evidence_chunks=[
                {"chunk_id": "a10f22c1-a1c6-4d1f-8b67-5ae95aea9604", "page_number": 5, "snippet": "abc"}
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(fake_ev, [])


class TestPromptBuilderClassifierAndOrchestrator(unittest.TestCase):
    def setUp(self):
        self.domain, self.retrieval = load_and_validate_mock_inputs()
        self.chunks = self.retrieval.chunks
        self.state = SharedState(
            session_id="aaaa1111-1111-4111-8111-111111111111",
            thesis_id=self.domain.thesis_id,
            condition="C",
            domain_context=self.domain,
        )

    def test_prompt_builder_version_roles_and_dynamic_context(self):
        self.assertEqual(PROMPT_VERSION, "V1.0")
        self.assertIn('"em"', BASE_SYSTEM_PROMPT_V1)
        self.assertIn("giả định, tuyên bố hoặc kết luận chưa được chứng minh", BASE_SYSTEM_PROMPT_V1)
        self.assertIn("hạn chế đã được chính luận văn ghi nhận", ROLE_PROMPTS_V1["CRITICAL_REVIEWER"])
        self.assertIn("khẳng định đã khắc phục được", ROLE_PROMPTS_V1["CRITICAL_REVIEWER"])
        for role in ("RESEARCH_AGENT", "METHOD_AGENT", "CRITICAL_REVIEWER"):
            self.assertNotIn("XGBoost", ROLE_PROMPTS_V1[role])
            self.assertNotIn("tồn kho", ROLE_PROMPTS_V1[role])
            self.assertIn('"em"', ROLE_PROMPTS_V1[role])
            sys_p, usr_p = build_question_prompt(
                role=role,
                strategy="OPENING",
                domain_context=self.domain,
                retrieved_chunks=self.chunks,
                state=self.state,
            )
            self.assertIn(BASE_SYSTEM_PROMPT_V1, sys_p)
            self.assertIn(ROLE_PROMPTS_V1[role], sys_p)
            self.assertIn("Hệ thống thông tin quản lý", usr_p)
            self.assertIn("XGBoost", usr_p)
            self.assertNotIn("Nguyễn Thái Bình", usr_p)

    def test_state_and_main_app_compatibility(self):
        from app.main import app, health

        self.assertEqual(app.title, "Virtual Academic Defense Council - AI Service")
        h = health()
        self.assertEqual(h["status"], "ok")
        self.assertEqual(h["service"], "ai-service")

    def test_strategy_selector_rules_and_followup_cap(self):
        s0 = self.state.model_copy(deep=True)
        d0 = select_strategy_and_agent(s0, None)
        self.assertEqual(d0.strategy, "OPENING")
        self.assertEqual(d0.agent_role, "RESEARCH_AGENT")

        s1 = s0.model_copy(deep=True)
        s1.turn_index = 1
        s1.history = [
            TurnRecord(
                turn_id="t1",
                turn_index=1,
                agent_role="RESEARCH_AGENT",
                strategy="OPENING",
                raw_ai_question="Q1",
            )
        ]

        for label in ("PARTIAL", "VAGUE", "EVASIVE"):
            c = AnswerClassificationOutput(classification=label, rationale="Chưa đủ rõ")
            dec = select_strategy_and_agent(s1, c)
            self.assertEqual(dec.strategy, "CLARIFY")
            self.assertEqual(dec.next_followups_on_topic, 1)

        contra = AnswerClassificationOutput(
            classification="CONTRADICTORY",
            rationale="Mâu thuẫn số liệu MAPE",
            contradiction_detected=True,
        )
        self.assertEqual(select_strategy_and_agent(s1, contra).strategy, "PROBE")

        adequate_clean = AnswerClassificationOutput(classification="ADEQUATE", rationale="Đầy đủ")
        d_move = select_strategy_and_agent(s1, adequate_clean)
        self.assertEqual(d_move.strategy, "MOVE_ON")
        self.assertEqual(d_move.agent_role, "METHOD_AGENT")
        self.assertEqual(d_move.next_followups_on_topic, 0)

        # Cho phép PROBE sau CLARIFY nếu vẫn còn điểm cần đào sâu và chưa đạt 3 follow-up
        s_after_clarify = s1.model_copy(deep=True)
        s_after_clarify.followups_on_current_topic = 1
        s_after_clarify.history = [
            TurnRecord(
                turn_id="t1",
                turn_index=1,
                agent_role="RESEARCH_AGENT",
                strategy="OPENING",
                raw_ai_question="Q1",
                student_answer="A1",
            ),
            TurnRecord(
                turn_id="t2",
                turn_index=2,
                agent_role="RESEARCH_AGENT",
                strategy="CLARIFY",
                raw_ai_question="Q2",
            ),
        ]
        adequate_with_probe_opp = AnswerClassificationOutput(
            classification="ADEQUATE",
            rationale="Đã làm rõ cơ chế chính, có thể đào sâu thêm ngưỡng cảnh báo",
            missing_aspects=[],
            probe_opportunities=["ngưỡng cảnh báo"],
        )
        d_probe_after_clarify = select_strategy_and_agent(s_after_clarify, adequate_with_probe_opp)
        self.assertEqual(d_probe_after_clarify.strategy, "PROBE")
        self.assertEqual(d_probe_after_clarify.next_followups_on_topic, 2)

        # ADEQUATE không có probe_opportunities -> chuyển thẳng sang MOVE_ON (không ép PROBE)
        adequate_no_probe = AnswerClassificationOutput(
            classification="ADEQUATE",
            rationale="Đã trả lời đầy đủ trọng tâm",
            missing_aspects=["ý phụ không bắt buộc"],
            probe_opportunities=[],
        )
        d_move_when_no_opp = select_strategy_and_agent(s_after_clarify, adequate_no_probe)
        self.assertEqual(d_move_when_no_opp.strategy, "MOVE_ON")
        self.assertEqual(d_move_when_no_opp.agent_role, "METHOD_AGENT")

        # Không lặp PROBE liên tiếp khi lượt ngay trước đã là PROBE và câu trả lời ADEQUATE
        s_after_probe = s_after_clarify.model_copy(deep=True)
        s_after_probe.followups_on_current_topic = 2
        s_after_probe.history[-1].strategy = "PROBE"
        d_no_repeat_probe = select_strategy_and_agent(s_after_probe, adequate_with_probe_opp)
        self.assertEqual(d_no_repeat_probe.strategy, "MOVE_ON")
        self.assertEqual(d_no_repeat_probe.agent_role, "METHOD_AGENT")

        # Kiểm tra luân phiên đủ 3 Agent qua nhiều chủ đề: RESEARCH -> METHOD -> CRITICAL -> RESEARCH
        s_crit = s1.model_copy(deep=True)
        s_crit.current_topic = "critical_evaluation"
        s_crit.current_agent = "CRITICAL_REVIEWER"
        s_crit.covered_topics = ["research_problem", "methodology"]
        d_back_to_research = select_strategy_and_agent(s_crit, adequate_clean)
        self.assertEqual(d_back_to_research.strategy, "MOVE_ON")
        self.assertEqual(d_back_to_research.agent_role, "RESEARCH_AGENT")
        self.assertEqual(d_back_to_research.next_topic, "research_contribution")

        # Đạt giới hạn 3 follow-up liên tiếp trên cùng chủ đề -> bắt buộc MOVE_ON
        s_cap = s1.model_copy(deep=True)
        s_cap.followups_on_current_topic = 3
        c_vague = AnswerClassificationOutput(classification="VAGUE", rationale="Vẫn chung chung")
        d_cap = select_strategy_and_agent(s_cap, c_vague)
        self.assertEqual(d_cap.strategy, "MOVE_ON")
        self.assertEqual(d_cap.agent_role, "METHOD_AGENT")
        self.assertEqual(d_cap.next_followups_on_topic, 0)

    def test_orchestrator_multi_turn_beyond_three_questions_and_atomic_failure(self):
        c0 = self.chunks[4]  # page 3
        c1 = self.chunks[0]  # page 5
        c2 = self.chunks[1]  # page 8
        adapter = ScriptedMockAdapter(
            [
                # Turn 1: RESEARCH_AGENT OPENING
                {
                    "raw_ai_question": "Đề tài giải quyết khoảng trống nào trong kiểm kê tồn kho?",
                    "evidence_chunks": [
                        {
                            "chunk_id": c0.chunk_id,
                            "page_number": c0.page_number,
                            "snippet": "chênh lệch giữa số liệu trên phần mềm và số lượng thực tế tại kho",
                        }
                    ],
                },
                # Turn 2 classifier -> PARTIAL => CLARIFY
                {"classification": "PARTIAL", "rationale": "Chưa nêu cơ chế đối soát", "missing_aspects": ["mã vạch"]},
                {
                    "raw_ai_question": "Cơ chế đối soát mã vạch xử lý sai lệch tồn kho cụ thể như thế nào?",
                    "evidence_chunks": [
                        {
                            "chunk_id": c0.chunk_id,
                            "page_number": c0.page_number,
                            "snippet": "Giảm sai lệch dữ liệu tồn kho thông qua cơ chế đối soát mã vạch",
                        }
                    ],
                },
                # Turn 3 classifier -> ADEQUATE (no missing) => MOVE_ON -> METHOD_AGENT
                {"classification": "ADEQUATE", "rationale": "Đã giải thích rõ", "missing_aspects": []},
                {
                    "raw_ai_question": "Vì sao chọn Design Science Research kết hợp thực nghiệm đối chứng?",
                    "evidence_chunks": [
                        {
                            "chunk_id": c1.chunk_id,
                            "page_number": c1.page_number,
                            "snippet": "Design Science Research kết hợp thực nghiệm đối chứng trên dữ liệu bán hàng lịch sử",
                        }
                    ],
                },
                # Turn 4 classifier -> ADEQUATE => MOVE_ON -> CRITICAL_REVIEWER
                {"classification": "ADEQUATE", "rationale": "Đúng trọng tâm", "missing_aspects": []},
                {
                    "raw_ai_question": "Giới hạn 2 cửa hàng ảnh hưởng thế nào đến khả năng khái quát hóa?",
                    "evidence_chunks": [
                        {
                            "chunk_id": c2.chunk_id,
                            "page_number": c2.page_number,
                            "snippet": "tập dữ liệu thử nghiệm mới giới hạn trong phạm vi 2 cửa hàng bán lẻ nội địa",
                        }
                    ],
                },
                # Turn 5 failure test (bad citation) -> state must stay untouched
                {"classification": "ADEQUATE", "rationale": "Tốt", "missing_aspects": []},
                {
                    "raw_ai_question": "Câu hỏi có citation lỗi?",
                    "evidence_chunks": [
                        {"chunk_id": c2.chunk_id, "page_number": 999, "snippet": "invalid"}
                    ],
                },
            ]
        )
        orch = DefenseOrchestrator(adapter)
        r1 = orch.start_session(self.state, self.chunks)
        self.assertEqual(r1.turn.agent_role, "RESEARCH_AGENT")
        self.assertEqual(r1.turn.strategy, "OPENING")

        r2 = orch.respond_turn(r1.next_state, "Giảm sai lệch nhờ phần mềm.", self.chunks)
        self.assertEqual(r2.turn.strategy, "CLARIFY")
        self.assertEqual(r2.next_state.followups_on_current_topic, 1)

        r3 = orch.respond_turn(r2.next_state, "Quét mã vạch ghi vào nhật ký bất biến.", self.chunks)
        self.assertEqual(r3.turn.strategy, "MOVE_ON")
        self.assertEqual(r3.turn.agent_role, "METHOD_AGENT")

        r4 = orch.respond_turn(r3.next_state, "Vì cần vừa tạo hiện vật vừa đo đối chứng 8 tuần.", self.chunks)
        self.assertEqual(r4.turn.turn_index, 4)
        self.assertEqual(r4.turn.agent_role, "CRITICAL_REVIEWER")
        self.assertEqual(len(r4.next_state.history), 4)

        snapshot_before = r4.next_state.model_copy(deep=True)
        with self.assertRaises(CitationValidationError):
            orch.respond_turn(r4.next_state, "Chúng tôi sẽ mở rộng lên 10 cửa hàng.", self.chunks)
        self.assertEqual(r4.next_state, snapshot_before)


if __name__ == "__main__":
    unittest.main(verbosity=2)
