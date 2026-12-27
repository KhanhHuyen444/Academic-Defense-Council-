import json
import re
from pathlib import Path
from typing import Tuple

from app.models.state import DomainContext, RetrievalPayload

REQUIRED_DOMAIN_KEYS = (
    "thesis_id",
    "field",
    "topic",
    "technologies",
    "methodology",
    "key_objectives",
    "summary",
)

DEFAULT_MOCKS_DIR = Path(__file__).resolve().parents[1] / "rag" / "mocks"

# Xóa / che thông tin định danh cá nhân phổ biến trước khi gửi ngữ cảnh cho LLM
_LABELED_PII_RE = re.compile(
    r"(?im)(?:^|(?<=[\s\],;]))((?:sinh\s*viên\s*thực\s*hiện|tác\s*giả|học\s*viên|người\s*thực\s*hiện|"
    r"giảng\s*viên\s*hướng\s*dẫn|gvhd|mssv|mã\s*sinh\s*viên|mã\s*số\s*sinh\s*viên)"
    r"\s*:\s*)([^,;\n]+)"
)
_EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
_PHONE_RE = re.compile(r"(?<!\d)(?:\+84|0)(?:[\s.-]?\d){8,10}(?!\d)")


class InputValidationError(ValueError):
    """Dữ liệu đầu vào thiếu tệp hoặc vi phạm API Contract."""


def sanitize_pii_for_llm(text: str) -> str:
    """Loại bỏ thông tin định danh cá nhân không cần thiết khỏi văn bản gửi cho LLM."""
    sanitized = _LABELED_PII_RE.sub(r"\1[ĐÃ ẨN ĐỊNH DANH]", text)
    sanitized = _EMAIL_RE.sub("[ĐÃ ẨN EMAIL]", sanitized)
    sanitized = _PHONE_RE.sub("[ĐÃ ẨN SĐT]", sanitized)
    return sanitized


def sanitize_domain_context_for_llm(domain_context: DomainContext) -> DomainContext:
    return DomainContext(
        thesis_id=domain_context.thesis_id,
        field=sanitize_pii_for_llm(domain_context.field),
        topic=sanitize_pii_for_llm(domain_context.topic),
        technologies=[sanitize_pii_for_llm(t) for t in domain_context.technologies],
        methodology=sanitize_pii_for_llm(domain_context.methodology),
        key_objectives=[sanitize_pii_for_llm(o) for o in domain_context.key_objectives],
        summary=sanitize_pii_for_llm(domain_context.summary),
    )


def validate_domain_context_raw(raw: object) -> DomainContext:
    if not isinstance(raw, dict):
        raise InputValidationError("DomainContext phải là JSON object")
    missing = [key for key in REQUIRED_DOMAIN_KEYS if key not in raw]
    if missing:
        raise InputValidationError(f"DomainContext thiếu khóa bắt buộc: {', '.join(missing)}")
    null_keys = [key for key in REQUIRED_DOMAIN_KEYS if raw[key] is None]
    if null_keys:
        raise InputValidationError(
            f"DomainContext không cho phép giá trị null tại: {', '.join(null_keys)}"
        )
    try:
        return DomainContext.model_validate(raw)
    except Exception as exc:
        raise InputValidationError(f"DomainContext không hợp lệ: {exc}") from exc


def validate_retrieval_payload_raw(raw: object) -> RetrievalPayload:
    if not isinstance(raw, dict):
        raise InputValidationError("RetrievalPayload phải là JSON object")
    if "thesis_id" not in raw or "chunks" not in raw:
        raise InputValidationError("RetrievalPayload phải có đủ khóa thesis_id và chunks")
    if raw["chunks"] is None or not isinstance(raw["chunks"], list):
        raise InputValidationError("RetrievalPayload.chunks phải là danh sách")
    try:
        return RetrievalPayload.model_validate(raw)
    except Exception as exc:
        raise InputValidationError(f"RetrievalPayload không hợp lệ: {exc}") from exc


def load_and_validate_mock_inputs(
    domain_path: Path | None = None,
    chunks_path: Path | None = None,
) -> Tuple[DomainContext, RetrievalPayload]:
    """Đọc và kiểm tra tính đồng nhất theo API Contract của 2 file mock từ RAG."""
    d_path = domain_path or (DEFAULT_MOCKS_DIR / "mock_domain_context.json")
    c_path = chunks_path or (DEFAULT_MOCKS_DIR / "mock_retrieval_chunks.json")

    if not d_path.is_file():
        raise FileNotFoundError(f"Thiếu file DomainContext nguồn: {d_path}")
    if not c_path.is_file():
        raise FileNotFoundError(f"Thiếu file retrieved chunks nguồn: {c_path}")

    with d_path.open("r", encoding="utf-8") as fh:
        raw_domain = json.load(fh)
    with c_path.open("r", encoding="utf-8") as fh:
        raw_chunks = json.load(fh)

    domain_context = validate_domain_context_raw(raw_domain)
    retrieval_payload = validate_retrieval_payload_raw(raw_chunks)

    if domain_context.thesis_id.lower() != retrieval_payload.thesis_id.lower():
        raise InputValidationError(
            "thesis_id giữa DomainContext và RetrievalPayload không đồng nhất: "
            f"{domain_context.thesis_id} != {retrieval_payload.thesis_id}"
        )

    return domain_context, retrieval_payload
