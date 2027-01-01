"""FastAPI router cho các endpoint RAG (/rag/ingest, /rag/retrieve)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Callable, Dict, List

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.adapters.llm_adapter import (
    LLMAuthenticationError,
    LLMConfigurationError,
    LLMError,
    LLMResponseValidationError,
    LLMTimeoutError,
    LLMTransientError,
)
from app.models.state import validate_non_nil_uuid
from app.rag.embedder import EmbeddingBackendError
from app.rag.pipeline import (
    EmbeddingValidationError,
    IngestResponse,
    InvalidPDFError,
    RetrievalResultValidationError,
    RetrieveResponse,
    ingest_document,
    retrieve_chunks,
)

IngestFn = Callable[..., IngestResponse]
RetrieveFn = Callable[..., RetrieveResponse]

_PDF_SIGNATURE = b"%PDF-"


class RAGAPIError(RuntimeError):
    """Lỗi được kiểm soát ở tầng RAG API (không lộ đường dẫn nội bộ, API key hay stack trace)."""

    def __init__(self, *, status_code: int, error_code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.message = message


class IngestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thesis_id: str
    file_path: str

    @field_validator("thesis_id")
    @classmethod
    def _check_thesis_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "thesis_id")

    @field_validator("file_path")
    @classmethod
    def _check_file_path(cls, value: str) -> str:
        if not isinstance(value, str) or not value.strip() or "\x00" in value:
            raise ValueError("file_path không hợp lệ")
        return value.strip()


class RetrieveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    thesis_id: str
    query: str
    top_k: int = Field(default=4, ge=1, le=20)

    @field_validator("thesis_id")
    @classmethod
    def _check_thesis_id(cls, value: str) -> str:
        return validate_non_nil_uuid(value, "thesis_id")

    @field_validator("query")
    @classmethod
    def _check_query(cls, value: str) -> str:
        if not isinstance(value, str) or not value.strip():
            raise ValueError("query không được để trống")
        return value.strip()

    @field_validator("top_k", mode="before")
    @classmethod
    def _check_strict_top_k(cls, value: Any) -> Any:
        if type(value) is not int:
            raise ValueError("top_k phải là số nguyên từ 1 đến 20")
        return value


def get_allowed_pdf_roots() -> List[Path]:
    """Trả về danh sách thư mục được phép đọc PDF cho /rag/ingest."""
    repo_root = Path(__file__).resolve().parents[3]
    defaults = [
        (repo_root / "backend" / "uploads").resolve(),
        (repo_root / "sample_data").resolve(),
    ]
    configured = os.getenv("RAG_ALLOWED_PDF_DIRS", "").strip()
    if not configured:
        return defaults

    extra_roots: List[Path] = []
    for part in configured.replace(";", os.pathsep).split(os.pathsep):
        cleaned = part.strip()
        if cleaned:
            extra_roots.append(Path(cleaned).resolve())
    return extra_roots + defaults


def get_ingest_fn() -> IngestFn:
    return ingest_document


def get_retrieve_fn() -> RetrieveFn:
    return retrieve_chunks


def _validate_pdf_file(raw_path: str, allowed_roots: List[Path]) -> Path:
    try:
        resolved = Path(raw_path).resolve()
    except (OSError, RuntimeError, ValueError) as exc:
        raise RAGAPIError(
            status_code=400,
            error_code="INVALID_FILE_PATH",
            message="Đường dẫn tệp PDF không hợp lệ.",
        ) from exc

    is_allowed = False
    for root in allowed_roots:
        try:
            if resolved.is_relative_to(root.resolve()):
                is_allowed = True
                break
        except (OSError, RuntimeError, ValueError):
            continue

    if not is_allowed:
        raise RAGAPIError(
            status_code=403,
            error_code="FORBIDDEN_FILE_PATH",
            message="Tệp không nằm trong thư mục dữ liệu được phép.",
        )

    if not resolved.exists() or not resolved.is_file():
        raise RAGAPIError(
            status_code=404,
            error_code="FILE_NOT_FOUND",
            message="Không tìm thấy tệp PDF trong thư mục dữ liệu.",
        )

    if resolved.suffix.lower() != ".pdf":
        raise RAGAPIError(
            status_code=422,
            error_code="INVALID_PDF",
            message="Tệp phải có phần mở rộng .pdf.",
        )

    try:
        with resolved.open("rb") as fh:
            header = fh.read(5)
    except OSError as exc:
        raise RAGAPIError(
            status_code=422,
            error_code="INVALID_PDF",
            message="Không thể đọc tệp PDF.",
        ) from exc

    if header != _PDF_SIGNATURE:
        raise RAGAPIError(
            status_code=422,
            error_code="INVALID_PDF",
            message="Nội dung tệp không đúng chữ ký định dạng PDF.",
        )

    return resolved


def _is_db_exception(exc: Exception) -> bool:
    mod = type(exc).__module__.lower()
    name = type(exc).__name__.lower()
    if "psycopg" in mod or "pgvector" in mod:
        return True
    if "database_url" in str(exc).lower():
        return True
    return "operationalerror" in name or "databaseerror" in name


def _map_rag_exception(exc: Exception) -> RAGAPIError:
    if isinstance(exc, RAGAPIError):
        return exc
    if isinstance(exc, FileNotFoundError):
        return RAGAPIError(
            status_code=404,
            error_code="FILE_NOT_FOUND",
            message="Không tìm thấy tệp PDF trong thư mục dữ liệu.",
        )
    if isinstance(exc, InvalidPDFError):
        return RAGAPIError(
            status_code=422,
            error_code="INVALID_PDF",
            message="Tệp PDF rỗng hoặc không trích xuất được văn bản hợp lệ.",
        )
    if isinstance(exc, EmbeddingBackendError):
        return RAGAPIError(
            status_code=500,
            error_code="EMBEDDING_ERROR",
            message="Không thể khởi tạo hoặc chạy mô hình embedding.",
        )
    if isinstance(exc, EmbeddingValidationError):
        return RAGAPIError(
            status_code=500,
            error_code="EMBEDDING_ERROR",
            message="Vector embedding không hợp lệ hoặc sai kích thước quy định.",
        )
    if isinstance(exc, LLMTimeoutError):
        return RAGAPIError(
            status_code=504,
            error_code="LLM_TIMEOUT",
            message="Quá thời gian chờ phản hồi từ mô hình AI khi trích xuất ngữ cảnh.",
        )
    if isinstance(exc, LLMTransientError):
        if exc.error_code == "LLM_RATE_LIMIT":
            return RAGAPIError(
                status_code=429,
                error_code="LLM_RATE_LIMIT",
                message="Hệ thống AI đang bị giới hạn tần suất gọi.",
            )
        return RAGAPIError(
            status_code=503,
            error_code="LLM_UNAVAILABLE",
            message="Dịch vụ mô hình AI tạm thời không khả dụng.",
        )
    if isinstance(exc, (LLMConfigurationError, LLMAuthenticationError)):
        return RAGAPIError(
            status_code=503,
            error_code="LLM_PROVIDER_MISCONFIGURED",
            message="Cấu hình nhà cung cấp AI chưa hợp lệ hoặc chưa sẵn sàng.",
        )
    from app.agents.data_loader import InputValidationError

    if isinstance(exc, (LLMResponseValidationError, json.JSONDecodeError, ValidationError, InputValidationError)):
        return RAGAPIError(
            status_code=502,
            error_code="INVALID_DOMAIN_CONTEXT",
            message="Không trích xuất được DomainContext hợp lệ đủ 7 trường từ tài liệu.",
        )
    if isinstance(exc, LLMError):
        return RAGAPIError(
            status_code=502,
            error_code="LLM_PROVIDER_ERROR",
            message="Lỗi xử lý từ nhà cung cấp mô hình AI.",
        )
    if isinstance(exc, RetrievalResultValidationError) or _is_db_exception(exc):
        return RAGAPIError(
            status_code=503,
            error_code="RAG_DB_ERROR",
            message="Lỗi kết nối hoặc dữ liệu trả về từ cơ sở dữ liệu vector.",
        )

    # Bắt lỗi PDF parser (pypdf / pymupdf) dựa trên module/tên lớp hoặc lỗi đọc PDF
    exc_mod = type(exc).__module__.lower()
    if "pypdf" in exc_mod or "fitz" in exc_mod or "pymupdf" in exc_mod:
        return RAGAPIError(
            status_code=422,
            error_code="INVALID_PDF",
            message="Tệp PDF bị hỏng hoặc không thể phân tích.",
        )
    if isinstance(exc, ValueError):
        msg_low = str(exc).lower()
        if "pdf" in msg_low:
            return RAGAPIError(
                status_code=422,
                error_code="INVALID_PDF",
                message="Tệp PDF không hợp lệ hoặc không thể xử lý.",
            )
        if "domaincontext" in msg_low:
            return RAGAPIError(
                status_code=502,
                error_code="INVALID_DOMAIN_CONTEXT",
                message="DomainContext trích xuất không hợp lệ hoặc không khớp tài liệu.",
            )
        if "kích thước vector" in msg_low or "embedding" in msg_low:
            return RAGAPIError(
                status_code=500,
                error_code="EMBEDDING_ERROR",
                message="Lỗi tạo vector embedding cho tài liệu.",
            )

    return RAGAPIError(
        status_code=500,
        error_code="INTERNAL_ERROR",
        message="Lỗi xử lý nội bộ tại dịch vụ RAG.",
    )


router = APIRouter(prefix="/rag", tags=["rag"])


@router.post("/ingest", response_model=IngestResponse)
def rag_ingest(
    payload: IngestRequest,
    allowed_roots: List[Path] = Depends(get_allowed_pdf_roots),
    ingest_fn: IngestFn = Depends(get_ingest_fn),
) -> IngestResponse:
    pdf_path = _validate_pdf_file(payload.file_path, allowed_roots)
    try:
        result = ingest_fn(thesis_id=payload.thesis_id, file_path=str(pdf_path))
    except Exception as exc:
        raise _map_rag_exception(exc) from exc

    if (
        result.status != "READY"
        or result.total_chunks <= 0
        or result.thesis_id.lower() != payload.thesis_id.lower()
        or result.domain_context.thesis_id.lower() != payload.thesis_id.lower()
    ):
        raise RAGAPIError(
            status_code=502,
            error_code="INVALID_DOMAIN_CONTEXT",
            message="Kết quả ingestion không nhất quán về trạng thái hoặc định danh tài liệu.",
        )
    return result


@router.post("/retrieve", response_model=RetrieveResponse)
def rag_retrieve(
    payload: RetrieveRequest,
    retrieve_fn: RetrieveFn = Depends(get_retrieve_fn),
) -> RetrieveResponse:
    try:
        result = retrieve_fn(
            thesis_id=payload.thesis_id,
            query=payload.query,
            top_k=payload.top_k,
        )
    except Exception as exc:
        raise _map_rag_exception(exc) from exc

    if result.thesis_id.lower() != payload.thesis_id.lower():
        raise RAGAPIError(
            status_code=502,
            error_code="RAG_THESIS_MISMATCH",
            message="Kết quả retrieval trả sai thesis_id.",
        )

    if not result.chunks:
        raise RAGAPIError(
            status_code=422,
            error_code="RAG_EMPTY_CHUNKS",
            message="Không tìm thấy đoạn trích dẫn phù hợp cho luận văn được yêu cầu.",
        )

    return result


def rag_api_exception_response(exc: RAGAPIError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": exc.error_code,
                "message": exc.message,
            }
        },
    )


def format_rag_validation_error(_request: Request, errors: List[Dict[str, Any]]) -> JSONResponse:
    locs = [".".join(str(p) for p in err.get("loc", ())) for err in errors]
    summary_fields = ", ".join(loc for loc in locs[:4] if loc) or "request"
    return JSONResponse(
        status_code=400,
        content={
            "error": {
                "code": "INVALID_INPUT",
                "message": f"Dữ liệu đầu vào không hợp lệ tại: {summary_fields}",
            }
        },
    )
