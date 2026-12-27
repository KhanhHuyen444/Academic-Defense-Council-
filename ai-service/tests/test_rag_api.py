import json
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import patch

from fastapi.testclient import TestClient

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import (
    BaseLLMAdapter,
    LLMAuthenticationError,
    LLMResponse,
    LLMTimeoutError,
    LLMTransientError,
    TechnicalLogger,
)
from app.main import app
from app.models.state import DomainContext
from app.rag.pdf_parser import PageContent
from app.rag.pipeline import (
    EmbeddingValidationError,
    IngestResponse,
    InvalidPDFError,
    RetrieveResponse,
    ingest_document,
    retrieve_chunks,
)
from app.rag.router import get_allowed_pdf_roots, get_ingest_fn, get_retrieve_fn
from app.rag.vector_store import RetrievedChunk as RagRetrievedChunk

THESIS_A = "11111111-1111-4111-8111-111111111111"
THESIS_B = "22222222-2222-4222-8222-222222222222"


class _FakeEmbedder:
    def __init__(self, dim: int = 384) -> None:
        self._dim = dim

    def embed_texts(self, texts: List[str], **_kw) -> List[List[float]]:
        return [[0.1] * self._dim for _ in texts]

    def embed_query(self, _query: str, **_kw) -> List[float]:
        return [0.1] * self._dim


class _MockLLMAdapter(BaseLLMAdapter):
    def __init__(self, outcomes: List[object]) -> None:
        super().__init__(technical_logger=TechnicalLogger())
        self._outcomes = list(outcomes)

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
        nxt = self._outcomes.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        text = nxt if isinstance(nxt, str) else json.dumps(nxt, ensure_ascii=False)
        return LLMResponse(
            call_id=str(uuid.uuid4()),
            text=text,
            model_name="mock-gemini",
            input_tokens=100,
            output_tokens=40,
            latency_ms=25,
        )


class _FakePsycopgOpError(Exception):
    __module__ = "psycopg"


