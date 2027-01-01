"""Fail closed: only an independently reviewed, complete snapshot can enter scoring."""
from dataclasses import dataclass

from .anchors import Finding
from .annotations import ContributionAnnotation
from .assistance_caps import ContributionReview
from .evidence import EvidencePackage
from .flags import ThesisCheck, review_flags
from .gates import CatalogState, GATES, GateEvidence, TranscriptState, evaluate_gate
from .indicators import INDICATORS
from .llm_schemas import SemanticAnalysis
from .llm_validation import ReviewedSnapshot, segment, validate_references
from .observations import IndicatorObservation, ObservationSet, TextSpan
from .prompts import LockedCatalog, RUBRIC_VERSION
from .scoring import score_dimension
from .session_aggregation import SessionAssessmentResult, VersionedDimension, aggregate_session


@dataclass(frozen=True)
class MappingResult:
    # Retain exact original proposals, including conflicts, offsets and candidates.
    proposal_json: str
    blockers: tuple[str, ...]
    preview: SessionAssessmentResult | None = None
    mode: str = "calibration"

    @property
    def candidates(self):
        return SemanticAnalysis.model_validate_json(self.proposal_json).verification_candidates


def map_analysis(package: EvidencePackage, report: SemanticAnalysis, *,
                 catalog: LockedCatalog | None = None, reviewed: ReviewedSnapshot | None = None,
                 preview_v1: bool = False, independent: bool = False,
                 thesis_checks: tuple[ThesisCheck, ...] | None = None) -> MappingResult:
    if type(independent) is not bool or type(preview_v1) is not bool:
        raise ValueError("Explicit assessment mode required")
    mode = "independent" if independent else "calibration"
    # Revalidate a detached copy: Pydantic lists can have changed after parsing.
    report = SemanticAnalysis.model_validate(report.model_dump())
    raw = report.model_dump_json()
    issues = validate_references(package, report, catalog=catalog, reviewed=reviewed,
                                 independent=independent)
    if independent and thesis_checks is not None:
        # Only source-supplied checks can resolve a proposed thesis verification.
        review_flags(package, thesis_checks, preview_v1=preview_v1)
        resolved = {segment(c.statement) for c in thesis_checks if c.claimed_in_thesis is True
                    and c.scope_verified is True and (c.scope or "").strip()
                    and c.checked_chunks and c.outcome in ("found", "contradiction", "not_found")}
        if all(segment(c.statement) in resolved for c in report.verification_candidates or ()):
            issues = tuple(i for i in issues if i != "thesis_verification_required")
    if preview_v1 is not True:
        issues += ("preview_disabled",)
    if issues:
        return MappingResult(raw, issues, mode=mode)

    scope = dict(session_id=package.session_id, thesis_id=package.thesis_id)
    annotations = {}
    for note in report.annotations:
        # Only the independently confirmed new portion is creditable for N5.
        part = note.new_part if note.label == "N5" else note.segment
        annotations[segment(note.segment)] = ContributionAnnotation(
            **scope, turn_index=part.turn_index, start=part.start, end=part.end,
            label=note.label, indicators=tuple(note.indicators),
            ai_turn_indices=tuple(dict.fromkeys(s.turn_index for s in note.ai_spans or ())))
    e4 = tuple(annotations.values())
    if package.e4 is not None and set(package.e4) != set(e4):
        return MappingResult(raw, ("existing_e4_differs",), mode=mode)
    snapshot = package if package.e4 is not None else EvidencePackage(
        **scope, e1=package.e1, e2=package.e2, e3=package.e3, e4=e4, e5=package.e5)

    groups = {code: [] for code in INDICATORS}
    for obs in report.observations:
        spans = []
        for span in obs.spans:
            if span.references_e4:
                a = annotations[segment(span)]
                span = TextSpan(turn_index=a.turn_index, field="answer", start=a.start,
                                end=a.end, references_e4=True)
            spans.append(span)
        groups[obs.indicator].append(IndicatorObservation(
            **scope, indicator=obs.indicator, instance_key=obs.instance_key,
            turn_indices=tuple(obs.turn_indices), spans=tuple(spans),
            action_turns=tuple(obs.action_turns or ()), chunk_ids=tuple(obs.chunk_ids or ()),
            status=obs.status, rationale=obs.rationale))
    entries = tuple(GateEvidence.from_group(ObservationSet(
        package=snapshot, indicator=code, instances=tuple(items))) for code, items in groups.items())
    findings = tuple(Finding(**scope, indicator=f.indicator, condition=f.condition,
                             met={"met": True, "not_met": False}[f.judgment],
                             instance_keys=tuple(f.instance_keys), reason=f.reason)
                     for f in report.findings)
    reviews = []
    for row in report.reviews:
        note = annotations[segment(row.segment)]
        reviews.append(ContributionReview(
            **scope, indicator=row.indicator, instance_key=row.instance_key, annotation=note,
            focal=row.focal, ai_named_focus=row.ai_named_focus,
            # In independent mode this verifies the reference and chronology only.
            # The semantic attribution remains the model's judgment.
            ai_link_verified=(bool(row.ai_spans) if independent else
                              segment(row.segment) in reviewed.verified_ai_segments),
            new_part_only=note.label == "N5" and
            (independent or (note.turn_index, note.start, note.end) in reviewed.verified_new_parts)))

    results = []
    for d in GATES:
        evidence = tuple(e for e in entries if INDICATORS[e.summary.indicator].dimension == d)
        options = dict(catalog=CatalogState.LOCKED, catalog_version=catalog.version) if d == "D1" else {}
        gate = evaluate_gate(snapshot, d, evidence, transcript=TranscriptState.COMPLETE,
                             preview_v1=True, **options)
        result = score_dimension(snapshot, gate, evidence,
                                 tuple(f for f in findings if INDICATORS[f.indicator].dimension == d),
                                 tuple(r for r in reviews if INDICATORS[r.indicator].dimension == d),
                                 preview_v1=True, hold_pending_rules=independent)
        results.append(VersionedDimension(result, RUBRIC_VERSION))
    preview = aggregate_session(snapshot, tuple(results), preview_v1=True,
                                thesis_checks=thesis_checks if independent else None,
                                hold_flagged_d3=independent)
    blockers = tuple(f"{d}:{state}" for d, state in preview.states if d in preview.unresolved)
    if not preview.coverage.complete:
        blockers += preview.coverage.issues
    # The optional session mean may be absent despite a complete dimension profile.
    return MappingResult(raw, tuple(dict.fromkeys(blockers)), preview, mode)
