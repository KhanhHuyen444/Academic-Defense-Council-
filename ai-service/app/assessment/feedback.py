"""Internal Vietnamese feedback derived from the scoring trace, never a public result."""
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .schemas import Score
from .session_aggregation import SessionAssessmentResult

Dimension = Literal["D1", "D2", "D3", "D4", "D5"]
NAMES = {
    "D1": "Hiểu biết nghiên cứu", "D2": "Lập luận học thuật",
    "D3": "Biện minh dựa trên bằng chứng", "D4": "Khả năng đáp ứng",
    "D5": "Phản tư phản biện",
}
SUGGESTIONS = {
    "D1": "Nên đối chiếu phần giải thích với các yếu tố cốt lõi của khóa luận.",
    "D2": "Nên làm rõ mối liên hệ giữa tuyên bố và lý do trong từng lập luận.",
    "D3": "Nên gắn từng khẳng định với căn cứ cụ thể và phạm vi áp dụng.",
    "D4": "Nên trả lời trực tiếp từng điểm được làm rõ hoặc chất vấn, kèm lý do phù hợp.",
    "D5": "Nên giải thích ảnh hưởng của giới hạn đến kết quả và cân nhắc phương án khi có cơ hội.",
}
DESCRIPTIONS = {
    "all_match": "phần giải thích khớp nội dung nghiên cứu",
    "most_match": "phần lớn giải thích khớp nội dung nghiên cứu",
    "main_mismatch": "giải thích lệch nội dung chính",
    "partial_match": "giải thích mới khớp một phần",
    "all_minor_drift": "giải thích chỉ có sai lệch nhỏ",
    "consistent": "các lượt giải thích nhất quán",
    "central_conflict": "có mâu thuẫn ở nội dung trung tâm",
    "minor_conflict": "có sai lệch nhỏ giữa các lượt",
    "all_core": "các yếu tố cốt lõi được nêu đầy đủ",
    "most_independent": "phần lớn yếu tố được nêu độc lập",
    "mainly_prompted": "nội dung chủ yếu xuất hiện sau gợi ý",
    "many_missing": "còn thiếu nhiều yếu tố cốt lõi",
    "none_correct_independent": "chưa ghi nhận yếu tố cốt lõi được nêu đúng và độc lập",
    "repeat_or_evade": "phần trả lời chủ yếu lặp lại hoặc né nội dung",
    "some_prompted": "một phần nội dung xuất hiện sau gợi ý",
    "all_clear": "các tuyên bố được nêu rõ",
    "most_clear": "phần lớn tuyên bố được nêu rõ",
    "claim": "có tuyên bố xác định được", "no_claim": "chưa có tuyên bố xác định được",
    "all_linked": "lý do được nối với tuyên bố",
    "most_linked_minor_gaps": "phần lớn lý do có liên hệ với tuyên bố",
    "no_link": "chưa thấy liên hệ giữa lý do và tuyên bố",
    "only_repetition": "nội dung chỉ lặp lại phần được cung cấp",
    "partial_links_rest_assertions": "mới có một phần liên hệ giữa lý do và tuyên bố",
    "logical_consistent": "các bước lập luận hợp lý và nhất quán",
    "no_central_conflict": "chưa thấy mâu thuẫn trung tâm",
    "minor_reversal_or_conflict": "có bước đảo chiều hoặc mâu thuẫn nhỏ",
    "link_after_prompt": "liên hệ được nêu sau gợi ý",
    "all_specific": "căn cứ được nêu cụ thể", "most_specific": "phần lớn căn cứ được nêu cụ thể",
    "partial_specific": "căn cứ mới cụ thể một phần", "no_concrete_basis": "chưa nêu căn cứ cụ thể",
    "indirect": "căn cứ liên quan gián tiếp", "direct": "căn cứ liên quan trực tiếp",
    "relevant": "căn cứ liên quan đến tuyên bố", "irrelevant": "căn cứ chưa liên quan đến tuyên bố",
    "proportionate": "phạm vi tuyên bố tương xứng với căn cứ",
    "clear_overreach": "tuyên bố vượt phạm vi căn cứ", "slight_overreach": "tuyên bố hơi vượt phạm vi căn cứ",
    "all_checkable_match": "các căn cứ có thể kiểm tra đều khớp nguồn",
    "no_contradiction": "chưa thấy mâu thuẫn với nguồn đã kiểm tra",
    "correctable_still_supports": "căn cứ cần điều chỉnh nhưng vẫn hỗ trợ tuyên bố",
    "main_contradiction_defeats_claim": "mâu thuẫn chính làm suy yếu tuyên bố",
    "all_parts": "câu trả lời giải quyết các phần của câu hỏi",
    "partial_focus": "câu trả lời mới giải quyết một phần trọng tâm",
    "most_focused_minor_omissions": "phần lớn câu trả lời đúng trọng tâm, còn thiếu chi tiết nhỏ",
    "most_off_topic": "phần lớn câu trả lời lệch trọng tâm", "off_topic": "câu trả lời lệch trọng tâm",
    "ordinary_focused": "câu trả lời thông thường đúng trọng tâm",
    "no_evasion_or_repetition": "chưa thấy né tránh hoặc lặp lại",
    "clarifies_or_admits_unknown": "phần làm rõ trả lời đúng điểm hoặc nêu điều chưa biết",
    "on_point_brief": "phản hồi ngắn và đúng điểm",
    "always_verbatim": "phần làm rõ lặp lại nguyên văn nội dung được cung cấp",
    "always_unreasoned": "phản hồi chất vấn thiếu lý do",
    "concedes_or_reasserts_without_answer": "phản hồi chưa giải quyết điểm chất vấn",
    "direct_reasoned_response": "phản hồi trực tiếp điểm chất vấn và có lý do",
    "no_unreasoned_concession": "chưa thấy nhượng bộ thiếu lý do",
    "specific": "giới hạn được nêu cụ thể", "specific_matches_thesis": "giới hạn cụ thể và phù hợp khóa luận",
    "generic": "giới hạn mới được nêu chung", "no_impact_explanation": "chưa giải thích ảnh hưởng của giới hạn",
    "reasoned_impact": "ảnh hưởng đến kết quả được giải thích có lý do",
    "explains_impact": "có giải thích ảnh hưởng của giới hạn",
    "new_specific_after_ai": "có bổ sung cụ thể sau gợi ý của AI",
    "prompted_little_added": "phần bổ sung sau gợi ý còn ít",
    "imperfect_but_right_direction": "hướng nhận diện giới hạn phù hợp nhưng chưa đầy đủ",
    "denial_evasion_or_incorrect": "phần phản tư chưa làm rõ giới hạn phù hợp",
}


