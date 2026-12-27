import json
import sys
import unittest
import uuid
from pathlib import Path
from typing import Any, Dict, List

from fastapi.testclient import TestClient

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import (
    BaseLLMAdapter,
    LLMResponse,
    LLMResponseValidationError,
    LLMTimeoutError,
    LLMTransientError,
    TechnicalLogger,
)
from app.agents.router import get_adapter_factory, get_retriever_fn
from app.main import app
from app.models.state import TechnicalLogRecord
from app.rag.pipeline import RetrieveResponse
from app.rag.vector_store import RetrievedChunk as RagRetrievedChunk

THESIS_ID = "11111111-1111-4111-8111-111111111111"
SESSION_ID = "aaaa1111-1111-4111-8111-111111111111"
CHUNK_RESEARCH_P3 = "5ec46d9a-e257-472c-a4d4-34a0f437dc8c"
CHUNK_CLARIFY_P2 = "00e2384e-5dca-481d-af77-3a1f425b0b09"
CHUNK_METHOD_P5 = "a10f22c1-a1c6-4d1f-8b67-5ae95aea9604"


def _sample_domain(thesis_id: str = THESIS_ID) -> Dict[str, Any]:
    return {
        "thesis_id": thesis_id,
        "field": "Hệ thống thông tin quản lý",
        "topic": "Hệ thống quản lý tồn kho ứng dụng dự báo nhu cầu bằng XGBoost",
        "technologies": ["Python", "FastAPI", "PostgreSQL", "XGBoost"],
        "methodology": "Design Science Research kết hợp thực nghiệm đối chứng",
        "key_objectives": ["Giảm sai lệch dữ liệu tồn kho bằng đối soát mã vạch"],
        "summary": "Hệ thống quản lý tồn kho thông minh và dự báo nhu cầu bằng XGBoost.",
    }


