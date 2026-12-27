import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import patch

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import BaseLLMAdapter, LLMResponse, TechnicalLogger
from app.agents.data_loader import InputValidationError
from app.agents.prompts import build_classifier_prompt, build_question_prompt
from app.agents.rag_retriever import (
    EmptyRetrievalResultError,
    RetrievalExecutionError,
    RetrievalThesisMismatchError,
    build_retrieval_query,
    normalize_retrieved_chunks,
    retrieve_topic_chunks,
)
from app.agents.orchestrator import DefenseOrchestrator
from app.agents.citation_validator import CitationValidationError
from app.models.state import DomainContext, RetrievedChunk, SharedState
from app.rag.pipeline import RetrieveResponse
from app.rag.vector_store import RetrievedChunk as RagRetrievedChunk


THESIS_ID = "11111111-1111-4111-8111-111111111111"
SESSION_ID = "aaaa1111-1111-4111-8111-111111111111"

CHUNK_RESEARCH_P3 = "5ec46d9a-e257-472c-a4d4-34a0f437dc8c"
CHUNK_CLARIFY_P2 = "00e2384e-5dca-481d-af77-3a1f425b0b09"
CHUNK_METHOD_P5 = "a10f22c1-a1c6-4d1f-8b67-5ae95aea9604"
CHUNK_CRITICAL_P8 = "26c6406e-a0ba-4ee5-9f08-233ec4fbe090"


def _make_domain_context(thesis_id: str = THESIS_ID) -> DomainContext:
    return DomainContext(
        thesis_id=thesis_id,
        field="Hệ thống thông tin quản lý",
        topic="Hệ thống quản lý tồn kho ứng dụng dự báo nhu cầu bằng XGBoost",
        technologies=["Python", "FastAPI", "PostgreSQL", "XGBoost", "React"],
        methodology="Design Science Research kết hợp thực nghiệm đối chứng",
        key_objectives=[
            "Giảm sai lệch dữ liệu tồn kho bằng đối soát mã vạch",
            "Dự báo nhu cầu ngắn hạn bằng XGBoost",
            "Tự động cảnh báo điểm đặt hàng lại",
        ],
        summary="Nghiên cứu xây dựng hệ thống quản lý tồn kho và dự báo nhu cầu cho doanh nghiệp bán lẻ vừa và nhỏ.",
    )


class _IntegrationMockAdapter(BaseLLMAdapter):
    def __init__(self, responses: List[object], technical_logger: TechnicalLogger | None = None):
        super().__init__(technical_logger=technical_logger)
        self._responses = list(responses)
        self.calls: List[Dict[str, Any]] = []

    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        json_mode: bool = False,
        response_schema=None,
        *,
        phase="QUESTION_GENERATION",
        agent_role=None,
        strategy=None,
    ) -> LLMResponse:
        self.calls.append(
            {
                "phase": phase,
                "agent_role": agent_role,
                "strategy": strategy,
                "system_prompt": system_prompt,
                "user_prompt": user_prompt,
            }
        )
        if not self._responses:
            raise AssertionError("Hết dữ liệu mock cho LLM")
        nxt = self._responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        text = nxt if isinstance(nxt, str) else json.dumps(nxt, ensure_ascii=False)
        return LLMResponse(
            call_id=f"d21-call-{len(self.calls)}",
            text=text,
            model_name="mock-gemini",
            input_tokens=200,
            output_tokens=50,
            latency_ms=20,
        )


class _ScriptedRetriever:
    """Mock retriever trả về RagRetrievedChunk theo chủ đề/chiến lược để kiểm thử Adaptive Retrieval."""

    def __init__(self, mapping_fn):
        self._mapping_fn = mapping_fn
        self.calls: List[Dict[str, Any]] = []

    def __call__(self, *, thesis_id: str, query: str, top_k: int = 4) -> RetrieveResponse:
        self.calls.append({"thesis_id": thesis_id, "query": query, "top_k": top_k})
        return self._mapping_fn(thesis_id=thesis_id, query=query, top_k=top_k)


