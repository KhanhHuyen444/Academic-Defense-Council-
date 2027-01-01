"""Pipeline RAG tổng hợp: PDF Parser -> Chunking -> Embedding (384) -> DomainContext -> pgvector."""

from __future__ import annotations

import math
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from pydantic import BaseModel

from app.adapters.llm_adapter import BaseLLMAdapter
from app.models.state import DomainContext, validate_non_nil_uuid
from app.rag.chunker import DocumentChunk, chunk_pages
from app.rag.domain_extractor import extract_domain_context
from app.rag.embedder import EXPECTED_EMBEDDING_DIM, LocalEmbedder, get_embedder
from app.rag.pdf_parser import PageContent, parse_pdf
from app.rag.timing import stage
from app.rag.vector_store import RetrievedChunk, search_similar_chunks, upsert_document_chunks


class IngestResponse(BaseModel):
    """Response chuẩn cho POST /rag/ingest (API_CONTRACT.md Mục 4.1)."""

    thesis_id: str
    status: str = "READY"
    total_pages: int
    total_chunks: int
    domain_context: DomainContext


class RetrieveResponse(BaseModel):
    """Response chuẩn cho POST /rag/retrieve (API_CONTRACT.md Mục 4.2)."""

    thesis_id: str
    chunks: List[RetrievedChunk]


def cosine_similarity(vec_a: Sequence[float], vec_b: Sequence[float]) -> float:
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def retrieve_in_memory(
    chunks: Sequence[DocumentChunk],
    embeddings: Sequence[Sequence[float]],
    query_embedding: Sequence[float],
    top_k: int = 4,
) -> List[RetrievedChunk]:
    """Tìm kiếm top_k chunks trực tiếp trong bộ nhớ (tiện test local / xuất mock)."""
    scored: List[Tuple[float, DocumentChunk]] = [
        (cosine_similarity(query_embedding, emb), chunk)
        for chunk, emb in zip(chunks, embeddings)
    ]
    scored.sort(key=lambda item: item[0], reverse=True)
    return [
        RetrievedChunk(
            chunk_id=chunk.chunk_id,
            page_number=chunk.page_number,
            content=chunk.content,
            score=round(float(score), 4),
        )
        for score, chunk in scored[:top_k]
    ]


def process_pdf_local(
    thesis_id: str,
    file_path: str | Path,
    chunk_size: int = 750,
    chunk_overlap: int = 120,
    embedder: Optional[LocalEmbedder] = None,
) -> Tuple[List[PageContent], List[DocumentChunk], List[List[float]]]:
    """Chạy Parser + Chunking + Embedding local (không cần DB hay LLM API key)."""
    with stage("pdf_parsing"):
        pages = parse_pdf(file_path)
    with stage("chunking"):
        chunks = chunk_pages(
            pages=pages,
            thesis_id=thesis_id,
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
        )
    emb_model = embedder or get_embedder()
    embeddings = emb_model.embed_texts([c.content for c in chunks])
    return pages, chunks, embeddings


class InvalidPDFError(ValueError):
    """Tệp PDF rỗng, không đọc được hoặc không có văn bản hợp lệ."""


class EmbeddingValidationError(RuntimeError):
    """Vector embedding thiếu, sai số chiều quy định hoặc là zero vector."""


class RetrievalResultValidationError(RuntimeError):
    """Kết quả trả về từ vector store không hợp lệ (ví dụ score không hữu hạn)."""


def _validate_embedding_vector(emb: Sequence[float], label: str) -> None:
    if len(emb) != EXPECTED_EMBEDDING_DIM:
        raise EmbeddingValidationError(
            f"{label} sai kích thước ({len(emb)} != {EXPECTED_EMBEDDING_DIM})."
        )
    if not all(
        not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v)
        for v in emb
    ):
        raise EmbeddingValidationError(f"{label} chứa giá trị không hữu hạn.")
    if not any(v != 0.0 for v in emb):
        raise EmbeddingValidationError(f"{label} không được là zero vector.")


