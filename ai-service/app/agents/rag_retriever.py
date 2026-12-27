from __future__ import annotations

import re
from typing import Any, Callable, Dict, List, Optional, Sequence

from pydantic import ValidationError

from app.agents.data_loader import sanitize_pii_for_llm
from app.models.state import (
    AgentRole,
    DomainContext,
    RetrievedChunk,
    StrategyType,
    validate_non_nil_uuid,
)
from app.rag.pipeline import retrieve_chunks

RetrieverFn = Callable[..., Any]

TOPIC_QUERY_TEMPLATES: Dict[str, str] = {
    "research_problem": "vấn đề nghiên cứu bài toán cốt lõi động cơ khoảng trống nghiên cứu mục tiêu đề tài",
    "methodology": "phương pháp nghiên cứu quy trình thiết kế thực nghiệm thu thập xử lý dữ liệu kiến trúc",
    "critical_evaluation": "giả định hạn chế nghiên cứu rủi ro phản biện đánh giá độ tin cậy phạm vi áp dụng",
    "research_contribution": "đóng góp khoa học tính mới kết quả đạt được giải quyết mục tiêu đề tài",
    "experimental_results": "kết quả thực nghiệm đánh giá hiệu năng chỉ số đo lường so sánh baseline",
    "limitations_and_future": "hạn chế đề tài phạm vi áp dụng khái quát hóa hướng phát triển tiếp theo",
}

ROLE_QUERY_FOCUS: Dict[AgentRole, str] = {
    "RESEARCH_AGENT": "nội dung nghiên cứu tính mới đóng góp khoa học mục tiêu",
    "METHOD_AGENT": "phương pháp nghiên cứu thiết kế thực nghiệm dữ liệu công nghệ chỉ số đánh giá",
    "CRITICAL_REVIEWER": "lập luận giả định mâu thuẫn hạn chế nghiên cứu phạm vi khái quát hóa",
}

STRATEGY_QUERY_FOCUS: Dict[StrategyType, str] = {
    "OPENING": "tổng quan nội dung chính",
    "CLARIFY": "chi tiết cơ chế quy trình giải thích cụ thể",
    "PROBE": "bằng chứng số liệu đối chứng kiểm chứng giả định",
    "MOVE_ON": "khía cạnh trọng tâm tiếp theo",
}

_TOPIC_TAG_PREFIX_RE = re.compile(r"^\[[^\]]+\]\s*")


class RetrievalIntegrationError(RuntimeError):
    """Lỗi tích hợp RAG khi truy xuất hoặc kiểm chứng dữ liệu trả về từ vector store."""

    def __init__(self, message: str, *, error_code: str = "RAG_RETRIEVAL_ERROR") -> None:
        super().__init__(message)
        self.error_code = error_code


class RetrievalThesisMismatchError(RetrievalIntegrationError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="RAG_THESIS_MISMATCH")


class EmptyRetrievalResultError(RetrievalIntegrationError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="RAG_EMPTY_CHUNKS")


class RetrievalExecutionError(RetrievalIntegrationError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="RAG_EXECUTION_FAILED")


def _clean_focus_terms(items: Sequence[str], max_items: int = 3) -> List[str]:
    cleaned: List[str] = []
    seen = set()
    for raw in items:
        text = _TOPIC_TAG_PREFIX_RE.sub("", str(raw or "")).strip()
        text = sanitize_pii_for_llm(text).strip()
        if not text:
            continue
        key = text.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(text)
        if len(cleaned) >= max_items:
            break
    return cleaned


def build_retrieval_query(
    *,
    domain_context: DomainContext,
    agent_role: AgentRole,
    current_topic: str,
    strategy: StrategyType,
    focus_terms: Sequence[str] = (),
) -> str:
    """Sinh câu truy vấn retrieval bằng code dựa trên DomainContext, AgentRole, topic và strategy."""
    topic_key = (current_topic or "").strip()
    topic_terms = TOPIC_QUERY_TEMPLATES.get(topic_key)
    if not topic_terms:
        topic_terms = ROLE_QUERY_FOCUS[agent_role]

    role_terms = ROLE_QUERY_FOCUS[agent_role]
    strategy_terms = STRATEGY_QUERY_FOCUS[strategy]

    parts: List[str] = [
        sanitize_pii_for_llm(domain_context.topic).strip(),
        sanitize_pii_for_llm(domain_context.field).strip(),
        topic_terms,
        role_terms,
        strategy_terms,
    ]

    if agent_role == "METHOD_AGENT" or topic_key in ("methodology", "experimental_results"):
        if domain_context.methodology.strip():
            parts.append(sanitize_pii_for_llm(domain_context.methodology).strip())
        if domain_context.technologies:
            tech_str = " ".join(
                sanitize_pii_for_llm(t).strip() for t in domain_context.technologies[:4] if t.strip()
            )
            if tech_str:
                parts.append(tech_str)
    elif agent_role == "RESEARCH_AGENT" or topic_key in ("research_problem", "research_contribution"):
        if domain_context.key_objectives:
            obj_str = " ".join(
                sanitize_pii_for_llm(o).strip() for o in domain_context.key_objectives[:3] if o.strip()
            )
            if obj_str:
                parts.append(obj_str)

    cleaned_focus = _clean_focus_terms(focus_terms, max_items=3)
    if cleaned_focus:
        parts.extend(cleaned_focus)

    query = " ".join(p for p in parts if p).strip()
    return re.sub(r"\s+", " ", query)


