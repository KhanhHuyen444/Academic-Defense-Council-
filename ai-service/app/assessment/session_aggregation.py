"""Rubric 3 v1 §3.7–3.9 (pp. 147–148, 152). Immutable calibration snapshot."""

from dataclasses import dataclass
from fractions import Fraction
from uuid import UUID

from .evidence import EvidencePackage
from .flags import FlagReview, ThesisCheck, review_flags
from .gates import GATES, TranscriptState
from .metrics import Coverage, SegmentCounts, indicator_coverage, segment_counts
from .scoring import DimensionScoringResult, score_dimension


@dataclass(frozen=True)
class VersionedDimension:
    result: DimensionScoringResult
    rubric_version: str | None


@dataclass(frozen=True)
class SessionAssessmentResult:
    package: EvidencePackage
    dimensions: tuple[VersionedDimension, ...]
    states: tuple[tuple[str, str], ...]
    flags: tuple[FlagReview, ...] | None
    coverage: Coverage
    segments: SegmentCounts
    blockers: tuple[str, ...]
    warnings: tuple[str, ...]
    preview_enabled: bool
    preview_mean: Fraction | None

    @property
    def session_id(self) -> UUID:
        return self.package.session_id

    @property
    def thesis_id(self) -> UUID:
        return self.package.thesis_id

    @property
    def rubric_version(self):
        if self.dimensions and all(row.rubric_version == "v1" for row in self.dimensions):
            return "v1"
        return None

    @property
    def scored(self):
        return tuple(code for code, state in self.states if state == "scored")

    @property
    def ne(self):
        return tuple((code, state) for code, state in self.states if state in ("NE-O", "NE-V"))

    @property
    def unresolved(self):
        return tuple(code for code, state in self.states if state not in ("NE-O", "NE-V", "scored"))

    @property
    def counts(self):
        return len(self.scored), len(self.ne), len(self.unresolved)

    @property
    def formula(self):
        return "sum(preview_score) / count(scored)" if self.preview_mean is not None else None

    @property
    def official_eligible(self):
        return False

    @property
    def approval(self):
        return "pending_gvhd"


def _validate(package, row):
    r = row.result
    if row.rubric_version not in ("v1", None):
        raise ValueError("Unsupported Rubric 3 version")
    if r.gate.dimension not in GATES or (r.gate.session_id, r.gate.thesis_id) != (
            package.session_id, package.thesis_id):
        raise ValueError("Invalid dimension or session scope")
    if r.official_eligible or r.gate.official_eligible or r.approval != "pending_gvhd":
        raise ValueError("Only pending calibration results are accepted")
    for value in (r.anchor_score, r.preview_score):
        if value is not None and (type(value) is not int or not 1 <= value <= 4):
            raise ValueError("Invalid ordinal score")
    if r.proposed_ne is not None and (r.anchor_score is not None or r.preview_score is not None):
        raise ValueError("NE and numeric score cannot coexist")
    if r.preview_score is not None and (r.anchor_score is None or r.preview_score > r.anchor_score):
        raise ValueError("Invalid post-cap score")
    # score_dimension short-circuits on NE or disabled preview. Validate retained
    # input references even on those paths.
    instances = {(entry.summary.indicator, obs.instance_key): obs
                 for entry in r.evidence for obs in entry.observations.instances or ()}
    for item in (*r.findings, *r.reviews):
        if (item.session_id, item.thesis_id) != (package.session_id, package.thesis_id):
            raise ValueError("Foreign finding or contribution review")
    for finding in r.findings:
        if any((finding.indicator, k) not in instances for k in finding.instance_keys):
            raise ValueError("Unknown finding instance")
    for review in r.reviews:
        obs = instances.get((review.indicator, review.instance_key))
        note = review.annotation
        if obs is None or note not in (package.e4 or ()) or not any(
                span.references_e4 and (span.turn_index, span.start, span.end) ==
                (note.turn_index, note.start, note.end) for span in obs.spans):
            raise ValueError("Unlinked contribution review")
    rebuilt = score_dimension(package, r.gate, r.evidence, r.findings, r.reviews,
                              preview_v1=r.preview_enabled, hold_pending_rules=r.hold_pending_rules)
    if r != rebuilt:
        raise ValueError("Dimension result differs from replay")


