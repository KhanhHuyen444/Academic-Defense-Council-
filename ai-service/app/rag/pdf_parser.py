"""PDF Parser giữ chính xác số trang (page_number) và chuẩn hóa tiếng Việt Unicode NFC."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import List


@dataclass
class PageContent:
    """Nội dung văn bản trích xuất từ một trang PDF (1-indexed)."""

    page_number: int
    text: str


def normalize_vietnamese_text(raw_text: str) -> str:
    """Chuẩn hóa Unicode NFC và làm sạch khoảng trắng thừa nhưng giữ ranh giới đoạn."""
    if not raw_text:
        return ""

    text = unicodedata.normalize("NFC", raw_text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # Loại bỏ ký tự điều khiển vô hình (giữ \n và \t)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200d\ufeff]", "", text)
    # Nối từ bị ngắt gạch nối ở cuối dòng
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)
    # Gộp nhiều khoảng trắng trên cùng 1 dòng
    text = re.sub(r"[ \t]+", " ", text)
    # Giữ tối đa 1 dòng trống để bảo toàn ranh giới đoạn văn
    text = re.sub(r"\n{3,}", "\n\n", text)
    # Cắt khoảng trắng đầu/cuối từng dòng
    lines = [line.strip() for line in text.split("\n")]
    return "\n".join(lines).strip()


def _parse_with_pypdf(pdf_path: Path) -> List[PageContent]:
    from pypdf import PdfReader

    reader = PdfReader(str(pdf_path))
    pages: List[PageContent] = []
    for idx, page in enumerate(reader.pages, start=1):
        raw = page.extract_text() or ""
        cleaned = normalize_vietnamese_text(raw)
        pages.append(PageContent(page_number=idx, text=cleaned))
    return pages


def _parse_with_pymupdf(pdf_path: Path) -> List[PageContent]:
    import pymupdf as fitz  # PyMuPDF

    pages: List[PageContent] = []
    with fitz.open(str(pdf_path)) as doc:
        for idx, page in enumerate(doc, start=1):
            raw = page.get_text("text") or ""
            cleaned = normalize_vietnamese_text(raw)
            pages.append(PageContent(page_number=idx, text=cleaned))
    return pages


def parse_pdf(file_path: str | Path, prefer_pymupdf: bool = True) -> List[PageContent]:
    """Đọc file PDF từng trang, trả về danh sách PageContent với page_number bắt đầu từ 1.

    Mặc định ưu tiên PyMuPDF (fitz) nếu đã cài vì khả năng xử lý font tiếng Việt tốt hơn,
    và tự động fallback sang pypdf (có sẵn trong requirements.txt).
    """
    pdf_path = Path(file_path)
    if not pdf_path.exists():
        raise FileNotFoundError(f"Không tìm thấy file PDF: {pdf_path}")
    if pdf_path.suffix.lower() != ".pdf":
        raise ValueError(f"File không phải định dạng PDF: {pdf_path}")

    if prefer_pymupdf:
        try:
            return _parse_with_pymupdf(pdf_path)
        except ImportError:
            pass

    return _parse_with_pypdf(pdf_path)