class _StatelessScriptedAdapter(BaseLLMAdapter):
    """Adapter tạo instance mới mỗi request, đọc kịch bản từ queue dùng chung."""

    def __init__(self, script_queue: List[object], technical_logger: TechnicalLogger) -> None:
        super().__init__(technical_logger=technical_logger)
        self._queue = script_queue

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
        if not self._queue:
            raise AssertionError("Hết dữ liệu kịch bản cho _StatelessScriptedAdapter")
        item = self._queue.pop(0)

        # Hỗ trợ mô phỏng retry: {"retry_once_then": {...}} ghi nhận attempt 1 FAILED + attempt 2 SUCCESS
        if isinstance(item, dict) and "retry_once_then" in item:
            self.technical_logger.record(
                TechnicalLogRecord(
                    call_id=str(uuid.uuid4()),
                    model_name="mock-gemini-live",
                    input_tokens=None,
                    output_tokens=None,
                    latency_ms=120,
                    phase=phase,
                    attempt=1,
                    status="FAILED",
                    error_code="LLM_RATE_LIMIT",
                    agent_role=agent_role,
                    strategy=strategy,
                )
            )
            payload = item["retry_once_then"]
            call_id = str(uuid.uuid4())
            resp = LLMResponse(
                call_id=call_id,
                text=payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False),
                model_name="mock-gemini-live",
                input_tokens=310,
                output_tokens=64,
                latency_ms=210,
                attempt=2,
            )
            self.technical_logger.record(
                TechnicalLogRecord(
                    call_id=call_id,
                    model_name=resp.model_name,
                    input_tokens=resp.input_tokens,
                    output_tokens=resp.output_tokens,
                    latency_ms=resp.latency_ms,
                    phase=phase,
                    attempt=2,
                    status="SUCCESS",
                    agent_role=agent_role,
                    strategy=strategy,
                )
            )
            return resp

        if isinstance(item, Exception):
            self.technical_logger.record(
                TechnicalLogRecord(
                    call_id=str(uuid.uuid4()),
                    model_name="mock-gemini-live",
                    input_tokens=None,
                    output_tokens=None,
                    latency_ms=45,
                    phase=phase,
                    attempt=1,
                    status="FAILED",
                    error_code=getattr(item, "error_code", "LLM_ERROR"),
                    agent_role=agent_role,
                    strategy=strategy,
                )
            )
            raise item

        text = item if isinstance(item, str) else json.dumps(item, ensure_ascii=False)
        call_id = str(uuid.uuid4())
        resp = LLMResponse(
            call_id=call_id,
            text=text,
            model_name="mock-gemini-live",
            input_tokens=250 if phase == "QUESTION_GENERATION" else 180,
            output_tokens=55 if phase == "QUESTION_GENERATION" else 40,
            latency_ms=110,
            attempt=1,
        )
        self.technical_logger.record(
            TechnicalLogRecord(
                call_id=call_id,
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
        )
        return resp


class TestDefenseAPI(unittest.TestCase):
    def setUp(self):
        app.dependency_overrides.clear()
        self.client = TestClient(app)
        self.adapter_instances: List[BaseLLMAdapter] = []
        self.script_queue: List[object] = []

        self.rag_research = RagRetrievedChunk(
            chunk_id=CHUNK_RESEARCH_P3,
            page_number=3,
            content="Việc ghi nhận nhập xuất kho thủ công thường dẫn đến chênh lệch giữa số liệu trên phần mềm và số lượng thực tế tại kho.",
            score=0.84,
        )
        self.rag_clarify = RagRetrievedChunk(
            chunk_id=CHUNK_CLARIFY_P2,
            page_number=2,
            content="Bài toán cốt lõi là giảm sai lệch dữ liệu tồn kho thông qua cơ chế đối soát mã vạch và nhật ký biến động bất biến.",
            score=0.89,
        )
        self.rag_method = RagRetrievedChunk(
            chunk_id=CHUNK_METHOD_P5,
            page_number=5,
            content="Phương pháp nghiên cứu: Design Science Research kết hợp thực nghiệm đối chứng trên dữ liệu bán hàng lịch sử 24 tháng.",
            score=0.91,
        )

    def tearDown(self):
        app.dependency_overrides.clear()

    def _wire_dependencies(self, retriever_fn=None):
        def _adapter_factory(tlog: TechnicalLogger) -> BaseLLMAdapter:
            inst = _StatelessScriptedAdapter(self.script_queue, technical_logger=tlog)
            self.adapter_instances.append(inst)
            return inst

        def _default_retriever(*, thesis_id: str, query: str, top_k: int = 4) -> RetrieveResponse:
            if "phương pháp nghiên cứu quy trình thiết kế" in query:
                return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_method])
            if "chi tiết cơ chế" in query:
                return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_clarify])
            return RetrieveResponse(thesis_id=thesis_id, chunks=[self.rag_research])

        app.dependency_overrides[get_adapter_factory] = lambda: _adapter_factory
        app.dependency_overrides[get_retriever_fn] = lambda: (retriever_fn or _default_retriever)

    def _start_valid_session(self) -> Dict[str, Any]:
        self.script_queue.append(
            {
                "raw_ai_question": "Đề tài giải quyết vấn đề sai lệch tồn kho nào tại cửa hàng?",
                "evidence_chunks": [
                    {
                        "chunk_id": CHUNK_RESEARCH_P3,
                        "page_number": 3,
                        "snippet": "chênh lệch giữa số liệu trên phần mềm và số lượng thực tế tại kho",
                    }
                ],
            }
        )
        resp = self.client.post(
            "/defense/start",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "condition": "C",
                "max_followups_per_topic": 3,
                "domain_context": _sample_domain(),
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()

    def test_health_route_preserved(self):
        resp = self.client.get("/health")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["service"], "ai-service")

    def test_start_respond_multi_turn_roundtrip_stateless_recovery_and_assessment_mapping(self):
        self._wire_dependencies()
        start_data = self._start_valid_session()

        self.assertEqual(start_data["session_id"], SESSION_ID)
        self.assertEqual(start_data["turn_index"], 1)
        self.assertEqual(start_data["agent_role"], "RESEARCH_AGENT")
        self.assertEqual(start_data["strategy"], "OPENING")
        self.assertEqual(start_data["state_snapshot"]["schema_version"], 1)
        self.assertEqual(start_data["state_snapshot"]["current_turn_id"], start_data["turn_id"])
        self.assertEqual(len(start_data["tech_logs"]), 1)
        self.assertEqual(start_data["tech_log"]["call_id"], start_data["tech_logs"][0]["call_id"])

        # Serialize/deserialize snapshot round-trip qua JSON (như Backend lưu JSONB)
        persisted_snapshot_json = json.dumps(start_data["state_snapshot"], ensure_ascii=False)
        restored_snapshot = json.loads(persisted_snapshot_json)

        # Turn 2: PARTIAL -> M2_PARTIAL, CLARIFY + retry trên Generator để kiểm tra tech_logs
        self.script_queue.extend(
            [
                {
                    "classification": "PARTIAL",
                    "rationale": "Thiếu cơ chế đối soát mã vạch",
                    "missing_aspects": ["đối soát mã vạch"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                {
                    "retry_once_then": {
                        "raw_ai_question": "Cơ chế đối soát mã vạch giảm sai lệch tồn kho như thế nào?",
                        "evidence_chunks": [
                            {
                                "chunk_id": CHUNK_CLARIFY_P2,
                                "page_number": 2,
                                "snippet": "cơ chế đối soát mã vạch và nhật ký biến động bất biến",
                            }
                        ],
                    }
                },
            ]
        )
        r2 = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Hệ thống dùng phần mềm kiểm kê.",
                "input_mode": "CHAT",
                "state_snapshot": restored_snapshot,
            },
        )
        self.assertEqual(r2.status_code, 200, r2.text)
        d2 = r2.json()
        self.assertEqual(d2["turn_index"], 2)
        self.assertFalse(d2["should_end_session"])
        self.assertEqual(d2["answer_assessment"], "M2_PARTIAL")
        self.assertEqual(d2["strategy"], "CLARIFY")
        self.assertEqual(d2["agent_role"], "RESEARCH_AGENT")
        # Request 2 có 3 tech_logs: 1 classifier SUCCESS + 1 generator FAILED (retry) + 1 generator SUCCESS
        self.assertEqual(len(d2["tech_logs"]), 3)
        self.assertEqual([x["phase"] for x in d2["tech_logs"]], [
            "ANSWER_CLASSIFICATION",
            "QUESTION_GENERATION",
            "QUESTION_GENERATION",
        ])
        self.assertEqual([x["attempt"] for x in d2["tech_logs"]], [1, 1, 2])
        self.assertEqual(d2["tech_log"]["call_id"], d2["tech_logs"][2]["call_id"])
        self.assertEqual(len({x["call_id"] for x in d2["tech_logs"]}), 3)

        # Turn 3: ADEQUATE -> M1_ADEQUATE, MOVE_ON -> METHOD_AGENT (dùng adapter instance mới)
        self.script_queue.extend(
            [
                {
                    "classification": "ADEQUATE",
                    "rationale": "Giải thích rõ đối soát mã vạch",
                    "missing_aspects": [],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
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
        snap2 = json.loads(json.dumps(d2["state_snapshot"], ensure_ascii=False))
        r3 = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": d2["next_turn_id"],
                "student_answer": "Quét mã vạch và ghi nhận vào nhật ký bất biến.",
                "input_mode": "VOICE",
                "state_snapshot": snap2,
            },
        )
        self.assertEqual(r3.status_code, 200, r3.text)
        d3 = r3.json()
        self.assertEqual(d3["turn_index"], 3)
        self.assertFalse(d3["should_end_session"])
        self.assertEqual(d3["answer_assessment"], "M1_ADEQUATE")
        self.assertEqual(d3["strategy"], "MOVE_ON")
        self.assertEqual(d3["agent_role"], "METHOD_AGENT")
        self.assertEqual(len(d3["tech_logs"]), 2)
        # 3 requests -> 3 adapter instances độc lập (không giữ RAM chung)
        self.assertEqual(len(self.adapter_instances), 3)
        self.assertNotEqual(id(self.adapter_instances[0]), id(self.adapter_instances[1]))
        self.assertNotEqual(id(self.adapter_instances[1]), id(self.adapter_instances[2]))

        # Kiểm tra các nhãn ánh xạ còn lại (M3_VAGUE, M4_EVASIVE, M5_CONTRADICTORY)
        snap_current = d3["state_snapshot"]
        for internal_label, expected_public, expected_strategy in (
            ("VAGUE", "M3_VAGUE", "CLARIFY"),
            ("EVASIVE", "M4_EVASIVE", "CLARIFY"),
            ("CONTRADICTORY", "M5_CONTRADICTORY", "PROBE"),
        ):
            self.script_queue.extend(
                [
                    {
                        "classification": internal_label,
                        "rationale": f"Nhãn {internal_label}",
                        "missing_aspects": ["chi tiết"],
                        "probe_opportunities": [],
                        "contradiction_detected": internal_label == "CONTRADICTORY",
                    },
                    {
                        "raw_ai_question": "Em hãy làm rõ phần thiết kế thực nghiệm đối chứng?",
                        "evidence_chunks": [
                            {
                                "chunk_id": CHUNK_METHOD_P5,
                                "page_number": 5,
                                "snippet": "Design Science Research kết hợp thực nghiệm đối chứng",
                            }
                        ],
                    },
                ]
            )
            rr = self.client.post(
                "/defense/respond",
                json={
                    "session_id": SESSION_ID,
                    "thesis_id": THESIS_ID,
                    "turn_id": snap_current["current_turn_id"],
                    "student_answer": "Câu trả lời kiểm thử.",
                    "input_mode": "CHAT",
                    "state_snapshot": snap_current,
                },
            )
            self.assertEqual(rr.status_code, 200, rr.text)
            dd = rr.json()
            self.assertEqual(dd["answer_assessment"], expected_public)
            self.assertEqual(dd["strategy"], expected_strategy)
            self.assertFalse(dd["should_end_session"])
            snap_current = dd["state_snapshot"]

    def test_rejects_invalid_ids_missing_or_corrupt_snapshot_answered_turn_and_history_errors(self):
        self._wire_dependencies()
        start_data = self._start_valid_session()
        valid_snap = start_data["state_snapshot"]

        # 1) Sai session_id / thesis_id / turn_id
        other_uuid = "99999999-9999-4999-8999-999999999999"
        r_bad_sess = self.client.post(
            "/defense/respond",
            json={
                "session_id": other_uuid,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_bad_sess.status_code, 400)
        self.assertEqual(r_bad_sess.json()["error"]["code"], "STATE_ID_MISMATCH")

        r_bad_thesis = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": other_uuid,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_bad_thesis.status_code, 400)
        self.assertEqual(r_bad_thesis.json()["error"]["code"], "STATE_ID_MISMATCH")

        r_turn_conflict = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": other_uuid,
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_turn_conflict.status_code, 409)
        self.assertEqual(r_turn_conflict.json()["error"]["code"], "TURN_CONFLICT")

        # 2) Thiếu snapshot hoặc sai schema_version
        r_missing_snap = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
            },
        )
        self.assertEqual(r_missing_snap.status_code, 400)
        self.assertEqual(r_missing_snap.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        bad_ver_snap = json.loads(json.dumps(valid_snap))
        bad_ver_snap["schema_version"] = 2
        r_bad_ver = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": bad_ver_snap,
            },
        )
        self.assertEqual(r_bad_ver.status_code, 400)
        self.assertEqual(r_bad_ver.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        # 3) Turn đã trả lời -> 409 TURN_ALREADY_ANSWERED
        answered_snap = json.loads(json.dumps(valid_snap))
        answered_snap["state"]["history"][0]["student_answer"] = "Đã trả lời rồi"
        r_answered = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời lại.",
                "input_mode": "CHAT",
                "state_snapshot": answered_snap,
            },
        )
        self.assertEqual(r_answered.status_code, 409)
        self.assertEqual(r_answered.json()["error"]["code"], "TURN_ALREADY_ANSWERED")

        # 4) Lịch sử không hợp lệ: trùng turn_id, turn trước chưa trả lời, thiếu RAG context, condition != C
        dup_snap = json.loads(json.dumps(valid_snap))
        turn2_dup = json.loads(json.dumps(dup_snap["state"]["history"][0]))
        turn2_dup["turn_index"] = 2
        dup_snap["state"]["history"][0]["student_answer"] = "A1"
        dup_snap["state"]["history"].append(turn2_dup)
        dup_snap["state"]["turn_index"] = 2
        r_dup = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "A2.",
                "input_mode": "CHAT",
                "state_snapshot": dup_snap,
            },
        )
        self.assertEqual(r_dup.status_code, 400)
        self.assertEqual(r_dup.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        no_rag_snap = json.loads(json.dumps(valid_snap))
        no_rag_snap["state"]["last_retrieved_chunks"] = []
        r_no_rag = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "A.",
                "input_mode": "CHAT",
                "state_snapshot": no_rag_snap,
            },
        )
        self.assertEqual(r_no_rag.status_code, 400)
        self.assertEqual(r_no_rag.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        # 5) Start với condition A hoặc max_followups > 3 -> 400 INVALID_INPUT
        r_bad_start = self.client.post(
            "/defense/start",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "condition": "A",
                "max_followups_per_topic": 5,
                "domain_context": _sample_domain(),
            },
        )
        self.assertEqual(r_bad_start.status_code, 400)
        self.assertEqual(r_bad_start.json()["error"]["code"], "INVALID_INPUT")

    def test_retrieval_llm_and_citation_failures_preserve_logs_without_secret_leaks(self):
        # 1) Retrieval rỗng trên /defense/start -> 422 RAG_EMPTY_CHUNKS
        self._wire_dependencies(
            retriever_fn=lambda **kw: RetrieveResponse(thesis_id=kw["thesis_id"], chunks=[])
        )
        r_empty = self.client.post(
            "/defense/start",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "condition": "C",
                "max_followups_per_topic": 3,
                "domain_context": _sample_domain(),
            },
        )
        self.assertEqual(r_empty.status_code, 422)
        self.assertEqual(r_empty.json()["error"]["code"], "RAG_EMPTY_CHUNKS")

        # 2) Retrieval sai thesis_id -> 502 RAG_THESIS_MISMATCH
        self._wire_dependencies(
            retriever_fn=lambda **kw: RetrieveResponse(
                thesis_id="99999999-9999-4999-8999-999999999999",
                chunks=[self.rag_research],
            )
        )
        r_mismatch = self.client.post(
            "/defense/start",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "condition": "C",
                "max_followups_per_topic": 3,
                "domain_context": _sample_domain(),
            },
        )
        self.assertEqual(r_mismatch.status_code, 502)
        self.assertEqual(r_mismatch.json()["error"]["code"], "RAG_THESIS_MISMATCH")

        # 3) Thiết lập phiên hợp lệ, sau đó kiểm tra các lỗi trên /defense/respond bảo toàn tech_logs
        self._wire_dependencies()
        start_data = self._start_valid_session()
        valid_snap = start_data["state_snapshot"]

        # 3a) Timeout khi sinh câu hỏi (sau khi classifier đã chạy xong) -> 504 LLM_TIMEOUT, giữ đủ 2 tech_logs
        self.script_queue.extend(
            [
                {
                    "classification": "PARTIAL",
                    "rationale": "Thiếu chi tiết",
                    "missing_aspects": ["mã vạch"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                LLMTimeoutError("secret_key_AIza_internal_prompt_should_not_leak"),
            ]
        )
        r_timeout = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời ngắn.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_timeout.status_code, 504)
        body_to = r_timeout.json()
        self.assertEqual(body_to["error"]["code"], "LLM_TIMEOUT")
        self.assertNotIn("AIza", json.dumps(body_to))
        self.assertNotIn("Traceback", json.dumps(body_to))
        self.assertEqual(len(body_to["tech_logs"]), 2)
        self.assertEqual(body_to["tech_logs"][0]["phase"], "ANSWER_CLASSIFICATION")
        self.assertEqual(body_to["tech_logs"][0]["status"], "SUCCESS")
        self.assertEqual(body_to["tech_logs"][1]["phase"], "QUESTION_GENERATION")
        self.assertEqual(body_to["tech_logs"][1]["status"], "FAILED")
        self.assertEqual(body_to["tech_logs"][1]["error_code"], "LLM_TIMEOUT")

        # 3b) Rate limit (429) -> 429 LLM_RATE_LIMIT
        self.script_queue.append(
            LLMTransientError("429 resource exhausted", error_code="LLM_RATE_LIMIT")
        )
        r_rl = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_rl.status_code, 429)
        self.assertEqual(r_rl.json()["error"]["code"], "LLM_RATE_LIMIT")
        self.assertEqual(len(r_rl.json()["tech_logs"]), 1)

        # 3c) Invalid LLM JSON -> 502 INVALID_LLM_OUTPUT
        self.script_queue.append(LLMResponseValidationError("bad schema"))
        r_bad_llm = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_bad_llm.status_code, 502)
        self.assertEqual(r_bad_llm.json()["error"]["code"], "INVALID_LLM_OUTPUT")

        # 3d) Citation sai khi sinh câu hỏi -> 502 CITATION_VALIDATION_FAILED, giữ nguyên 2 tech_logs
        self.script_queue.extend(
            [
                {
                    "classification": "PARTIAL",
                    "rationale": "Thiếu chi tiết",
                    "missing_aspects": ["mã vạch"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                {
                    "raw_ai_question": "Câu hỏi trích dẫn sai trang?",
                    "evidence_chunks": [
                        {
                            "chunk_id": CHUNK_CLARIFY_P2,
                            "page_number": 99,
                            "snippet": "cơ chế đối soát mã vạch",
                        }
                    ],
                },
            ]
        )
        r_bad_cit = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_bad_cit.status_code, 502)
        body_cit = r_bad_cit.json()
        self.assertEqual(body_cit["error"]["code"], "CITATION_VALIDATION_FAILED")
        self.assertEqual(len(body_cit["tech_logs"]), 2)

    def test_strict_snapshot_validation_rejects_missing_fields_float_bool_counters(self):
        from app.models.state import SharedState

        # Giữ default khi khởi tạo SharedState mới trong Python
        fresh = SharedState(session_id=SESSION_ID, thesis_id=THESIS_ID)
        self.assertEqual(fresh.condition, "C")
        self.assertEqual(fresh.current_topic, "research_problem")

        self._wire_dependencies()
        start_data = self._start_valid_session()
        base_snap = start_data["state_snapshot"]

        def _post_snap(snap: Dict[str, Any]):
            return self.client.post(
                "/defense/respond",
                json={
                    "session_id": SESSION_ID,
                    "thesis_id": THESIS_ID,
                    "turn_id": start_data["turn_id"],
                    "student_answer": "Trả lời kiểm thử.",
                    "input_mode": "CHAT",
                    "state_snapshot": snap,
                },
            )

        # 1) Thiếu các fields bắt buộc (current_topic, unresolved_issues, condition, domain_context.summary, TurnRecord keys)
        for missing_state_key in (
            "current_topic",
            "unresolved_issues",
            "condition",
            "asked_topics",
            "resolved_topics",
        ):
            snap = json.loads(json.dumps(base_snap))
            del snap["state"][missing_state_key]
            r = _post_snap(snap)
            self.assertEqual(r.status_code, 400, f"Phải từ chối thiếu {missing_state_key}")
            self.assertEqual(r.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        snap_no_summary = json.loads(json.dumps(base_snap))
        del snap_no_summary["state"]["domain_context"]["summary"]
        r_no_summary = _post_snap(snap_no_summary)
        self.assertEqual(r_no_summary.status_code, 400)
        self.assertEqual(r_no_summary.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        for missing_turn_key in ("evidence_chunks", "student_answer"):
            snap_turn = json.loads(json.dumps(base_snap))
            del snap_turn["state"]["history"][0][missing_turn_key]
            r_turn = _post_snap(snap_turn)
            self.assertEqual(r_turn.status_code, 400, f"Phải từ chối TurnRecord thiếu {missing_turn_key}")
            self.assertEqual(r_turn.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        # 2) schema_version float/bool
        for bad_ver in (1.0, True):
            snap_ver = json.loads(json.dumps(base_snap))
            snap_ver["schema_version"] = bad_ver
            r_ver = _post_snap(snap_ver)
            self.assertEqual(r_ver.status_code, 400, f"Phải từ chối schema_version={bad_ver!r}")
            self.assertEqual(r_ver.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        # 3) Counter sai kiểu (bool / float / numeric string)
        for counter_key, bad_val in (
            ("turn_index", True),
            ("turn_index", 1.0),
            ("followups_on_current_topic", False),
            ("followups_on_current_topic", "0"),
            ("max_followups_per_topic", 3.0),
        ):
            snap_cnt = json.loads(json.dumps(base_snap))
            snap_cnt["state"][counter_key] = bad_val
            r_cnt = _post_snap(snap_cnt)
            self.assertEqual(r_cnt.status_code, 400, f"Phải từ chối {counter_key}={bad_val!r}")
            self.assertEqual(r_cnt.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

        snap_turn_idx = json.loads(json.dumps(base_snap))
        snap_turn_idx["state"]["history"][0]["turn_index"] = 1.0
        r_tidx = _post_snap(snap_turn_idx)
        self.assertEqual(r_tidx.status_code, 400)
        self.assertEqual(r_tidx.json()["error"]["code"], "INVALID_STATE_SNAPSHOT")

    def test_downstream_value_error_and_unknown_exception_hide_secrets_and_keep_tech_logs(self):
        self._wire_dependencies()
        start_data = self._start_valid_session()
        valid_snap = start_data["state_snapshot"]

        sentinel = "SENTINEL_DB_PASSWORD_SHOULD_NOT_LEAK_98765"

        # 1) ValueError phát sinh ở tầng downstream sau khi Classifier đã chạy -> 500 INTERNAL_ERROR, không lộ sentinel
        self.script_queue.extend(
            [
                {
                    "classification": "PARTIAL",
                    "rationale": "Thiếu cơ chế đối soát",
                    "missing_aspects": ["đối soát mã vạch"],
                    "probe_opportunities": [],
                    "contradiction_detected": False,
                },
                ValueError(f"internal parse failure with {sentinel}"),
            ]
        )
        r_val_err = self.client.post(
            "/defense/respond",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "turn_id": start_data["turn_id"],
                "student_answer": "Trả lời ngắn.",
                "input_mode": "CHAT",
                "state_snapshot": valid_snap,
            },
        )
        self.assertEqual(r_val_err.status_code, 500)
        body_val = r_val_err.json()
        self.assertEqual(body_val["error"]["code"], "INTERNAL_ERROR")
        self.assertNotIn(sentinel, json.dumps(body_val))
        self.assertEqual(len(body_val["tech_logs"]), 2)
        self.assertEqual(body_val["tech_logs"][0]["phase"], "ANSWER_CLASSIFICATION")
        self.assertEqual(body_val["tech_logs"][1]["phase"], "QUESTION_GENERATION")

        # 2) Exception không xác định trên /defense/start -> 500 INTERNAL_ERROR, không lộ sentinel
        self.script_queue.append(RuntimeError(f"unexpected crash {sentinel}"))
        r_unk = self.client.post(
            "/defense/start",
            json={
                "session_id": SESSION_ID,
                "thesis_id": THESIS_ID,
                "condition": "C",
                "max_followups_per_topic": 3,
                "domain_context": _sample_domain(),
            },
        )
        self.assertEqual(r_unk.status_code, 500)
        body_unk = r_unk.json()
        self.assertEqual(body_unk["error"]["code"], "INTERNAL_ERROR")
        self.assertNotIn(sentinel, json.dumps(body_unk))
        self.assertEqual(len(body_unk["tech_logs"]), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