def _state(r):
    if not r.preview_enabled:
        return "preview_disabled"
    if r.proposed_ne:
        return r.proposed_ne
    if r.preview_score is not None:
        return "scored"
    reasons = " ".join(r.issues)
    if "D5:opportunity_review_required" in r.issues:
        return "rule_unresolved"
    if any(key in reasons for key in ("conflict", "contradict", "inconsistent", "ambiguous",
                                      "review_required", "Shared span", "Overlapping")):
        return "conflict"
    if any(key in reasons for key in ("calibration_required", "no_matching_v1_ne_rule",
                                      "gate_not_met", "no_match")):
        return "rule_unresolved"
    return "incomplete"


def _possibly_used_in_d3(flag, result):
    """Hold for review if D3 could still rely on the flagged statement."""
    span = flag.check.statement
    for entry in result.evidence:
        for item in entry.observations.instances or ():
            if span.turn_index not in item.turn_indices:
                continue
            answers = [s for s in item.spans if s.turn_index == span.turn_index and s.field == "answer"]
            if not answers or any(s.start < span.end and span.start < s.end for s in answers):
                return True
    return False


def aggregate_session(package: EvidencePackage, dimensions: tuple[VersionedDimension, ...], *,
                      thesis_checks: tuple[ThesisCheck, ...] | None = None,
                      preview_v1: bool = False, hold_flagged_d3: bool = False) -> SessionAssessmentResult:
    if type(preview_v1) is not bool or type(hold_flagged_d3) is not bool:
        raise ValueError("Explicit boolean preview required")
    by_code = {}
    warnings = []
    blockers = [] if preview_v1 else ["preview_disabled"]
    for row in dimensions:
        _validate(package, row)
        r = row.result
        code = r.gate.dimension
        if code in by_code:
            raise ValueError("Duplicate dimension")
        by_code[code] = row
        if row.rubric_version is None:
            blockers.append(f"{code}:missing_rubric_version")
        warnings.extend(f"{code}:{issue}" for issue in r.issues)

    ordered = tuple(by_code[d] for d in GATES if d in by_code)
    states = tuple((d, _state(by_code[d].result) if d in by_code else "not_processed")
                   for d in GATES)
    blockers.extend(f"{d}:{state}" for d, state in states if state not in ("scored", "NE-O", "NE-V"))
    complete = bool(ordered) and all(row.result.gate.transcript == TranscriptState.COMPLETE
                                     for row in ordered)
    coverage = indicator_coverage(package, tuple(e for row in ordered for e in row.result.evidence),
                                  transcript_complete=complete)
    segments = segment_counts(package)
    warnings.extend(coverage.issues)
    warnings.extend(segments.issues)
    # A gate NE can bypass checks on non-gate indicators. Keep the NE, but
    # suspend the optional mean while an explicit conflict or pending item remains.
    for row in ordered:
        for entry in row.result.evidence:
            s = entry.summary
            if s.conflict or s.review_notes or (s.counts and s.counts.pending):
                blockers.append(f"{s.indicator}:evidence_review")
    flags = None if thesis_checks is None else review_flags(package, thesis_checks, preview_v1=preview_v1)
    if flags is None:
        warnings.append("thesis_checks_not_supplied")
    for flag in flags or ():
        warnings.append(f"D3.4:{flag.check.statement.turn_index}:{flag.disposition}")
        if flag.proposed_flag and "D3" in by_code and _possibly_used_in_d3(flag, by_code["D3"].result):
            blockers.append("D3:review_remaining_evidence")
            if hold_flagged_d3:
                # Retain the original scoring trace, but withhold the D3 result
                # until affected evidence can be separated and reviewed.
                states = tuple((d, "evidence_review" if d == "D3" else state) for d, state in states)
    scored_codes = {d for d, state in states if state == "scored"}
    scores = [row.result.preview_score for row in ordered
              if row.result.gate.dimension in scored_codes and row.result.preview_score is not None]
    if len(scores) < 3:
        blockers.append("fewer_than_three_scores")
    mean = None if blockers else Fraction(sum(scores), len(scores))
    return SessionAssessmentResult(package, ordered, states, flags, coverage, segments,
                                   tuple(blockers), tuple(dict.fromkeys(warnings)), preview_v1, mean)
