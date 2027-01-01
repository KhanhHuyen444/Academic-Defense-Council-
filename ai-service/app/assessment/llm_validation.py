"""Check references to E1–E3. No semantic judgement is inferred from valid offsets."""
import unicodedata
from dataclasses import dataclass
from itertools import groupby

from .evidence import EvidencePackage
from .indicators import INDICATORS
from .llm_schemas import SemanticAnalysis
from .prompts import LockedCatalog

Segment = tuple[int, int, int]


def _comparison_text(text: str) -> str:
    # Normalize after slicing so offsets still refer to the original transcript.
    return " ".join(unicodedata.normalize("NFC", text.casefold()).split())


def _cited_questions(turns, spans):
    """Compare contiguous citations without bridging turns or uncited words."""
    ordered = sorted(spans, key=lambda s: (s.turn_index, s.start, s.end))
    for index, group in groupby(ordered, key=lambda s: s.turn_index):
        question = turns[index].question
        first = next(group)
        start, end = first.start, first.end
        for span in group:
            if question[end:span.start].strip():
                yield _comparison_text(question[start:end])
                start = span.start
            end = max(end, span.end)
        yield _comparison_text(question[start:end])


class ReferenceMismatch(ValueError):
    """Stable error codes only. Do not echo transcript or provider text."""


@dataclass(frozen=True)
class ReviewedSnapshot:
    """Trusted application input ONLY, never constructed from an adapter response.

    semantic_json must be an independently reviewed inventory (including absences,
    rationale and findings) bound to these exact sources. Additional attestations
    cover chronology, AI attribution and isolation of N5 content separately.
    """
    package: EvidencePackage
    catalog: LockedCatalog | None
    semantic_json: str
    turn_order: tuple[int, ...]
    transcript_complete: bool
    verified_ai_segments: frozenset[Segment] = frozenset()
    verified_new_parts: frozenset[Segment] = frozenset()


def segment(span) -> Segment:
    return span.turn_index, span.start, span.end


