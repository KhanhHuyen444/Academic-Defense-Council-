"""Truy cập bảng document_chunks (PostgreSQL + pgvector) do AI Service quản lý riêng."""

from __future__ import annotations

import os
from typing import List, Optional, Sequence, Tuple

import psycopg
from pgvector.psycopg import register_vector
from pydantic import BaseModel

from app.rag.chunker import DocumentChunk


class RetrievedChunk(BaseModel):
    """Schema chunk trả về theo Mục 4.2 API_CONTRACT.md (/rag/retrieve)."""

    chunk_id: str
    page_number: int
    content: str
    score: float


def get_database_url() -> str:
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("Thiếu biến môi trường DATABASE_URL.")
    # Prisma dùng ?schema=public mà psycopg không hỗ trợ tham số này
    if "?schema=" in url:
        base, query = url.split("?", 1)
        params = [p for p in query.split("&") if not p.startswith("schema=")]
        url = f"{base}?{'&'.join(params)}" if params else base
    return url


def _connect(database_url: Optional[str] = None) -> psycopg.Connection:
    conn = psycopg.connect(database_url or get_database_url())
    register_vector(conn)
    return conn


def upsert_document_chunks(
    thesis_id: str,
    chunks: Sequence[DocumentChunk],
    embeddings: Sequence[Sequence[float]],
    database_url: Optional[str] = None,
) -> int:
    """Lưu danh sách chunk + embedding 384 chiều vào bảng document_chunks.

    Xóa chunk cũ cùng thesis_id trước khi chèn lại để hỗ trợ re-ingest sạch.
    """
    if len(chunks) != len(embeddings):
        raise ValueError("Số lượng chunks và embeddings phải bằng nhau.")

    with _connect(database_url) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM document_chunks WHERE thesis_id = %s", (thesis_id,))
            cur.executemany(
                """
                INSERT INTO document_chunks (chunk_id, thesis_id, page_number, chunk_index, content, embedding)
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                [
                    (c.chunk_id, c.thesis_id, c.page_number, c.chunk_index, c.content, list(emb))
                    for c, emb in zip(chunks, embeddings)
                ],
            )
        conn.commit()
    return len(chunks)


def search_similar_chunks(
    thesis_id: str,
    query_embedding: Sequence[float],
    top_k: int = 4,
    database_url: Optional[str] = None,
) -> List[RetrievedChunk]:
    """Truy vấn cosine similarity top_k chunks thuộc thesis_id trong pgvector."""
    with _connect(database_url) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT chunk_id::text,
                       page_number,
                       content,
                       (1 - (embedding <=> %s::vector)) AS score
                FROM document_chunks
                WHERE thesis_id = %s
                ORDER BY embedding <=> %s::vector
                LIMIT %s
                """,
                (list(query_embedding), thesis_id, list(query_embedding), top_k),
            )
            rows: List[Tuple[str, int, str, float]] = cur.fetchall()

    return [
        RetrievedChunk(
            chunk_id=row[0],
            page_number=int(row[1]),
            content=row[2],
            score=round(float(row[3]), 4),
        )
        for row in rows
    ]