class TestRAGMultiAgentIntegration(unittest.TestCase):
    def setUp(self):
        self.domain = _make_domain_context()
        self.state = SharedState(
            session_id=SESSION_ID,
            thesis_id=THESIS_ID,
            condition="C",
            domain_context=self.domain,
        )
        self.rag_research = RagRetrievedChunk(
            chunk_id=CHUNK_RESEARCH_P3,
            page_number=3,
            content="Việc ghi nhận nhập xuất kho thủ công thường dẫn đến chênh lệch giữa số liệu trên phần mềm và số lượng thực tế tại kho.",
            score=0.84,
        )
        self.rag_clarify = RagRetrievedChunk(
            chunk_id=CHUNK_CLARIFY_P2,
            page_number=2,
            content="Bài toán cốt lõi là giảm sai lệch dữ liệu tồn kho giữa hệ thống và thực tế thông qua cơ chế đối soát mã vạch và nhật ký biến động bất biến.",
            score=0.88,
        )
        self.rag_method = RagRetrievedChunk(
            chunk_id=CHUNK_METHOD_P5,
            page_number=5,
            content="Phương pháp nghiên cứu: Design Science Research kết hợp thực nghiệm đối chứng trên dữ liệu bán hàng lịch sử 24 tháng.",
            score=0.91,
        )
        self.rag_critical = RagRetrievedChunk(
            chunk_id=CHUNK_CRITICAL_P8,
            page_number=8,
            content="Hạn chế chính của đề tài là tập dữ liệu thử nghiệm mới giới hạn trong phạm vi 2 cửa hàng bán lẻ nội địa và chưa tích hợp biến thời tiết.",
            score=0.86,
        )

    def test_uses_pipeline_retrieve_chunks_and_normalizes_chunks(self):
        fake_resp = RetrieveResponse(
            thesis_id=THESIS_ID.upper(),
            chunks=[self.rag_research, self.rag_clarify],
        )
        with patch("app.agents.rag_retriever.retrieve_chunks", return_value=fake_resp) as patched:
            result = retrieve_topic_chunks(
                thesis_id=THESIS_ID,
                domain_context=self.domain,
                query="vấn đề nghiên cứu sai lệch tồn kho",
                top_k=4,
            )

        patched.assert_called_once_with(
            thesis_id=THESIS_ID,
            query="vấn đề nghiên cứu sai lệch tồn kho",
            top_k=4,
        )
        self.assertEqual(len(result), 2)
        self.assertTrue(all(isinstance(item, RetrievedChunk) for item in result))
        self.assertEqual(result[0].chunk_id, CHUNK_RESEARCH_P3)

        bad_norm = [
            RagRetrievedChunk(
                chunk_id="not-a-uuid",
                page_number=1,
                content="bad",
                score=0.5,
            )
        ]
        with self.assertRaises(RetrievalExecutionError):
            normalize_retrieved_chunks(bad_norm)

    def test_code_based_query_generator_varies_by_role_topic_strategy_without_llm(self):
        q_open = build_retrieval_query(
            domain_context=self.domain,
            agent_role="RESEARCH_AGENT",
            current_topic="research_problem",
            strategy="OPENING",
        )
        q_clarify = build_retrieval_query(
            domain_context=self.domain,
            agent_role="RESEARCH_AGENT",
            current_topic="research_problem",
            strategy="CLARIFY",
            focus_terms=["[research_problem] đối soát mã vạch", "Sinh viên thực hiện: Nguyễn Thái Bình"],
        )
        q_method = build_retrieval_query(
            domain_context=self.domain,
            agent_role="METHOD_AGENT",
            current_topic="methodology",
            strategy="MOVE_ON",
        )
        q_probe = build_retrieval_query(
            domain_context=self.domain,
            agent_role="CRITICAL_REVIEWER",
            current_topic="critical_evaluation",
            strategy="PROBE",
            focus_terms=["giới hạn 2 cửa hàng"],
        )

        self.assertIn("XGBoost", q_open)
        self.assertIn("đối soát mã vạch", q_clarify)
        self.assertNotIn("Nguyễn Thái Bình", q_clarify)
        self.assertIn("Design Science Research", q_method)
        self.assertIn("PostgreSQL", q_method)
        self.assertIn("giới hạn 2 cửa hàng", q_probe)
        self.assertNotEqual(q_open, q_method)
        self.assertNotEqual(q_method, q_probe)

    def test_adaptive_retrieval_clarify_probe_move_on_and_single_classifier_call(self):
        def route_chunks(*, thesis_id: str, query: str, top_k: int):
            if "ngưỡng cảnh báo" in query or "nhật ký bất biến" in query or "chi tiết cơ chế" in query:
                return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_clarify])
            if "phương pháp nghiên cứu" in query or "Design Science Research" in query:
                return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_method])
            if "giả định" in query or "hạn chế nghiên cứu" in query or "bằng chứng số liệu" in query:
                return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_critical])
            return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_research])

        retriever = _ScriptedRetriever(route_chunks)
        adapter = _IntegrationMockAdapter(
            [
                # Turn 1: RESEARCH_AGENT OPENING
                {
                    "raw_ai_question": "Đề tài giải quyết vấn đề sai lệch tồn kho nào tại cửa hàng?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_RESEARCH_P3,
                            "page_number": 3,
                            "snippet": "chênh lệch giữa số liệu trên phần mềm và số lượng thực tế tại kho",
                        }
                    ],
                },
                # Turn 2: Classifier -> PARTIAL => CLARIFY
                {
                    "classification": "PARTIAL",
                    "rationale": "Chưa nêu cơ chế nhật ký bất biến",
                    "missing_aspects": ["nhật ký bất biến"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                # Turn 2: CLARIFY question citing newly retrieved chunk CHUNK_CLARIFY_P2
                {
                    "raw_ai_question": "Cơ chế đối soát mã vạch và nhật ký bất biến hoạt động như thế nào?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_CLARIFY_P2,
                            "page_number": 2,
                            "snippet": "đối soát mã vạch và nhật ký biến động bất biến",
                        }
                    ],
                },
                # Turn 3: Classifier -> ADEQUATE + probe_opportunities => PROBE
                {
                    "classification": "ADEQUATE",
                    "rationale": "Đã rõ cơ chế đối soát, có thể đào sâu phạm vi dữ liệu",
                    "missing_aspects": [],
                    "probe_opportunities": ["giới hạn 2 cửa hàng"],
                    "contradiction_detected": False,
                },
                # Turn 3: PROBE question citing newly retrieved chunk CHUNK_CRITICAL_P8
                {
                    "raw_ai_question": "Việc dữ liệu thử nghiệm giới hạn ở 2 cửa hàng ảnh hưởng thế nào?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_CRITICAL_P8,
                            "page_number": 8,
                            "snippet": "giới hạn trong phạm vi 2 cửa hàng bán lẻ nội địa",
                        }
                    ],
                },
                # Turn 4: Classifier -> ADEQUATE (after PROBE -> MOVE_ON to METHOD_AGENT)
                {
                    "classification": "ADEQUATE",
                    "rationale": "Đã giải trình hợp lý",
                    "missing_aspects": [],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                # Turn 4: MOVE_ON -> METHOD_AGENT citing CHUNK_METHOD_P5
                {
                    "raw_ai_question": "Vì sao em chọn Design Science Research kết hợp thực nghiệm đối chứng?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_METHOD_P5,
                            "page_number": 5,
                            "snippet": "Design Science Research kết hợp thực nghiệm đối chứng trên dữ liệu bán hàng lịch sử 24 tháng",
                        }
                    ],
                },
            ]
        )

        orch = DefenseOrchestrator(adapter=adapter, retriever_fn=retriever, top_k=4)

        # Turn 1: start_session retrieves opening chunks
        r1 = orch.start_session(self.state)
        self.assertEqual(len(retriever.calls), 1)
        self.assertEqual(retriever.calls[0]["top_k"], 4)
        self.assertEqual(r1.turn.strategy, "OPENING")
        self.assertEqual(r1.next_state.last_retrieved_chunks[0].chunk_id, CHUNK_RESEARCH_P3)

        # Turn 2: respond_turn -> CLARIFY (classifier uses Turn 1 evidence CHUNK_RESEARCH_P3, then retrieves CHUNK_CLARIFY_P2)
        r2 = orch.respond_turn(r1.next_state, "Do nhập tay nên hay lệch số liệu.")
        self.assertEqual(r2.turn.strategy, "CLARIFY")
        self.assertEqual(len(retriever.calls), 2)
        # Kiểm tra Classifier call #1 nhận bằng chứng của Turn 1 (CHUNK_RESEARCH_P3), không phải Turn 2
        cls_call_t2 = [c for c in adapter.calls if c["phase"] == "ANSWER_CLASSIFICATION"][0]
        self.assertIn(CHUNK_RESEARCH_P3, cls_call_t2["user_prompt"])
        self.assertNotIn(CHUNK_CLARIFY_P2, cls_call_t2["user_prompt"])
        # Kiểm tra Question Gen Turn 2 nhận chunk mới retrieved (CHUNK_CLARIFY_P2)
        q_call_t2 = [c for c in adapter.calls if c["phase"] == "QUESTION_GENERATION"][1]
        self.assertIn(CHUNK_CLARIFY_P2, q_call_t2["user_prompt"])

        # Turn 3: respond_turn -> PROBE (classifier uses Turn 2 evidence CHUNK_CLARIFY_P2, then retrieves CHUNK_CRITICAL_P8)
        r3 = orch.respond_turn(r2.next_state, "Quét mã vạch và ghi nhật ký bất biến.")
        self.assertEqual(r3.turn.strategy, "PROBE")
        self.assertEqual(len(retriever.calls), 3)
        cls_call_t3 = [c for c in adapter.calls if c["phase"] == "ANSWER_CLASSIFICATION"][1]
        self.assertIn(CHUNK_CLARIFY_P2, cls_call_t3["user_prompt"])

        # Turn 4: respond_turn -> MOVE_ON -> METHOD_AGENT (retrieves CHUNK_METHOD_P5)
        r4 = orch.respond_turn(r3.next_state, "Chúng em thừa nhận phạm vi thử nghiệm 2 cửa hàng cần mở rộng thêm.")
        self.assertEqual(r4.turn.strategy, "MOVE_ON")
        self.assertEqual(r4.turn.agent_role, "METHOD_AGENT")
        self.assertEqual(r4.next_state.current_topic, "methodology")
        self.assertEqual(len(retriever.calls), 4)
        self.assertEqual(r4.retrieved_chunks[0].chunk_id, CHUNK_METHOD_P5)

        # Tổng số Classifier calls = đúng 3 (1 lần cho mỗi respond_turn, không gọi 2 lần)
        cls_calls = [c for c in adapter.calls if c["phase"] == "ANSWER_CLASSIFICATION"]
        self.assertEqual(len(cls_calls), 3)

    def test_rejects_thesis_mismatch_empty_and_failed_retrieval_without_mock_fallback(self):
        # 1) Retrieval trả sai thesis_id
        wrong_thesis_retriever = _ScriptedRetriever(
            lambda **kw: RetrieveResponse(
                thesis_id="99999999-9999-4999-8999-999999999999",
                chunks=[self.rag_research],
            )
        )
        adapter = _IntegrationMockAdapter([])
        orch = DefenseOrchestrator(adapter=adapter, retriever_fn=wrong_thesis_retriever)
        snapshot = self.state.model_copy(deep=True)
        with self.assertRaises(RetrievalThesisMismatchError):
            orch.start_session(self.state)
        self.assertEqual(self.state, snapshot)
        self.assertEqual(len(adapter.calls), 0)

        # 2) Retrieval trả chunks rỗng -> không fallback sang mock
        empty_retriever = _ScriptedRetriever(
            lambda **kw: RetrieveResponse(thesis_id=kw["thesis_id"], chunks=[])
        )
        orch_empty = DefenseOrchestrator(adapter=adapter, retriever_fn=empty_retriever)
        with self.assertRaises(EmptyRetrievalResultError):
            orch_empty.start_session(self.state)
        self.assertEqual(len(adapter.calls), 0)

        # 3) Retrieval ném lỗi DB/Runtime -> trả RetrievalExecutionError và giữ nguyên state ở respond_turn
        failing_state = self.state.model_copy(deep=True)
        failing_state.turn_index = 1
        failing_state.last_retrieved_chunks = normalize_retrieved_chunks([self.rag_research])
        from app.models.state import TurnRecord

        failing_state.history = [
            TurnRecord(
                turn_id="t1",
                turn_index=1,
                agent_role="RESEARCH_AGENT",
                strategy="OPENING",
                raw_ai_question="Q1?",
            )
        ]
        adapter_cls_only = _IntegrationMockAdapter(
            [
                {
                    "classification": "PARTIAL",
                    "rationale": "Thiếu chi tiết",
                    "missing_aspects": ["chi tiết"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                }
            ]
        )

        def boom_retriever(**kw):
            raise ConnectionError("pgvector down")

        orch_boom = DefenseOrchestrator(adapter=adapter_cls_only, retriever_fn=boom_retriever)
        snap_before = failing_state.model_copy(deep=True)
        with self.assertRaises(RetrievalExecutionError):
            orch_boom.respond_turn(failing_state, "Trả lời ngắn.")
        self.assertEqual(failing_state, snap_before)

        # 4) Sinh câu hỏi thất bại (bad citation) sau khi retrieval mới thành công -> không cập nhật state
        ok_retriever = _ScriptedRetriever(
            lambda **kw: RetrieveResponse(thesis_id=kw["thesis_id"], chunks=[self.rag_clarify])
        )
        adapter_bad_q = _IntegrationMockAdapter(
            [
                {
                    "classification": "PARTIAL",
                    "rationale": "Thiếu chi tiết",
                    "missing_aspects": ["chi tiết"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                {
                    "raw_ai_question": "Câu hỏi trích dẫn sai?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_CLARIFY_P2,
                            "page_number": 99,
                            "snippet": "đối soát mã vạch",
                        }
                    ],
                },
            ]
        )
        orch_bad_q = DefenseOrchestrator(adapter=adapter_bad_q, retriever_fn=ok_retriever)
        with self.assertRaises(CitationValidationError):
            orch_bad_q.respond_turn(failing_state, "Trả lời ngắn.")
        self.assertEqual(failing_state, snap_before)

    def test_sanitizes_unresolved_issues_in_prompt_and_state(self):
        dirty_state = self.state.model_copy(deep=True)
        dirty_state.unresolved_issues = [
            "[research_problem] Sinh viên thực hiện: Nguyễn Thái Bình, liên hệ binh@example.com hoặc 0901234567"
        ]
        _, user_prompt = build_question_prompt(
            role="RESEARCH_AGENT",
            strategy="CLARIFY",
            domain_context=self.domain,
            retrieved_chunks=normalize_retrieved_chunks([self.rag_research]),
            state=dirty_state,
        )
        self.assertNotIn("Nguyễn Thái Bình", user_prompt)
        self.assertNotIn("binh@example.com", user_prompt)
        self.assertNotIn("0901234567", user_prompt)
        self.assertIn("[ĐÃ ẨN ĐỊNH DANH]", user_prompt)
        self.assertIn("[ĐÃ ẨN EMAIL]", user_prompt)
        self.assertIn("[ĐÃ ẨN SĐT]", user_prompt)

    def test_classifier_receives_evidence_after_500_chars_and_turn_citations(self):
        prefix = "Bối cảnh mở đầu nghiên cứu quản lý tồn kho bán lẻ vừa và nhỏ tại Việt Nam. " * 7  # > 500 chars
        self.assertGreater(len(prefix), 500)
        cited_tail = "SAI_LỆCH_QUAN_TRỌNG_Ở_KÝ_TỰ_550 giúp đánh giá trực tiếp độ chính xác dự báo."
        long_content = prefix + cited_tail
        self.assertLess(len(long_content), 700)

        long_chunk = RagRetrievedChunk(
            chunk_id=CHUNK_RESEARCH_P3,
            page_number=3,
            content=long_content,
            score=0.92,
        )
        retriever = _ScriptedRetriever(
            lambda **kw: RetrieveResponse(thesis_id=kw["thesis_id"], chunks=[long_chunk])
        )
        adapter = _IntegrationMockAdapter(
            [
                {
                    "raw_ai_question": "Chỉ số đánh giá độ chính xác dự báo hoạt động như thế nào?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_RESEARCH_P3,
                            "page_number": 3,
                            "snippet": cited_tail,
                        }
                    ],
                },
                {
                    "classification": "PARTIAL",
                    "rationale": "Chưa giải thích chỉ số ở đoạn sau ký tự 500",
                    "missing_aspects": ["ngưỡng sai lệch"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                {
                    "raw_ai_question": "Em hãy làm rõ ngưỡng sai lệch được dùng để đánh giá?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_RESEARCH_P3,
                            "page_number": 3,
                            "snippet": cited_tail,
                        }
                    ],
                },
            ]
        )
        orch = DefenseOrchestrator(adapter=adapter, retriever_fn=retriever, top_k=4)
        r1 = orch.start_session(self.state)
        orch.respond_turn(r1.next_state, "Hệ thống giúp giảm sai lệch tồn kho.")

        cls_call = [c for c in adapter.calls if c["phase"] == "ANSWER_CLASSIFICATION"][0]
        cls_prompt = cls_call["user_prompt"]
        # Bằng chứng sau ký tự 500 phải còn nguyên vẹn trong cả evidence_chunks và question_citations
        self.assertIn("SAI_LỆCH_QUAN_TRỌNG_Ở_KÝ_TỰ_550", cls_prompt)
        self.assertIn("question_citations", cls_prompt)
        self.assertIn("research_problem", cls_prompt)
        self.assertIn("RESEARCH_AGENT", cls_prompt)
        self.assertIn("OPENING", cls_prompt)

        # Kiểm tra ưu tiên chunk đã trích dẫn khi danh sách retrieved_chunks > 4
        from app.models.state import EvidenceChunk

        five_chunks = normalize_retrieved_chunks(
            [
                RagRetrievedChunk(chunk_id=CHUNK_CLARIFY_P2, page_number=2, content="A", score=0.99),
                RagRetrievedChunk(chunk_id=CHUNK_METHOD_P5, page_number=5, content="B", score=0.95),
                RagRetrievedChunk(chunk_id=CHUNK_CRITICAL_P8, page_number=8, content="C", score=0.90),
                RagRetrievedChunk(
                    chunk_id="66666666-6666-4666-8666-666666666666",
                    page_number=9,
                    content="D",
                    score=0.85,
                ),
                RagRetrievedChunk(chunk_id=CHUNK_RESEARCH_P3, page_number=3, content=long_content, score=0.40),
            ]
        )
        _, pri_prompt = build_classifier_prompt(
            current_question="Q?",
            student_answer="A",
            domain_context=self.domain,
            retrieved_chunks=five_chunks,
            current_evidence_chunks=[
                EvidenceChunk(chunk_id=CHUNK_RESEARCH_P3, page_number=3, snippet=cited_tail)
            ],
        )
        self.assertIn(CHUNK_RESEARCH_P3, pri_prompt)
        self.assertIn("SAI_LỆCH_QUAN_TRỌNG_Ở_KÝ_TỰ_550", pri_prompt)

    def test_smoke_d2_requires_real_domain_json_and_rejects_mismatch_before_gemini(self):
        from tests import smoke_d2_rag_integration

        self.assertEqual(smoke_d2_rag_integration.MAX_API_ATTEMPTS, 8)

        with patch.object(smoke_d2_rag_integration, "get_llm_adapter") as mock_get_adapter:
            # 1) Bắt buộc --domain-json, không tự tạo DomainContext mẫu
            with self.assertRaises(ValueError):
                smoke_d2_rag_integration.run_live_d2_smoke(thesis_id=THESIS_ID, domain_json=None)
            mock_get_adapter.assert_not_called()

            # 2) File không tồn tại
            with self.assertRaises(FileNotFoundError):
                smoke_d2_rag_integration.run_live_d2_smoke(
                    thesis_id=THESIS_ID,
                    domain_json="khong_ton_tai_domain.json",
                )
            mock_get_adapter.assert_not_called()

            with tempfile.TemporaryDirectory() as tmp:
                domain_file = Path(tmp) / "domain.json"
                domain_file.write_text(self.domain.model_dump_json(), encoding="utf-8")

                # 3) Mismatch giữa --thesis-id và DomainContext.thesis_id -> reject trước khi gọi Gemini (không ghi đè)
                other_id = "99999999-9999-4999-8999-999999999999"
                with self.assertRaises(ValueError):
                    smoke_d2_rag_integration.run_live_d2_smoke(
                        thesis_id=other_id,
                        domain_json=str(domain_file),
                    )
                mock_get_adapter.assert_not_called()

                # 4) Mismatch giữa thesis_id trong DB và DomainContext.thesis_id khi không truyền --thesis-id
                with patch.object(
                    smoke_d2_rag_integration,
                    "_discover_ingested_thesis",
                    return_value=other_id,
                ):
                    with self.assertRaises(ValueError):
                        smoke_d2_rag_integration.run_live_d2_smoke(domain_json=str(domain_file))
                mock_get_adapter.assert_not_called()

                # 5) DB chưa có dữ liệu -> RuntimeError trước khi gọi Gemini
                with patch.object(
                    smoke_d2_rag_integration,
                    "_discover_ingested_thesis",
                    return_value=None,
                ):
                    with self.assertRaises(RuntimeError):
                        smoke_d2_rag_integration.run_live_d2_smoke(domain_json=str(domain_file))
                mock_get_adapter.assert_not_called()

                # 6) DomainContext sai schema (thiếu trường bắt buộc) -> InputValidationError trước khi gọi Gemini
                bad_file = Path(tmp) / "bad_domain.json"
                bad_data = self.domain.model_dump()
                del bad_data["summary"]
                bad_file.write_text(json.dumps(bad_data), encoding="utf-8")
                with self.assertRaises(InputValidationError):
                    smoke_d2_rag_integration.run_live_d2_smoke(
                        thesis_id=THESIS_ID,
                        domain_json=str(bad_file),
                    )
                mock_get_adapter.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
