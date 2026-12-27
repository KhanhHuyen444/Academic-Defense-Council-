import re
from dataclasses import dataclass, field
from typing import Dict, List, Sequence, Set

from app.models.state import EvidenceChunk, LLMQuestionOutput, RetrievedChunk

_STOPWORDS: Set[str] = {
    "anh", "bạn", "bằng", "bởi", "các", "cái", "cần", "chỉ", "cho", "chưa", "có",
    "còn", "của", "cùng", "đã", "đang", "đây", "để", "đến", "đề", "đó", "được",
    "em", "gì", "hay", "hãy", "hiện", "hơn", "khi", "không", "khóa", "là", "làm",
    "luận", "mà", "một", "nào", "này", "nêu", "nên", "nếu", "nghiên", "như", "nhưng",
    "những", "nói", "nội", "phải", "phần", "qua", "ra", "rằng", "rõ", "sao", "sau",
    "sinh", "sự", "tại", "tài", "theo", "thế", "thì", "trong", "trên", "từ", "tức",
    "và", "vài", "về", "với", "vì", "vui", "lòng", "xin", "trình", "bày", "giải",
    "thích", "lượng", "tính", "cách", "điều", "cứu", "văn",
}
_WORD_RE = re.compile(r"[0-9a-zA-ZÀ-ỹ]+")


class CitationValidationError(ValueError):
    """Output LLM không hợp lệ về schema hoặc trích dẫn nguồn."""


def normalize_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _content_keywords(text: str) -> Set[str]:
    tokens = _WORD_RE.findall(text.lower())
    return {tok for tok in tokens if len(tok) >= 2 and tok not in _STOPWORDS}


@dataclass(frozen=True)
class ValidatedQuestionResult:
    output: LLMQuestionOutput
    evidence_available: bool
    heuristic_keyword_overlap: bool = True
    heuristic_warnings: List[str] = field(default_factory=list)


def validate_question_and_citations(
    output: LLMQuestionOutput,
    retrieved_chunks: Sequence[RetrievedChunk],
    *,
    require_evidence_when_available: bool = True,
) -> ValidatedQuestionResult:
    """
    Đối chiếu cứng (hard validation) evidence_chunks trả về từ LLM với retrieved_chunks:
    - chunk_id phải tồn tại trong retrieved_chunks
    - page_number phải khớp dữ liệu nguồn
    - snippet phải thực sự xuất hiện trong content nguồn (cho phép chuẩn hóa khoảng trắng)

    Lưu ý: kiểm tra trùng từ khóa (keyword overlap) chỉ là tín hiệu heuristic chẩn đoán,
    không chặn các trích dẫn hợp lệ khi câu hỏi và snippet diễn đạt bằng từ đồng nghĩa/khác cách.
    """
    question = output.raw_ai_question.strip()
    if not question:
        raise CitationValidationError("raw_ai_question không được để trống")

    if not retrieved_chunks:
        if output.evidence_chunks:
            raise CitationValidationError(
                "Không có retrieved chunks nhưng LLM lại trả về evidence_chunks"
            )
        return ValidatedQuestionResult(
            output=LLMQuestionOutput(raw_ai_question=question, evidence_chunks=[]),
            evidence_available=False,
            heuristic_keyword_overlap=True,
        )

    source_by_id: Dict[str, RetrievedChunk] = {
        chunk.chunk_id.lower(): chunk for chunk in retrieved_chunks
    }

    if require_evidence_when_available and not output.evidence_chunks:
        raise CitationValidationError(
            "Thiếu evidence_chunks mặc dù có retrieved chunks phù hợp"
        )

    question_keywords = _content_keywords(question)
    validated_chunks: List[EvidenceChunk] = []
    warnings: List[str] = []
    any_keyword_overlap = not bool(question_keywords)
    seen_pairs = set()

    for ev in output.evidence_chunks:
        key = ev.chunk_id.lower()
        source = source_by_id.get(key)
        if source is None:
            raise CitationValidationError(
                f"chunk_id không tồn tại trong retrieved chunks lượt hiện tại: {ev.chunk_id}"
            )
        if ev.page_number != source.page_number:
            raise CitationValidationError(
                f"page_number không khớp cho chunk {ev.chunk_id}: "
                f"nhận {ev.page_number}, nguồn là {source.page_number}"
            )

        norm_snippet = normalize_whitespace(ev.snippet)
        norm_content = normalize_whitespace(source.content)
        if not norm_snippet or norm_snippet not in norm_content:
            raise CitationValidationError(
                f"snippet không xuất hiện trong content nguồn của chunk {ev.chunk_id}"
            )

        if question_keywords:
            snippet_keywords = _content_keywords(norm_snippet)
            if question_keywords & snippet_keywords:
                any_keyword_overlap = True
            else:
                warnings.append(
                    f"Heuristic: ít trùng từ khóa bề mặt giữa câu hỏi và snippet trong chunk {source.chunk_id}"
                )

        dedup_key = (source.chunk_id, norm_snippet)
        if dedup_key in seen_pairs:
            continue
        seen_pairs.add(dedup_key)
        validated_chunks.append(
            EvidenceChunk(
                chunk_id=source.chunk_id,
                page_number=source.page_number,
                snippet=ev.snippet.strip(),
            )
        )

    return ValidatedQuestionResult(
        output=LLMQuestionOutput(raw_ai_question=question, evidence_chunks=validated_chunks),
        evidence_available=True,
        heuristic_keyword_overlap=any_keyword_overlap,
        heuristic_warnings=warnings,
    )
