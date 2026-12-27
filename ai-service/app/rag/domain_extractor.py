"""Trích xuất DomainContext đúng 7 trường JSON theo docs/API_CONTRACT.md (Mục 3)."""

from __future__ import annotations

import json
import os
import re
from typing import List, Optional

from app.adapters.llm_adapter import BaseLLMAdapter, LLMConfigurationError, get_llm_adapter
from app.models.state import DomainContext, validate_non_nil_uuid
from app.rag.pdf_parser import PageContent

DOMAIN_CONTEXT_SYSTEM_PROMPT = """Bạn là chuyên gia phân tích khóa luận/báo cáo học thuật tiếng Việt.
Nhiệm vụ: Đọc nội dung trích xuất từ khóa luận PDF và trả về DUY NHẤT 1 đối tượng JSON hợp lệ khớp chính xác schema sau (đúng 7 trường, không thêm trường thừa, không bọc markdown):
{
  "thesis_id": "<giữ nguyên thesis_id được cung cấp>",
  "field": "<lĩnh vực nghiên cứu / chuyên ngành, ngắn gọn>",
  "topic": "<tên đề tài khóa luận>",
  "technologies": ["<công nghệ/công cụ/thuật toán chính 1>", "..."],
  "methodology": "<phương pháp nghiên cứu chính>",
  "key_objectives": ["<mục tiêu cốt lõi 1>", "<mục tiêu cốt lõi 2>", "..."],
  "summary": "<tóm tắt 3-5 câu về nội dung cốt lõi, phương pháp và kết quả dự kiến/đạt được của khóa luận>"
}

Quy tắc bắt buộc:
- Chỉ dựa trên nội dung văn bản được cung cấp, tuyệt đối không bịa thông tin.
- Giữ nguyên tiếng Việt học thuật chuẩn xác, đúng dấu.
- `technologies` và `key_objectives` phải là mảng chuỗi (array of strings).
- Trả về đúng JSON hợp lệ.
"""


def select_context_excerpt(pages: List[PageContent], max_chars: int = 12000) -> str:
    """Chọn các trang giàu thông tin nhất (bìa, tóm tắt, mở đầu, phương pháp, kết luận)."""
    non_empty = [p for p in pages if p.text.strip()]
    if not non_empty:
        return ""

    # Luôn ưu tiên 6 trang đầu + các trang chứa từ khóa phương pháp/kết luận + 2 trang cuối
    selected_indices = set(range(min(6, len(non_empty))))
    keywords = re.compile(
        r"(tóm tắt|abstract|mục tiêu|phương pháp|công nghệ|kiến trúc|kết luận|hạn chế|giới hạn|đóng góp)",
        re.IGNORECASE,
    )
    for i, page in enumerate(non_empty):
        if keywords.search(page.text):
            selected_indices.add(i)
    if len(non_empty) >= 2:
        selected_indices.add(len(non_empty) - 1)
        selected_indices.add(len(non_empty) - 2)

    parts: List[str] = []
    total_len = 0
    for i in sorted(selected_indices):
        page = non_empty[i]
        block = f"--- TRANG {page.page_number} ---\n{page.text.strip()}"
        if total_len + len(block) > max_chars:
            remaining = max_chars - total_len
            if remaining > 200:
                parts.append(block[:remaining].rstrip() + "...")
            break
        parts.append(block)
        total_len += len(block) + 2

    return "\n\n".join(parts)


_PLACEHOLDER_API_KEYS = {
    "",
    "your-personal-gemini-free-tier-key",
    "your-api-key",
    "changeme",
}


def build_domain_context_prompt(pages: List[PageContent], thesis_id: str, max_chars: int = 12000) -> str:
    """Tạo user prompt để trích xuất DomainContext (đã loại bỏ PII khỏi excerpt)."""
    from app.agents.data_loader import sanitize_pii_for_llm

    canonical_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")
    excerpt = sanitize_pii_for_llm(select_context_excerpt(pages, max_chars=max_chars))
    return (
        f"thesis_id: {canonical_thesis_id}\n\n"
        "Dưới đây là nội dung trích xuất từ khóa luận PDF (kèm số trang thực):\n\n"
        f"{excerpt}\n\n"
        "Hãy trích xuất đối tượng JSON DomainContext gồm đúng 7 trường theo yêu cầu."
    )


def _strip_json_fences(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    return cleaned.strip()


def extract_domain_context(
    pages: List[PageContent],
    thesis_id: str,
    adapter: Optional[BaseLLMAdapter] = None,
    max_chars: int = 12000,
) -> DomainContext:
    """Gọi LLM (Gemini Free Tier qua adapter có sẵn) để trích xuất DomainContext chuẩn 7 trường."""
    if not pages:
        raise ValueError("Danh sách trang PDF rỗng, không thể trích xuất DomainContext.")

    canonical_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")

    api_key = os.getenv("LLM_API_KEY", "").strip()
    if adapter is None and (api_key in _PLACEHOLDER_API_KEYS or api_key.startswith("your-personal-")):
        raise LLMConfigurationError(
            "Chưa cấu hình LLM_API_KEY hợp lệ trong cấu hình môi trường."
        )

    llm = adapter or get_llm_adapter()
    user_prompt = build_domain_context_prompt(pages, thesis_id=canonical_thesis_id, max_chars=max_chars)
    resp = llm.generate(
        system_prompt=DOMAIN_CONTEXT_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        json_mode=True,
    )

    raw_json = _strip_json_fences(resp.text)
    data = json.loads(raw_json)

    from app.agents.data_loader import (
        sanitize_domain_context_for_llm,
        validate_domain_context_raw,
    )

    # Validate raw JSON đủ 7 trường, đúng kiểu dữ liệu và không tự ghi đè thesis_id
    validated = validate_domain_context_raw(data)
    if validated.thesis_id.lower() != canonical_thesis_id:
        raise ValueError(
            f"DomainContext.thesis_id ({validated.thesis_id}) không khớp thesis_id tài liệu ({canonical_thesis_id})."
        )

    cleaned = DomainContext(
        thesis_id=canonical_thesis_id,
        field=validated.field.strip(),
        topic=validated.topic.strip(),
        technologies=[item.strip() for item in validated.technologies if item.strip()],
        methodology=validated.methodology.strip(),
        key_objectives=[item.strip() for item in validated.key_objectives if item.strip()],
        summary=validated.summary.strip(),
    )
    sanitized = sanitize_domain_context_for_llm(cleaned)
    if not sanitized.field or not sanitized.topic or not sanitized.summary:
        raise ValueError("DomainContext trích xuất thiếu nội dung field, topic hoặc summary.")
    return sanitized