class _Internal(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)


class DimensionFeedback(_Internal):
    score: Score | None
    evidence_turns: list[int]
    rationale: str
    state: Literal["scored", "NE-O", "NE-V", "unresolved"]

    @model_validator(mode="after")
    def consistent_score(self):
        if ((self.state == "scored" and (type(self.score) is not int or not self.evidence_turns))
                or (self.state in ("NE-O", "NE-V") and self.score != self.state)
                or (self.state == "unresolved" and (self.score is not None or self.evidence_turns))):
            raise ValueError("Score does not match feedback state")
        return self

    @field_validator("rationale")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("Empty rationale")
        return value

    @field_validator("evidence_turns")
    @classmethod
    def unique_turns(cls, value):
        if any(i < 0 for i in value) or len(set(value)) != len(value):
            raise ValueError("Invalid evidence turns")
        return value


class FeedbackDimensions(_Internal):
    D1: DimensionFeedback
    D2: DimensionFeedback
    D3: DimensionFeedback
    D4: DimensionFeedback
    D5: DimensionFeedback


class InternalFeedback(_Internal):
    session_id: UUID
    dimensions: FeedbackDimensions
    overall_feedback: str = Field(min_length=1)
    status: Literal["complete", "partial"]

    @field_validator("overall_feedback")
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError("Empty overall feedback")
        return value


