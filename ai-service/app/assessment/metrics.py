"""Descriptive counts only. Rubric 3 pp. 93, 145, 147–148."""

from collections import Counter
from dataclasses import dataclass
from fractions import Fraction

from .aggregation import aggregate_e5
from .evidence import EvidencePackage
from .gates import GateEvidence
from .indicators import INDICATORS


@dataclass(frozen=True)
class Coverage:
    # Each code occurs once. Pending/conflict markers can coexist in issues.
    statuses: tuple[tuple[str, str | None], ...]
    issues: tuple[str, ...]

    def count(self, status):
        return sum(s == status for _, s in self.statuses)

    @property
    def complete(self):
        return not self.issues

    @property
    def covered(self):
        return self.count("E5.3") + self.count("E5.4")

    @property
    def ratio(self):
        return Fraction(self.covered, len(INDICATORS)) if self.complete else None


def indicator_coverage(package: EvidencePackage, evidence: tuple[GateEvidence, ...], *,
                       transcript_complete: bool = False) -> Coverage:
    by_code = {}
    for item in evidence:
        summary = item.summary
        if summary.indicator in by_code or item.observations.package != package:
            raise ValueError("Duplicate or foreign IndicatorSummary")
        if summary != aggregate_e5(item.observations):
            raise ValueError("Summary differs from its observations")
        by_code[summary.indicator] = summary
    issues = [] if transcript_complete is True else ["transcript_incomplete_or_unknown"]
    rows = []
    for code in INDICATORS:
        s = by_code.get(code)
        problems = []
        if s is None:
            problems.append("missing_summary")
        else:
            if s.unresolved:
                problems.append(s.unresolved)
            if s.counts and s.counts.pending and "pending" not in problems:
                problems.append("pending")
            if s.conflict:
                problems.append("e5_conflict")
            problems.extend(s.review_notes)
        issues.extend(f"{code}:{msg}" for msg in problems)
        rows.append((code, None if problems else s.derived_status))
    return Coverage(tuple(rows), tuple(issues))


@dataclass(frozen=True)
class SegmentCounts:
    # Raw E4 inventory, not a claim about the unspecified core-indicator denominator.
    counts: tuple[tuple[str, int], ...] | None
    issues: tuple[str, ...]

    @property
    def support_ratio(self):
        return None  # p. 148 does not define a unique denominator or shared-span policy.


def segment_counts(package: EvidencePackage) -> SegmentCounts:
    issues = ["core_scope_and_denominator_unconfirmed"]
    if package.e4 is None:
        return SegmentCounts(None, (*issues, "missing_e4"))
    spans = {(a.turn_index, a.start, a.end): a.label for a in package.e4}
    last_end = {}
    for turn, start, end in sorted(spans):
        if start < last_end.get(turn, 0):
            issues.append(f"overlapping_e4:{turn}")
        last_end[turn] = max(last_end.get(turn, 0), end)
    if any(not a.indicators for a in package.e4):
        issues.append("unlinked_e4")
    counts = Counter(spans.values())
    return SegmentCounts(tuple((n, counts[n]) for n in ("N1", "N2", "N3", "N4", "N5")),
                         tuple(dict.fromkeys(issues)))
