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
    LLMError,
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
    PromptRAGChunk,
    build_question_prompt,
    prepare_rag_chunks,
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
        self.assertEqual(len(tlog.records), 1)
        self.assertEqual(tlog.records[0].status, "FAILED")
        self.assertEqual(tlog.records[0].attempt, 1)
        self.assertEqual(tlog.records[0].error_code, "SCHEMA_VALIDATION_ERROR")
        self.assertEqual(tlog.records[0].input_tokens, 100)
        self.assertEqual(tlog.records[0].output_tokens, 30)

        empty_client = _FakeClient([_FakeSDKResp("   ")])
        adapter2 = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: empty_client,
        )
        with self.assertRaises(LLMResponseValidationError):
            adapter2.generate("sys", "usr")

    def test_no_duplicate_token_latency_and_accurate_attempt_after_retry_on_schema_error(self):
        slept: List[float] = []
        fake_client = _FakeClient(
            [
                _FakeRateLimitError("429 too many requests", status_code=429, retry_after="0.1"),
                _FakeSDKResp("{invalid json", prompt_tokens=111, cand_tokens=22),
            ]
        )
        tlog = TechnicalLogger()
        adapter = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            client_factory=lambda _k: fake_client,
            sleep_fn=slept.append,
            technical_logger=tlog,
        )
        with self.assertRaises(LLMResponseValidationError):
            adapter.generate_structured("sys", "usr", LLMQuestionOutput)

        # Chỉ có 2 bản ghi cho 2 API attempts, không ghi trùng SUCCESS + FAILED cho cùng attempt 2
        self.assertEqual(len(tlog.records), 2)
        self.assertEqual(len({r.call_id for r in tlog.records}), 2)
        self.assertEqual([r.attempt for r in tlog.records], [1, 2])
        self.assertEqual([r.status for r in tlog.records], ["FAILED", "FAILED"])
        self.assertEqual(tlog.records[0].error_code, "LLM_RATE_LIMIT")
        self.assertEqual(tlog.records[1].error_code, "SCHEMA_VALIDATION_ERROR")
        self.assertEqual(tlog.records[1].input_tokens, 111)
        self.assertEqual(tlog.records[1].output_tokens, 22)

        # Kiểm tra BaseLLMAdapter.generate_structured cũng không ghi trùng token/latency khi mock override generate()
        tlog_mock = TechnicalLogger()
        mock_adapter = ScriptedMockAdapter(["{not json"], technical_logger=tlog_mock)
        with self.assertRaises(LLMResponseValidationError):
            mock_adapter.generate_structured("sys", "usr", LLMQuestionOutput)
        self.assertEqual(len(tlog_mock.records), 1)
        self.assertEqual(tlog_mock.records[0].status, "FAILED")
        self.assertEqual(tlog_mock.records[0].error_code, "SCHEMA_VALIDATION_ERROR")
        self.assertEqual(tlog_mock.records[0].input_tokens, 120)

    def test_enforces_hard_limit_eight_api_attempts_including_retries(self):
        from tests import smoke_live_gemini

        self.assertEqual(smoke_live_gemini.MAX_API_ATTEMPTS, 8)
        outcomes = [_FakeRateLimitError("429", status_code=429, retry_after="0.0")] * 12
        fake_client = _FakeClient(outcomes)
        tlog = TechnicalLogger()
        adapter = GeminiAdapter(
            api_key="test-key",
            model_name="gemini-2.5-flash-lite",
            max_retries=2,
            max_total_attempts=8,
            client_factory=lambda _k: fake_client,
            sleep_fn=lambda _d: None,
            technical_logger=tlog,
        )
        # Call 1: 3 attempts (1 + 2 retries) -> total 3
        with self.assertRaises(LLMTransientError):
            adapter.generate("sys", "usr")
        # Call 2: 3 attempts -> total 6
        with self.assertRaises(LLMTransientError):
            adapter.generate("sys", "usr")
        # Call 3: attempts 7 and 8, then attempt 9 bị chặn trước khi gọi SDK
        with self.assertRaises(LLMError) as ctx:
            adapter.generate("sys", "usr")
        self.assertEqual(ctx.exception.error_code, "API_ATTEMPT_LIMIT_EXCEEDED")
        self.assertEqual(fake_client.models.calls, 8)
        self.assertEqual(len(tlog.records), 8)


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

    def test_validates_against_sent_chunks_after_selection_truncation_and_sanitization(self):
        # 1) Chunk tồn tại trong retrieved_chunks (rank #5) nhưng KHÔNG nằm trong top-4 sent_chunks
        sent = prepare_rag_chunks(self.chunks, max_chunks=4, max_chars_per_chunk=700)
        unselected_chunk = self.chunks[4]
        from_unselected = LLMQuestionOutput(
            raw_ai_question="Mục tiêu giảm sai lệch tồn kho giải quyết bài toán nào?",
            evidence_chunks=[
                {
                    "chunk_id": unselected_chunk.chunk_id,
                    "page_number": unselected_chunk.page_number,
                    "snippet": "chênh lệch giữa số liệu trên phần mềm và số lượng thực tế tại kho",
                }
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(from_unselected, self.chunks, sent_chunks=sent)

        # 2) Snippet nằm ngoài phần nội dung đã bị cắt gọn (truncation) trước khi gửi vào LLM
        long_chunk = RetrievedChunk(
            chunk_id="77777777-7777-4777-8777-777777777777",
            page_number=6,
            score=0.95,
            content=("Đoạn mở đầu về phương pháp dự báo nhu cầu bán lẻ. " * 4)
            + "PHẦN_BỊ_CẮT_NGOÀI_NGỮ_CẢNH_KHÔNG_ĐƯỢC_GỬI",
        )
        sent_truncated = prepare_rag_chunks([long_chunk], max_chunks=4, max_chars_per_chunk=80)
        self.assertTrue(sent_truncated[0].was_truncated)
        outside_truncation = LLMQuestionOutput(
            raw_ai_question="Phần bị cắt nói gì?",
            evidence_chunks=[
                {
                    "chunk_id": long_chunk.chunk_id,
                    "page_number": 6,
                    "snippet": "PHẦN_BỊ_CẮT_NGOÀI_NGỮ_CẢNH_KHÔNG_ĐƯỢC_GỬI",
                }
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(outside_truncation, [long_chunk], sent_chunks=sent_truncated)

        # 3) PII gốc đã bị che trước khi gửi vào LLM không được chấp nhận làm snippet
        page1_chunk = self.chunks[3]  # top 4, có "Sinh viên thực hiện: Nguyễn Thái Bình"
        leaked_pii = LLMQuestionOutput(
            raw_ai_question="Thông tin thực hiện?",
            evidence_chunks=[
                {
                    "chunk_id": page1_chunk.chunk_id,
                    "page_number": page1_chunk.page_number,
                    "snippet": "Sinh viên thực hiện: Nguyễn Thái Bình",
                }
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(leaked_pii, self.chunks, sent_chunks=sent)

        # 4) Vẫn bảo đảm provenance với nguồn gốc: sent_chunk bị sửa nội dung sai nguồn phải bị từ chối
        tampered_sent = [
            PromptRAGChunk(
                chunk_id=self.chunks[0].chunk_id,
                page_number=self.chunks[0].page_number,
                score=self.chunks[0].score,
                prompt_content="Nội dung bịa đặt không có trong nguồn gốc",
                effective_content="Nội dung bịa đặt không có trong nguồn gốc",
                was_truncated=False,
            )
        ]
        tampered_citation = LLMQuestionOutput(
            raw_ai_question="Câu hỏi?",
            evidence_chunks=[
                {
                    "chunk_id": self.chunks[0].chunk_id,
                    "page_number": self.chunks[0].page_number,
                    "snippet": "Nội dung bịa đặt không có trong nguồn gốc",
                }
            ],
        )
        with self.assertRaises(CitationValidationError):
            validate_question_and_citations(tampered_citation, self.chunks, sent_chunks=tampered_sent)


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

        # Đạt giới hạn 3 follow-up liên tiếp trên cùng chủ đề -> bắt buộc MOVE_ON, nhưng nếu chưa ADEQUATE thì chưa resolved
        s_cap = s1.model_copy(deep=True)
        s_cap.followups_on_current_topic = 3
        c_vague = AnswerClassificationOutput(classification="VAGUE", rationale="Vẫn chung chung")
        d_cap = select_strategy_and_agent(s_cap, c_vague)
        self.assertEqual(d_cap.strategy, "MOVE_ON")
        self.assertEqual(d_cap.agent_role, "METHOD_AGENT")
        self.assertEqual(d_cap.next_followups_on_topic, 0)
        self.assertFalse(d_cap.topic_resolved)
        self.assertFalse(d_cap.topic_completed)

        d_cap_ok = select_strategy_and_agent(s_cap, adequate_clean)
        self.assertEqual(d_cap_ok.strategy, "MOVE_ON")
        self.assertTrue(d_cap_ok.topic_resolved)
        self.assertTrue(d_cap_ok.topic_completed)

    def test_orchestrator_preserves_unresolved_issues_and_distinguishes_asked_vs_resolved_after_budget_exhaustion(self):
        c_p2 = self.chunks[2]  # top 4
        c_p5 = self.chunks[0]  # top 4
        q_p2 = {
            "raw_ai_question": "Em hãy làm rõ cơ chế hạn chế sai lệch tồn kho của hệ thống?",
            "evidence_chunks": [
                {
                    "chunk_id": c_p2.chunk_id,
                    "page_number": c_p2.page_number,
                    "snippet": "giảm sai lệch dữ liệu tồn kho giữa hệ thống và thực tế",
                }
            ],
        }
        q_p5 = {
            "raw_ai_question": "Vì sao em lựa chọn Design Science Research kết hợp thực nghiệm đối chứng?",
            "evidence_chunks": [
                {
                    "chunk_id": c_p5.chunk_id,
                    "page_number": c_p5.page_number,
                    "snippet": "Design Science Research kết hợp thực nghiệm đối chứng trên dữ liệu bán hàng lịch sử",
                }
            ],
        }
        adapter = ScriptedMockAdapter(
            [
                q_p2,  # Turn 1: OPENING research_problem
                {"classification": "PARTIAL", "rationale": "Thiếu cơ chế đối soát", "missing_aspects": ["cơ chế đối soát"]},
                q_p2,  # Turn 2: CLARIFY (followup 1)
                {"classification": "VAGUE", "rationale": "Thiếu tần suất kiểm kê", "missing_aspects": ["tần suất kiểm kê"]},
                q_p2,  # Turn 3: CLARIFY (followup 2)
                {"classification": "PARTIAL", "rationale": "Thiếu nhật ký bất biến", "missing_aspects": ["nhật ký bất biến"]},
                q_p2,  # Turn 4: CLARIFY (followup 3 = budget limit)
                # Student STILL answers PARTIAL when budget exhausted -> MOVE_ON to METHOD_AGENT without losing issues
                {"classification": "PARTIAL", "rationale": "Vẫn thiếu bằng chứng đối chiếu", "missing_aspects": ["bằng chứng đối chiếu"]},
                q_p5,  # Turn 5: MOVE_ON -> methodology
                # Turn 5 answer on methodology is ADEQUATE -> methodology resolved, MUST NOT wipe research_problem's issues
                {"classification": "ADEQUATE", "rationale": "Giải thích đạt", "missing_aspects": []},
                q_p5,  # Turn 6: MOVE_ON -> critical_evaluation
            ]
        )
        orch = DefenseOrchestrator(adapter)
        s = orch.start_session(self.state, self.chunks).next_state
        self.assertEqual(s.asked_topics, ["research_problem"])
        self.assertEqual(s.resolved_topics, [])

        s = orch.respond_turn(s, "Hệ thống dùng phần mềm.", self.chunks).next_state
        s = orch.respond_turn(s, "Nhân viên kiểm kê khi cần.", self.chunks).next_state
        s = orch.respond_turn(s, "Lưu vào PostgreSQL.", self.chunks).next_state
        self.assertEqual(s.followups_on_current_topic, 3)

        r_budget_move = orch.respond_turn(s, "Em chưa đối chiếu cụ thể.", self.chunks)
        s_after_budget = r_budget_move.next_state
        self.assertEqual(r_budget_move.turn.strategy, "MOVE_ON")
        self.assertEqual(r_budget_move.turn.agent_role, "METHOD_AGENT")
        self.assertEqual(s_after_budget.current_topic, "methodology")
        self.assertIn("research_problem", s_after_budget.asked_topics)
        self.assertIn("methodology", s_after_budget.asked_topics)
        self.assertIn("research_problem", s_after_budget.covered_topics)
        self.assertNotIn("research_problem", s_after_budget.resolved_topics)

        joined_issues = " | ".join(s_after_budget.unresolved_issues)
        for aspect in ("cơ chế đối soát", "tần suất kiểm kê", "nhật ký bất biến", "bằng chứng đối chiếu"):
            self.assertIn(aspect, joined_issues)

        r_method_done = orch.respond_turn(
            s_after_budget,
            "Nhóm kết hợp Design Science Research để vừa xây dựng hiện vật vừa đo lường đối chứng.",
            self.chunks,
        )
        s_final = r_method_done.next_state
        self.assertEqual(s_final.resolved_topics, ["methodology"])
        self.assertNotIn("research_problem", s_final.resolved_topics)
        self.assertIn("critical_evaluation", s_final.asked_topics)
        # Vấn đề tồn đọng của research_problem vẫn được bảo toàn khi methodology hoàn thành đạt
        for aspect in ("cơ chế đối soát", "bằng chứng đối chiếu"):
            self.assertIn(aspect, " | ".join(s_final.unresolved_issues))

    def test_orchestrator_multi_turn_beyond_three_questions_and_atomic_failure(self):
        c0 = self.chunks[2]  # page 2 (nằm trong top 4 chunks gửi vào LLM)
        c1 = self.chunks[0]  # page 5
        c2 = self.chunks[1]  # page 8
        adapter = ScriptedMockAdapter(
            [
                # Turn 1: RESEARCH_AGENT OPENING
                {
                    "raw_ai_question": "Đề tài giải quyết khoảng trống nào trong quản lý tồn kho?",
                    "evidence_chunks": [
                        {
                            "chunk_id": c0.chunk_id,
                            "page_number": c0.page_number,
                            "snippet": "giảm sai lệch dữ liệu tồn kho giữa hệ thống và thực tế",
                        }
                    ],
                },
                # Turn 2 classifier -> PARTIAL => CLARIFY
                {"classification": "PARTIAL", "rationale": "Chưa nêu mô-đun dự báo", "missing_aspects": ["XGBoost"]},
                {
                    "raw_ai_question": "Mô-đun dự báo nhu cầu XGBoost được huấn luyện trên dữ liệu nào?",
                    "evidence_chunks": [
                        {
                            "chunk_id": c0.chunk_id,
                            "page_number": c0.page_number,
                            "snippet": "Mô-đun dự báo được huấn luyện trên dữ liệu bán hàng 24 tháng của chuỗi cửa hàng mẫu.",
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