def normalize_retrieved_chunks(raw_chunks: Sequence[Any]) -> List[RetrievedChunk]:
    """Chuẩn hóa RetrievedChunk từ app.rag.vector_store (hoặc dict) sang app.models.state.RetrievedChunk."""
    normalized: List[RetrievedChunk] = []
    for idx, item in enumerate(raw_chunks):
        try:
            if isinstance(item, RetrievedChunk):
                normalized.append(item)
                continue
            if isinstance(item, dict):
                normalized.append(RetrievedChunk.model_validate(item))
                continue
            payload = {
                "chunk_id": getattr(item, "chunk_id"),
                "page_number": getattr(item, "page_number"),
                "content": getattr(item, "content"),
                "score": getattr(item, "score"),
            }
            normalized.append(RetrievedChunk.model_validate(payload))
        except (AttributeError, ValidationError, ValueError, TypeError) as exc:
            raise RetrievalExecutionError(
                f"Chunk trả về từ RAG tại vị trí {idx} không hợp lệ: {exc}"
            ) from exc
    return normalized


def retrieve_topic_chunks(
    *,
    thesis_id: str,
    domain_context: DomainContext,
    query: str,
    top_k: int = 4,
    retriever_fn: Optional[RetrieverFn] = None,
) -> List[RetrievedChunk]:
    """Truy xuất top_k chunks thực tế qua app.rag.pipeline.retrieve_chunks và kiểm chứng chặt chẽ."""
    try:
        expected_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")
        domain_thesis_id = validate_non_nil_uuid(domain_context.thesis_id, "domain_context.thesis_id")
    except ValueError as exc:
        raise RetrievalThesisMismatchError(str(exc)) from exc

    if expected_thesis_id != domain_thesis_id:
        raise RetrievalThesisMismatchError(
            f"thesis_id của SharedState ({expected_thesis_id}) không khớp DomainContext ({domain_thesis_id})"
        )

    cleaned_query = (query or "").strip()
    if not cleaned_query:
        raise RetrievalExecutionError("Retrieval query không được để trống")

    fn = retriever_fn or retrieve_chunks
    try:
        response = fn(thesis_id=expected_thesis_id, query=cleaned_query, top_k=top_k)
    except RetrievalIntegrationError:
        raise
    except Exception as exc:
        raise RetrievalExecutionError(
            f"Truy xuất RAG thất bại (không fallback sang mock): {exc}"
        ) from exc

    if response is None:
        raise RetrievalExecutionError("Kết quả từ retrieve_chunks() bị rỗng (None)")

    raw_thesis_id = (
        response.get("thesis_id") if isinstance(response, dict) else getattr(response, "thesis_id", None)
    )
    if not raw_thesis_id:
        raise RetrievalThesisMismatchError("Kết quả retrieval thiếu thesis_id")

    try:
        actual_thesis_id = validate_non_nil_uuid(str(raw_thesis_id), "retrieval.thesis_id")
    except ValueError as exc:
        raise RetrievalThesisMismatchError(f"retrieval.thesis_id không hợp lệ: {exc}") from exc

    if actual_thesis_id != expected_thesis_id:
        raise RetrievalThesisMismatchError(
            f"thesis_id từ kết quả retrieval ({actual_thesis_id}) không khớp phiên ({expected_thesis_id})"
        )

    raw_chunks = (
        response.get("chunks") if isinstance(response, dict) else getattr(response, "chunks", None)
    )
    if raw_chunks is None or not isinstance(raw_chunks, Sequence) or isinstance(raw_chunks, (str, bytes)):
        raise RetrievalExecutionError("Kết quả retrieval không chứa danh sách chunks hợp lệ")

    normalized = normalize_retrieved_chunks(raw_chunks)
    if not normalized:
        raise EmptyRetrievalResultError(
            f"Không tìm thấy đoạn trích dẫn nào trong vector store cho thesis_id={expected_thesis_id} "
            "với truy vấn chủ đề hiện tại"
        )

    return normalized[:top_k]
