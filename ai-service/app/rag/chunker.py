"""Chunking văn bản PDF giữ chính xác page_number và tạo overlap nhẹ."""

from __future__ import annotations

import uuid
from typing import List

from pydantic import BaseModel, Field

from app.rag.pdf_parser import PageContent


class DocumentChunk(BaseModel):
    """Một chunk văn bản chuẩn bị lưu vào bảng document_chunks (pgvector)."""

    chunk_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    thesis_id: str
    page_number: int = Field(..., ge=1)
    chunk_index: int = Field(..., ge=0)
    content: str = Field(..., min_length=1)


def _split_text_with_overlap(text: str, chunk_size: int, overlap: int) -> List[str]:
    """Cắt một chuỗi dài thành các đoạn có overlap nhẹ, ưu tiên ngắt ở ranh giới đoạn/câu/từ."""
    cleaned = text.strip()
    if not cleaned:
        return []
    if len(cleaned) <= chunk_size:
        return [cleaned]

    parts: List[str] = []
    start = 0
    text_len = len(cleaned)

    while start < text_len:
        end = min(start + chunk_size, text_len)

        if end < text_len:
            # Ưu tiên ngắt ở xuống đoạn, xuống dòng, dấu kết câu, hoặc khoảng trắng
            min_cut = start + int(chunk_size * 0.55)
            cut = -1
            for sep in ("\n\n", "\n", ". ", "? ", "! ", "; ", ", ", " "):
                pos = cleaned.rfind(sep, min_cut, end)
                if pos != -1:
                    cut = pos + len(sep)
                    break
            if cut > start:
                end = cut

        piece = cleaned[start:end].strip()
        if piece:
            parts.append(piece)

        if end >= text_len:
            break

        next_start = max(end - overlap, start + 1)
        # Tránh bắt đầu giữa chừng một từ
        if next_start > 0 and next_start < text_len and cleaned[next_start - 1] not in " \n\t":
            ws_pos = cleaned.find(" ", next_start, end)
            if ws_pos != -1:
                next_start = ws_pos + 1
        start = next_start

    return parts


def chunk_pages(
    pages: List[PageContent],
    thesis_id: str,
    chunk_size: int = 750,
    chunk_overlap: int = 120,
    min_chunk_chars: int = 40,
) -> List[DocumentChunk]:
    """Cắt từng trang thành các chunk kèm overlap nhẹ.

    Mỗi chunk chỉ thuộc về 1 trang duy nhất để đảm bảo trích dẫn `page_number` chính xác 100%.
    """
    if chunk_size <= 0:
        raise ValueError("chunk_size phải > 0")
    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap phải >= 0 và < chunk_size")

    chunks: List[DocumentChunk] = []
    chunk_index = 0

    for page in pages:
        if not page.text or not page.text.strip():
            continue

        raw_pieces = _split_text_with_overlap(page.text, chunk_size, chunk_overlap)
        for piece in raw_pieces:
            if len(piece) < min_chunk_chars and len(raw_pieces) > 1:
                continue
            chunks.append(
                DocumentChunk(
                    chunk_id=str(uuid.uuid4()),
                    thesis_id=thesis_id,
                    page_number=page.page_number,
                    chunk_index=chunk_index,
                    content=piece,
                )
            )
            chunk_index += 1

    return chunks