def _validate_document_embedding(emb: Sequence[float], label: str) -> None:
    # Only accelerate the common document path. Preserve validation errors
    # and the original semantics for mixed types and other sequences.
    if type(emb) is list and len(emb) == EXPECTED_EMBEDDING_DIM and all(
        t is float for t in map(type, emb)
    ):
        if all(map(math.isfinite, emb)) and any(v != 0.0 for v in emb):
            return
    _validate_embedding_vector(emb, label)


def _validate_chunks_and_embeddings(
    chunks: Sequence[DocumentChunk],
    embeddings: Sequence[Sequence[float]],
) -> None:
    if not chunks:
        raise InvalidPDFError("Không trích xuất được đoạn văn bản (chunk) nào từ tệp PDF.")
    if len(chunks) != len(embeddings):
        raise EmbeddingValidationError("Số lượng chunks và vectors embedding không khớp.")

    for idx, (chunk, emb) in enumerate(zip(chunks, embeddings)):
        if not chunk.content or not chunk.content.strip():
            raise InvalidPDFError(f"Chunk tại vị trí {idx} bị rỗng.")
        _validate_document_embedding(emb, f"Embedding tại vị trí {idx}")


@stage("ingest_total")
def ingest_document(
    thesis_id: str,
    file_path: str | Path,
    chunk_size: int = 750,
    chunk_overlap: int = 120,
    embedder: Optional[LocalEmbedder] = None,
    llm_adapter: Optional[BaseLLMAdapter] = None,
    database_url: Optional[str] = None,
    store_to_db: bool = True,
) -> IngestResponse:
    """Chạy toàn bộ pipeline /rag/ingest theo thứ tự an toàn dữ liệu:
    Parse + Chunk + Embed -> Extract & Validate DomainContext -> Atomic DB upsert -> READY.
    """
    canonical_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")
    pages, chunks, embeddings = process_pdf_local(
        thesis_id=canonical_thesis_id,
        file_path=file_path,
        chunk_size=chunk_size,
        chunk_overlap=chunk_overlap,
        embedder=embedder,
    )
    with stage("embedding_validation"):
        _validate_chunks_and_embeddings(chunks, embeddings)

    # Hoàn tất trích xuất và kiểm tra DomainContext trước khi chạm vào bảng document_chunks
    with stage("domain_context"):
        domain_context = extract_domain_context(
            pages=pages,
            thesis_id=canonical_thesis_id,
            adapter=llm_adapter,
        )
        if domain_context.thesis_id.lower() != canonical_thesis_id:
            raise ValueError("DomainContext.thesis_id không khớp thesis_id của tài liệu.")

    if store_to_db:
        with stage("database_upsert"):
            upsert_document_chunks(
                thesis_id=canonical_thesis_id,
                chunks=chunks,
                embeddings=embeddings,
                database_url=database_url,
            )

    return IngestResponse(
        thesis_id=canonical_thesis_id,
        status="READY",
        total_pages=len(pages),
        total_chunks=len(chunks),
        domain_context=domain_context,
    )


def retrieve_chunks(
    thesis_id: str,
    query: str,
    top_k: int = 4,
    embedder: Optional[LocalEmbedder] = None,
    database_url: Optional[str] = None,
) -> RetrieveResponse:
    """Chạy truy vấn /rag/retrieve qua pgvector, lọc chính xác thesis_id."""
    canonical_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")
    cleaned_query = (query or "").strip()
    if not cleaned_query:
        raise ValueError("query không được để trống.")
    if type(top_k) is not int or top_k < 1 or top_k > 20:
        raise ValueError("top_k phải là số nguyên trong khoảng 1..20.")

    emb_model = embedder or get_embedder()
    query_emb = emb_model.embed_query(cleaned_query)
    _validate_embedding_vector(query_emb, "Query embedding")

    chunks = search_similar_chunks(
        thesis_id=canonical_thesis_id,
        query_embedding=query_emb,
        top_k=top_k,
        database_url=database_url,
    )
    for chunk in chunks:
        if (
            isinstance(chunk.score, bool)
            or not isinstance(chunk.score, (int, float))
            or not math.isfinite(chunk.score)
        ):
            raise RetrievalResultValidationError(
                f"Chunk {chunk.chunk_id} trả về từ retrieval có score không hữu hạn."
            )
    return RetrieveResponse(thesis_id=canonical_thesis_id, chunks=chunks)
