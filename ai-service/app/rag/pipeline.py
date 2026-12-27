"""Pipeline RAG tổng hợp: PDF Parser -> Chunking -> Embedding (384) -> DomainContext -> pgvector."""

from __future__ import annotations

import math
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from pydantic import BaseModel

from app.adapters.llm_adapter import BaseLLMAdapter
from app.models.state import DomainContext
from app.rag.chunker import DocumentChunk, chunk_pages
from app.rag.domain_extractor import extract_domain_context
from app.rag.embedder import LocalEmbedder, get_embedder
from app.rag.pdf_parser import PageContent, parse_pdf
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
    pages = parse_pdf(file_path)
    chunks = chunk_pages(
        pages=pages,
        thesis_id=thesis_id,
        chunk_size=chunk_size,
        chunk_overlap=chunk_overlap,
    )
    emb_model = embedder or get_embedder()
    embeddings = emb_model.embed_texts([c.content for c in chunks])
    return pages, chunks, embeddings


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
    """Chạy toàn bộ pipeline /rag/ingest."""
    pages, chunks, embeddings = process_pdf_local(
        thesis_id=thesis_id,
        file_path=file_path,
        chunk_size=chunk_size,
        chunk_overlap=chunk_overlap,
        embedder=embedder,
    )

    if store_to_db:
        upsert_document_chunks(
            thesis_id=thesis_id,
            chunks=chunks,
            embeddings=embeddings,
            database_url=database_url,
        )

    domain_context = extract_domain_context(
        pages=pages,
        thesis_id=thesis_id,
        adapter=llm_adapter,
    )

    return IngestResponse(
        thesis_id=thesis_id,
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
    """Chạy truy vấn /rag/retrieve qua pgvector."""
    emb_model = embedder or get_embedder()
    query_emb = emb_model.embed_query(query)
    chunks = search_similar_chunks(
        thesis_id=thesis_id,
        query_embedding=query_emb,
        top_k=top_k,
        database_url=database_url,
    )
    return RetrieveResponse(thesis_id=thesis_id, chunks=chunks)