def validate_references(package: EvidencePackage, report: SemanticAnalysis, *,
                        catalog: LockedCatalog | None = None,
                        reviewed: ReviewedSnapshot | None = None,
                        independent: bool = False) -> tuple[str, ...]:
    if report.session_id != package.session_id:
        raise ReferenceMismatch("session_mismatch")
    if report.thesis_id != package.thesis_id:
        raise ReferenceMismatch("thesis_mismatch")
    turns = {t.turn_index: t for t in package.e1.turns}
    actions = {a.turn_index: a.actions for a in package.e2 or ()}
    chunks = {c.chunk_id for c in package.e3 or ()}
    issues = list(report.gaps)
    if report.analysis_status != "complete":
        issues.append("partial_analysis")
    if package.e2 is None:
        issues.append("missing_e2")
    if package.e3 is None:
        issues.append("missing_e3")
    if catalog is None:
        issues.append("missing_d1_catalog")
    elif ((catalog.session_id, catalog.thesis_id) != (package.session_id, package.thesis_id)
          or not set(catalog.chunk_ids) <= chunks):
        raise ReferenceMismatch("invalid_catalog")

    if independent and reviewed is not None:
        raise ReferenceMismatch("unexpected_review_snapshot")
    if reviewed is not None:
        if reviewed.package != package or reviewed.catalog != catalog:
            raise ReferenceMismatch("review_scope_mismatch")
        if len(reviewed.turn_order) != len(turns) or set(reviewed.turn_order) != turns.keys():
            raise ReferenceMismatch("invalid_review_order")
        if reviewed.transcript_complete is not True:
            issues.append("transcript_not_complete")
        if reviewed.semantic_json != report.model_dump_json():
            issues.append("review_snapshot_differs")
            reviewed = None
    if reviewed is None and not independent:
        issues.append("semantics_unverified")
    order = {t.turn_index: i for i, t in enumerate(package.e1.turns)} if independent else (
        {t: i for i, t in enumerate(reviewed.turn_order)} if reviewed else {})

    def check_span(span):
        turn = turns.get(span.turn_index)
        if turn is None:
            raise ReferenceMismatch("unknown_turn")
        if span.end > len(getattr(turn, span.field)):
            raise ReferenceMismatch("span_out_of_bounds")
        if independent and not getattr(turn, span.field)[span.start:span.end].strip():
            raise ReferenceMismatch("empty_span")
        if span.references_e4 and segment(span) not in declared_segments:
            raise ReferenceMismatch("unknown_e4_span")

    def check_ai(spans, answer):
        for span in spans or ():
            check_span(span)
            if not actions.get(span.turn_index):
                raise ReferenceMismatch("missing_ai_action")
            if order and order[span.turn_index] > order[answer.turn_index]:
                issues.append("ai_after_answer")
            if independent and span.field != "question":
                raise ReferenceMismatch("invalid_ai_span")
        if spans and not independent and (not reviewed or segment(answer) not in reviewed.verified_ai_segments):
            issues.append("ai_link_unverified")

    declared_segments = {segment(n.segment) for n in report.annotations or ()}
    notes = {}
    for note in report.annotations or ():
        check_span(note.segment)
        key = segment(note.segment)
        if key in notes:
            issues.append("annotation_conflict" if note != notes[key] else "duplicate_annotation")
        notes[key] = note
        for original in package.e4 or ():
            if original.turn_index == key[0] and original.start < key[2] and key[1] < original.end:
                if original.label != note.label:
                    issues.append("existing_annotation_conflict")
        if note.label is None:
            issues.append("unresolved_annotation")
        if independent and note.label == "N1" and note.ai_spans:
            issues.append("independent_annotation_conflict")
        if independent and not actions.get(note.segment.turn_index):
            issues.append("annotation_action_unverified")
        if note.label in ("N2", "N3", "N4", "N5") and not note.ai_spans:
            issues.append("ai_link_unverified")
        check_ai(note.ai_spans, note.segment)
        if independent and note.label in ("N3", "N4", "N5") and note.ai_spans and not any(
                "Cung cấp hoặc gợi ý nội dung" in actions.get(s.turn_index, ())
                for s in note.ai_spans):
            issues.append("missing_specific_ai_action")
        if note.new_part:
            check_span(note.new_part)
            if independent and note.label == "N5":
                part = note.new_part
                answer = turns[part.turn_index].answer
                new_text = _comparison_text(answer[part.start:part.end])
                ai_texts = _cited_questions(turns, note.ai_spans or ())
                if (segment(part) == segment(note.segment) or not new_text
                        or any(new_text in text for text in ai_texts)):
                    issues.append("new_part_unverified")
            elif not independent and (not reviewed or segment(note.new_part) not in reviewed.verified_new_parts):
                issues.append("new_part_unverified")
    ends = {}
    for turn, start, end in sorted(notes):
        if start < ends.get(turn, 0):
            issues.append("annotation_overlap")
        ends[turn] = max(ends.get(turn, 0), end)

    def check_e4(span, indicator=None):
        note = notes.get(segment(span))
        if note is None or (indicator and indicator not in note.indicators):
            raise ReferenceMismatch("annotation_mismatch")
        return note

    instances = {}
    expected_reviews = set()
    for obs in report.observations or ():
        key = obs.indicator, obs.instance_key
        instances[key] = obs
        if not set(obs.turn_indices) <= turns.keys():
            raise ReferenceMismatch("unknown_turn")
        if any(not actions.get(i) for i in obs.action_turns or ()):
            raise ReferenceMismatch("unknown_action")
        if not set(obs.chunk_ids or ()) <= chunks:
            raise ReferenceMismatch("unknown_chunk")
        if independent:
            for source in package.e3 or ():
                if (source.chunk_id in (obs.chunk_ids or ()) and source.turn_indices
                        and set(source.turn_indices).isdisjoint(obs.turn_indices)):
                    raise ReferenceMismatch("citation_turn_mismatch")
        if obs.status is None:
            issues.append("opportunity_conflict" if obs.opportunity == "conflict" else "unknown_status")
        for span in obs.spans:
            check_span(span)
            if span.references_e4:
                check_e4(span, obs.indicator)
                if obs.status in ("E5.3", "E5.4"):
                    expected_reviews.add((key, segment(span)))
    present = {code for code, _ in instances}
    issues.extend(f"{code}:missing_inventory" for code in INDICATORS if code not in present)
    seen = set()
    for f in report.findings or ():
        if any((f.indicator, k) not in instances for k in f.instance_keys):
            raise ReferenceMismatch("unknown_finding_instance")
        if (f.indicator, f.condition) in seen:
            issues.append("duplicate_finding")
        seen.add((f.indicator, f.condition))
        if f.judgment in ("unknown", "conflict"):
            issues.append("finding_" + f.judgment)
        if any(instances[f.indicator, k].status not in ("E5.3", "E5.4") for k in f.instance_keys):
            issues.append("finding_not_evaluable")
    links = set()
    for row in report.reviews or ():
        check_span(row.segment)
        key = row.indicator, row.instance_key
        link = key, segment(row.segment)
        if key not in instances or link not in expected_reviews or link in links:
            raise ReferenceMismatch("invalid_review_instance_or_span")
        links.add(link)
        note = check_e4(row.segment, row.indicator)
        check_ai(row.ai_spans, row.segment)
        if (row.ai_spans or []) != (note.ai_spans or []):
            issues.append("conflicting_ai_citations")
        if row.student_addition:
            check_span(row.student_addition)
            if row.student_addition.turn_index not in instances[key].turn_indices:
                raise ReferenceMismatch("addition_outside_instance")
            if note.label == "N4":
                issues.append("repetition_addition_conflict")
        if note.label == "N5" and (not row.student_addition or
                                   segment(row.student_addition) != segment(note.new_part)):
            issues.append("new_part_mismatch")
    if expected_reviews != links:
        issues.append("missing_reviews")
    for candidate in report.verification_candidates or ():
        check_span(candidate.statement)
        if candidate.statement.references_e4:
            check_e4(candidate.statement)
        if not set(candidate.chunk_ids or ()) <= chunks:
            raise ReferenceMismatch("unknown_candidate_chunk")
        issues.append("thesis_verification_required")
    return tuple(dict.fromkeys(issues))