def _dimension(session, row, state):
    result = row.result
    code = result.gate.dimension
    if state not in ("scored", "NE-O", "NE-V"):
        return DimensionFeedback(score=None, evidence_turns=[], state="unresolved",
            rationale=f"{NAMES[code]} chưa đủ căn cứ để xác định mức đánh giá. Cần rà soát bằng chứng và điều kiện chấm.")
    if state in ("NE-O", "NE-V"):
        relevant = {g.code for g in result.gate.indicators if g.evidence and
                    g.evidence.summary.derived_status == ("E5.1" if state == "NE-O" else "E5.2")}
        turns = _turns(session, result, relevant, credit_only=False)
        reason = ("Chưa có cơ hội quan sát phù hợp để chấm chiều này."
                  if state == "NE-O" else "Phạm vi bằng chứng hiện có chưa cho phép xác minh chỉ báo theo Rubric.")
        return DimensionFeedback(score=state, evidence_turns=turns, state=state,
                                 rationale=f"{NAMES[code]}: {reason}")
    branches = result.matched_branches
    selected = {term for level, terms in branches if level == result.anchor_score for term in terms}
    supporting = [f for f in result.findings if f.met is True and f.condition in selected]
    turns = _turns(session, result, {f.indicator for f in supporting}, credit_only=True,
                   instances={(f.indicator, k) for f in supporting for k in f.instance_keys})
    if not turns or result.preview_score is None:
        return _dimension(session, row, "unresolved")
    # Translate the scored conditions; retain free-form reasons in the trace.
    reasons = list(dict.fromkeys(DESCRIPTIONS.get(f.condition.split(".", 1)[1])
                                 for f in supporting))
    reasons = [r for r in reasons if r]
    text = f"{NAMES[code]} được đánh giá mức {result.preview_score}. "
    text += f"Tại lượt {', '.join(map(str, turns))}, ghi nhận " + (
        ", ".join(reasons) if reasons else "bằng chứng liên kết với chỉ báo") + "."
    if result.assistance and result.assistance.ceiling is not None:
        text += " Mức sau điều chỉnh phản ánh giới hạn do nội dung trọng tâm được AI gợi ý cụ thể."
    if result.preview_score < 4:
        text += " " + SUGGESTIONS[code]
    return DimensionFeedback(score=result.preview_score, evidence_turns=turns, state="scored", rationale=text)


def _turns(session, result, codes, *, credit_only, instances=None):
    notes = {(a.turn_index, a.start, a.end): a for a in session.package.e4 or ()}
    selected = set()
    for group in result.evidence:
        code = group.summary.indicator
        if code not in codes:
            continue
        for item in group.observations.instances or ():
            if instances is not None and (code, item.instance_key) not in instances:
                continue
            for span in item.spans:
                if credit_only:
                    note = notes.get((span.turn_index, span.start, span.end)) if span.references_e4 else None
                    if note is None or note.label == "N4" or code not in note.indicators:
                        continue
                selected.add(span.turn_index)
    return [t.turn_index for t in session.package.e1.turns if t.turn_index in selected]


def build_feedback(session: SessionAssessmentResult) -> InternalFeedback:
    if not session.preview_enabled:
        raise ValueError("Scoring preview is unavailable")
    states = dict(session.states)
    dimensions = {row.result.gate.dimension: _dimension(session, row, states[row.result.gate.dimension])
                  for row in session.dimensions}
    if set(dimensions) != set(NAMES):
        raise ValueError("All dimensions are required")
    scored = [code for code in NAMES if dimensions[code].state == "scored"]
    if scored:
        best = max(scored, key=lambda code: dimensions[code].score)
        turns = ", ".join(map(str, dimensions[best].evidence_turns))
        if dimensions[best].score >= 3:
            overall = f"Điểm nổi bật tương đối là {NAMES[best].lower()}, có bằng chứng ở lượt {turns}. "
        else:
            overall = f"Các chiều có thể chấm còn cần củng cố, với bằng chứng ở lượt {turns}. "
        lower = [code for code in scored if dimensions[code].score < 4]
        if lower:
            overall += " ".join(SUGGESTIONS[code] for code in lower)
        if all(dimensions[code].score == 4 for code in scored):
            overall += "Nên tiếp tục gắn các lập luận với bằng chứng cụ thể khi phản biện."
    else:
        overall = "Chưa đủ căn cứ để tổng hợp nhận xét năng lực phản biện. Cần rà soát dữ liệu quan sát."
    partial = any(d.state == "unresolved" for d in dimensions.values()) or bool(session.blockers)
    return InternalFeedback(session_id=session.session_id, dimensions=FeedbackDimensions(**dimensions),
                            overall_feedback=overall.strip(), status="partial" if partial else "complete")


def validate_feedback(session: SessionAssessmentResult, feedback: InternalFeedback) -> None:
    """Check against the original scoring trace, including order and exact citations."""
    checked = InternalFeedback.model_validate(feedback.model_dump())
    if checked != build_feedback(session):
        raise ValueError("Feedback differs from the scoring trace")
