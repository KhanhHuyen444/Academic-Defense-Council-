"""Check references to E1–E3. No semantic judgement is inferred from valid offsets."""
from dataclasses import dataclass

from .evidence import EvidencePackage
from .indicators import INDICATORS
from .llm_schemas import SemanticAnalysis
from .prompts import LockedCatalog

Segment = tuple[int, int, int]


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
                        reviewed: ReviewedSnapshot | None = None) -> tuple[str, ...]:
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
    if reviewed is None:
        issues.append("semantics_unverified")
    order = {t: i for i, t in enumerate(reviewed.turn_order)} if reviewed else {}

    def check_span(span):
        turn = turns.get(span.turn_index)
        if turn is None:
            raise ReferenceMismatch("unknown_turn")
        if span.end > len(getattr(turn, span.field)):
            raise ReferenceMismatch("span_out_of_bounds")
        if span.references_e4 and segment(span) not in declared_segments:
            raise ReferenceMismatch("unknown_e4_span")

    def check_ai(spans, answer):
        for span in spans or ():
            check_span(span)
            if not actions.get(span.turn_index):
                raise ReferenceMismatch("missing_ai_action")
            if order and order[span.turn_index] > order[answer.turn_index]:
                issues.append("ai_after_answer")
        if spans and (not reviewed or segment(answer) not in reviewed.verified_ai_segments):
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
        if note.label in ("N2", "N3", "N4", "N5") and not note.ai_spans:
            issues.append("ai_link_unverified")
        check_ai(note.ai_spans, note.segment)
        if note.new_part:
            check_span(note.new_part)
            if not reviewed or segment(note.new_part) not in reviewed.verified_new_parts:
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