class TestRAGAPI(unittest.TestCase):
    def setUp(self):
        app.dependency_overrides.clear()
        self.client = TestClient(app)

    def tearDown(self):
        app.dependency_overrides.clear()

    def test_ingest_and_retrieve_success_contracts_and_default_top_k(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            pdf_file = root / "thesis_sample.pdf"
            pdf_file.write_bytes(b"%PDF-1.4\n%sample test pdf\n")

            seen_ingest: Dict[str, Any] = {}
            seen_retrieve: Dict[str, Any] = {}

            def _fake_ingest(*, thesis_id: str, file_path: str) -> IngestResponse:
                seen_ingest["thesis_id"] = thesis_id
                seen_ingest["file_path"] = file_path
                return IngestResponse(
                    thesis_id=thesis_id,
                    status="READY",
                    total_pages=12,
                    total_chunks=24,
                    domain_context=DomainContext(
                        thesis_id=thesis_id,
                        field="Hệ thống thông tin quản lý",
                        topic="Dự báo nhu cầu tồn kho bằng XGBoost",
                        technologies=["Python", "FastAPI", "PostgreSQL"],
                        methodology="Design Science Research",
                        key_objectives=["Giảm sai lệch tồn kho"],
                        summary="Tóm tắt nghiên cứu dự báo nhu cầu và quản lý tồn kho.",
                    ),
                )

            def _fake_retrieve(*, thesis_id: str, query: str, top_k: int = 4) -> RetrieveResponse:
                seen_retrieve["thesis_id"] = thesis_id
                seen_retrieve["query"] = query
                seen_retrieve["top_k"] = top_k
                return RetrieveResponse(
                    thesis_id=thesis_id,
                    chunks=[
                        RagRetrievedChunk(
                            chunk_id="a10f22c1-a1c6-4d1f-8b67-5ae95aea9604",
                            page_number=5,
                            content="Nội dung phương pháp Design Science Research",
                            score=0.89,
                        )
                    ],
                )

            app.dependency_overrides[get_allowed_pdf_roots] = lambda: [root]
            app.dependency_overrides[get_ingest_fn] = lambda: _fake_ingest
            app.dependency_overrides[get_retrieve_fn] = lambda: _fake_retrieve

            r_in = self.client.post(
                "/rag/ingest",
                json={"thesis_id": THESIS_A.upper(), "file_path": str(pdf_file)},
            )
            self.assertEqual(r_in.status_code, 200, r_in.text)
            in_json = r_in.json()
            self.assertEqual(in_json["thesis_id"], THESIS_A)
            self.assertEqual(in_json["status"], "READY")
            self.assertEqual(in_json["total_pages"], 12)
            self.assertEqual(in_json["total_chunks"], 24)
            self.assertEqual(set(in_json["domain_context"].keys()), {
                "thesis_id",
                "field",
                "topic",
                "technologies",
                "methodology",
                "key_objectives",
                "summary",
            })
            self.assertEqual(seen_ingest["thesis_id"], THESIS_A)

            # Mặc định top_k=4 khi không truyền
            r_ret = self.client.post(
                "/rag/retrieve",
                json={"thesis_id": THESIS_A.upper(), "query": "phương pháp nghiên cứu"},
            )
            self.assertEqual(r_ret.status_code, 200, r_ret.text)
            ret_json = r_ret.json()
            self.assertEqual(ret_json["thesis_id"], THESIS_A)
            self.assertEqual(len(ret_json["chunks"]), 1)
            self.assertEqual(seen_retrieve["top_k"], 4)

    def test_validation_rejects_bad_ids_paths_pdf_header_query_and_top_k(self):
        with tempfile.TemporaryDirectory() as tmp:
            allowed_dir = Path(tmp, "allowed").resolve()
            outside_dir = Path(tmp, "outside").resolve()
            allowed_dir.mkdir(parents=True)
            outside_dir.mkdir(parents=True)

            secret_pdf = outside_dir / "private.pdf"
            secret_pdf.write_bytes(b"%PDF-1.4\nsecret")
            bad_ext = allowed_dir / "notes.txt"
            bad_ext.write_text("not a pdf", encoding="utf-8")
            fake_pdf = allowed_dir / "fake.pdf"
            fake_pdf.write_text("NOT_A_REAL_PDF_HEADER", encoding="utf-8")

            app.dependency_overrides[get_allowed_pdf_roots] = lambda: [allowed_dir]

            # 1) Nil/invalid thesis_id
            for bad_id in ("00000000-0000-0000-0000-000000000000", "invalid-uuid"):
                r1 = self.client.post(
                    "/rag/ingest",
                    json={"thesis_id": bad_id, "file_path": str(allowed_dir / "x.pdf")},
                )
                self.assertEqual(r1.status_code, 400)
                self.assertEqual(r1.json()["error"]["code"], "INVALID_INPUT")

                r2 = self.client.post(
                    "/rag/retrieve",
                    json={"thesis_id": bad_id, "query": "test"},
                )
                self.assertEqual(r2.status_code, 400)
                self.assertEqual(r2.json()["error"]["code"], "INVALID_INPUT")

            # 2) File nằm ngoài thư mục dữ liệu được phép (traversal / outside) -> 403, không lộ path
            r_out = self.client.post(
                "/rag/ingest",
                json={"thesis_id": THESIS_A, "file_path": str(secret_pdf)},
            )
            self.assertEqual(r_out.status_code, 403)
            self.assertEqual(r_out.json()["error"]["code"], "FORBIDDEN_FILE_PATH")
            self.assertNotIn(str(outside_dir), json.dumps(r_out.json()))

            r_trav = self.client.post(
                "/rag/ingest",
                json={"thesis_id": THESIS_A, "file_path": str(allowed_dir / ".." / "outside" / "private.pdf")},
            )
            self.assertEqual(r_trav.status_code, 403)

            # 3) File không tồn tại trong thư mục được phép -> 404, không lộ path
            r_missing = self.client.post(
                "/rag/ingest",
                json={"thesis_id": THESIS_A, "file_path": str(allowed_dir / "missing.pdf")},
            )
            self.assertEqual(r_missing.status_code, 404)
            self.assertEqual(r_missing.json()["error"]["code"], "FILE_NOT_FOUND")
            self.assertNotIn(str(allowed_dir), json.dumps(r_missing.json()))

            # 4) Sai đuôi hoặc sai chữ ký %PDF- -> 422 INVALID_PDF
            for bad_file in (bad_ext, fake_pdf):
                r_bad = self.client.post(
                    "/rag/ingest",
                    json={"thesis_id": THESIS_A, "file_path": str(bad_file)},
                )
                self.assertEqual(r_bad.status_code, 422)
                self.assertEqual(r_bad.json()["error"]["code"], "INVALID_PDF")

            # 5) Query rỗng và top_k sai kiểu/biên
            r_q = self.client.post("/rag/retrieve", json={"thesis_id": THESIS_A, "query": "   "})
            self.assertEqual(r_q.status_code, 400)
            self.assertEqual(r_q.json()["error"]["code"], "INVALID_INPUT")

            for bad_k in (0, 21, True, 4.0, "4"):
                r_k = self.client.post(
                    "/rag/retrieve",
                    json={"thesis_id": THESIS_A, "query": "hợp lệ", "top_k": bad_k},
                )
                self.assertEqual(r_k.status_code, 400, f"Phải từ chối top_k={bad_k!r}")
                self.assertEqual(r_k.json()["error"]["code"], "INVALID_INPUT")

    def test_ingest_data_consistency_preserves_existing_chunks_on_llm_failure_and_validates_dims(self):
        # Giả lập kho DB đã có chunks hợp lệ trước đó của THESIS_A
        db_store: Dict[str, List[Dict[str, Any]]] = {
            THESIS_A: [{"chunk_id": "old-chunk-1", "content": "Dữ liệu cũ hợp lệ"}]
        }

        def _fake_upsert(*, thesis_id: str, chunks, embeddings, database_url=None):
            db_store[thesis_id] = [
                {"chunk_id": c.chunk_id, "content": c.content, "dim": len(e)}
                for c, e in zip(chunks, embeddings)
            ]
            return len(chunks)

        sample_pages = [
            PageContent(
                page_number=1,
                text="Khóa luận nghiên cứu phương pháp Design Science Research trên dữ liệu bán hàng 24 tháng." * 2,
            )
        ]

        # 1) Khi Gemini trích xuất DomainContext thất bại (timeout hoặc JSON thiếu summary):
        # KHÔNG được gọi upsert_document_chunks -> dữ liệu cũ của THESIS_A phải còn nguyên!
        with (
            patch("app.rag.pipeline.parse_pdf", return_value=sample_pages),
            patch("app.rag.pipeline.upsert_document_chunks", side_effect=_fake_upsert) as upsert_mock,
        ):
            bad_llm = _MockLLMAdapter([LLMTimeoutError("gemini timeout")])
            with self.assertRaises(LLMTimeoutError):
                ingest_document(
                    thesis_id=THESIS_A,
                    file_path="ignored.pdf",
                    embedder=_FakeEmbedder(dim=384),
                    llm_adapter=bad_llm,
                )
            upsert_mock.assert_not_called()
            self.assertEqual(db_store[THESIS_A][0]["chunk_id"], "old-chunk-1")

            # JSON thiếu trường summary -> bị từ chối trước khi ghi DB
            incomplete_llm = _MockLLMAdapter(
                [
                    {
                        "field": "CNTT",
                        "topic": "Tồn kho",
                        "technologies": ["Python"],
                        "methodology": "DSR",
                        "key_objectives": ["Mục tiêu 1"],
                    }
                ]
            )
            with self.assertRaises(ValueError):
                ingest_document(
                    thesis_id=THESIS_A,
                    file_path="ignored.pdf",
                    embedder=_FakeEmbedder(dim=384),
                    llm_adapter=incomplete_llm,
                )
            upsert_mock.assert_not_called()
            self.assertEqual(db_store[THESIS_A][0]["chunk_id"], "old-chunk-1")

            # 2) Sai embedding dimension (128 != 384) -> EmbeddingValidationError trước khi gọi LLM & DB
            valid_llm = _MockLLMAdapter(
                [
                    {
                        "field": "CNTT",
                        "topic": "Tồn kho",
                        "technologies": ["Python"],
                        "methodology": "DSR",
                        "key_objectives": ["Mục tiêu 1"],
                        "summary": "Tóm tắt hợp lệ đủ thông tin.",
                    }
                ]
            )
            with self.assertRaises(EmbeddingValidationError):
                ingest_document(
                    thesis_id=THESIS_A,
                    file_path="ignored.pdf",
                    embedder=_FakeEmbedder(dim=128),
                    llm_adapter=valid_llm,
                )
            upsert_mock.assert_not_called()

            # 3) PDF không có chữ (chunks rỗng) -> InvalidPDFError
            with patch("app.rag.pipeline.parse_pdf", return_value=[PageContent(page_number=1, text="   ")]):
                with self.assertRaises(InvalidPDFError):
                    ingest_document(
                        thesis_id=THESIS_A,
                        file_path="ignored.pdf",
                        embedder=_FakeEmbedder(dim=384),
                        llm_adapter=valid_llm,
                    )
            upsert_mock.assert_not_called()

            # 4) Khi toàn bộ hợp lệ -> mới upsert nguyên tử và trả READY
            res_ok = ingest_document(
                thesis_id=THESIS_A,
                file_path="ignored.pdf",
                embedder=_FakeEmbedder(dim=384),
                llm_adapter=valid_llm,
            )
            upsert_mock.assert_called_once()
            self.assertEqual(res_ok.status, "READY")
            self.assertNotEqual(db_store[THESIS_A][0]["chunk_id"], "old-chunk-1")

    def test_thesis_isolation_and_downstream_error_handling_without_leaks(self):
        # Kiểm tra retrieve_chunks lọc đúng thesis_id truyền vào search_similar_chunks
        isolated_store = {
            THESIS_A: [
                RagRetrievedChunk(
                    chunk_id="a10f22c1-a1c6-4d1f-8b67-5ae95aea9604",
                    page_number=2,
                    content="Chunk riêng của luận văn A",
                    score=0.91,
                )
            ],
            THESIS_B: [
                RagRetrievedChunk(
                    chunk_id="26c6406e-a0ba-4ee5-9f08-233ec4fbe090",
                    page_number=4,
                    content="Chunk riêng của luận văn B",
                    score=0.95,
                )
            ],
        }

        def _isolated_search(*, thesis_id: str, query_embedding, top_k: int, database_url=None):
            return list(isolated_store.get(thesis_id, []))[:top_k]

        with patch("app.rag.pipeline.search_similar_chunks", side_effect=_isolated_search):
            res_a = retrieve_chunks(thesis_id=THESIS_A, query="nội dung", top_k=4, embedder=_FakeEmbedder(384))
            res_b = retrieve_chunks(thesis_id=THESIS_B, query="nội dung", top_k=4, embedder=_FakeEmbedder(384))
            self.assertEqual(res_a.chunks[0].content, "Chunk riêng của luận văn A")
            self.assertEqual(res_b.chunks[0].content, "Chunk riêng của luận văn B")

        # Kiểm tra error handling ở tầng HTTP router không rò rỉ secret/path/stack trace
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            pdf_file = root / "doc.pdf"
            pdf_file.write_bytes(b"%PDF-1.4\nok")
            app.dependency_overrides[get_allowed_pdf_roots] = lambda: [root]

            secret_token = "SECRET_SENTINEL_KEY_OR_DB_PASS_9911"

            # 1) DB OperationalError -> 503 RAG_DB_ERROR, không lộ mật khẩu DB
            app.dependency_overrides[get_retrieve_fn] = lambda: (
                lambda **_kw: (_ for _ in ()).throw(_FakePsycopgOpError(f"conn failed pass={secret_token}"))
            )
            r_db = self.client.post("/rag/retrieve", json={"thesis_id": THESIS_A, "query": "test"})
            self.assertEqual(r_db.status_code, 503)
            self.assertEqual(r_db.json()["error"]["code"], "RAG_DB_ERROR")
            self.assertNotIn(secret_token, json.dumps(r_db.json()))

            # 2) Empty retrieval -> 422 RAG_EMPTY_CHUNKS
            app.dependency_overrides[get_retrieve_fn] = lambda: (
                lambda **kw: RetrieveResponse(thesis_id=kw["thesis_id"], chunks=[])
            )
            r_empty = self.client.post("/rag/retrieve", json={"thesis_id": THESIS_A, "query": "test"})
            self.assertEqual(r_empty.status_code, 422)
            self.assertEqual(r_empty.json()["error"]["code"], "RAG_EMPTY_CHUNKS")

            # 3) Retrieval trả sai thesis_id -> 502 RAG_THESIS_MISMATCH
            app.dependency_overrides[get_retrieve_fn] = lambda: (
                lambda **_kw: RetrieveResponse(
                    thesis_id=THESIS_B,
                    chunks=[isolated_store[THESIS_B][0]],
                )
            )
            r_mis = self.client.post("/rag/retrieve", json={"thesis_id": THESIS_A, "query": "test"})
            self.assertEqual(r_mis.status_code, 502)
            self.assertEqual(r_mis.json()["error"]["code"], "RAG_THESIS_MISMATCH")

            # 4) Ingest gặp Gemini Rate Limit / Auth / Timeout / Empty PDF -> mã lỗi rõ ràng, không lộ secret
            for exc_obj, expected_status, expected_code in (
                (LLMTimeoutError(f"timeout {secret_token}"), 504, "LLM_TIMEOUT"),
                (LLMTransientError(f"429 {secret_token}", error_code="LLM_RATE_LIMIT"), 429, "LLM_RATE_LIMIT"),
                (LLMAuthenticationError(f"auth {secret_token}"), 503, "LLM_PROVIDER_MISCONFIGURED"),
                (InvalidPDFError(f"empty pdf at {root}"), 422, "INVALID_PDF"),
                (EmbeddingValidationError("bad dim"), 500, "EMBEDDING_ERROR"),
            ):
                app.dependency_overrides[get_ingest_fn] = lambda e=exc_obj: (
                    lambda **_kw: (_ for _ in ()).throw(e)
                )
                r_err = self.client.post(
                    "/rag/ingest",
                    json={"thesis_id": THESIS_A, "file_path": str(pdf_file)},
                )
                self.assertEqual(r_err.status_code, expected_status)
                self.assertEqual(r_err.json()["error"]["code"], expected_code)
                dumped = json.dumps(r_err.json())
                self.assertNotIn(secret_token, dumped)
                self.assertNotIn("Traceback", dumped)
                self.assertNotIn(str(root), dumped)


if __name__ == "__main__":
    unittest.main(verbosity=2)
