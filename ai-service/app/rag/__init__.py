# Thái Bình triển khai PDF Parser, Chunking, Embedding, pgvector tại đây
from app.rag.chunker import DocumentChunk, chunk_pages
from app.rag.domain_extractor import (
    DOMAIN_CONTEXT_SYSTEM_PROMPT,
    build_domain_context_prompt,
    extract_domain_context,
)
from app.rag.embedder import (
    DEFAULT_EMBEDDING_MODEL,
    EXPECTED_EMBEDDING_DIM,
    LocalEmbedder,
    get_embedder,
)
from app.rag.pdf_parser import PageContent, normalize_vietnamese_text, parse_pdf
from app.rag.pipeline import (
    IngestResponse,
    RetrieveResponse,
    ingest_document,
    process_pdf_local,
    retrieve_chunks,
    retrieve_in_memory,
)
from app.rag.router import router as rag_router
from app.rag.vector_store import RetrievedChunk, search_similar_chunks, upsert_document_chunks

__all__ = [
    "DEFAULT_EMBEDDING_MODEL",
    "DOMAIN_CONTEXT_SYSTEM_PROMPT",
    "DocumentChunk",
    "EXPECTED_EMBEDDING_DIM",
    "IngestResponse",
    "LocalEmbedder",
    "PageContent",
    "RetrieveResponse",
    "RetrievedChunk",
    "build_domain_context_prompt",
    "chunk_pages",
    "extract_domain_context",
    "get_embedder",
    "ingest_document",
    "normalize_vietnamese_text",
    "parse_pdf",
    "process_pdf_local",
    "rag_router",
    "retrieve_chunks",
    "retrieve_in_memory",
    "search_similar_chunks",
    "upsert_document_chunks",
]
