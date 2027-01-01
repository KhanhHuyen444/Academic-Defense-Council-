"""Derived E5 statistics for a single indicator (Rubric 3, p. 147)."""

from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
from typing import Literal
from uuid import UUID

from .annotations import EvidenceStatus
from .observations import ObservationSet


@dataclass(frozen=True)
class InstanceCounts:
    total: int
    pending: int
    e51: int
    e52: int
    e53: int
    e54: int

    @property
    def response_ratio(self) -> Fraction | None:
        """Descriptive only. When pending > 0 this describes the assessed subset."""
        denominator = self.e53 + self.e54
        return Fraction(self.e54, denominator) if denominator else None


@dataclass(frozen=True)
class IndicatorSummary:
    session_id: UUID
    thesis_id: UUID
    indicator: str
    counts: InstanceCounts | None
    derived_status: EvidenceStatus | None
    supplied_status: EvidenceStatus | None
    unresolved: Literal["missing_inventory", "pending", "mixed_opportunity"] | None
    review_notes: tuple[str, ...]

    @property
    def conflict(self) -> bool | None:
        """None means the two statuses cannot yet be compared."""
        if self.derived_status is None or self.supplied_status is None:
            return None
        return self.derived_status != self.supplied_status


def count_instances(group: ObservationSet) -> InstanceCounts | None:
    if group.instances is None:
        return None
    counts = Counter(item.status for item in group.instances)
    return InstanceCounts(len(group.instances), counts[None], counts["E5.1"],
                          counts["E5.2"], counts["E5.3"], counts["E5.4"])


def aggregate_e5(group: ObservationSet) -> IndicatorSummary:
    """Apply the existence/all rules, without mutating or filling in package.e5."""
    package = group.package
    supplied = next((row.status for row in package.e5 or ()
                     if row.indicator == group.indicator), None)
    counts = count_instances(group)
    status = None
    reason = None
    if counts is None:
        reason = "missing_inventory"
    elif counts.e54:
        # One responsive instance suffices even if other instances are pending.
        status = "E5.4"
    elif counts.pending:
        reason = "pending"
    elif counts.e53:
        # All evaluable instances are weak. E5.1 and E5.2 are not evaluable.
        status = "E5.3"
    elif counts.e51 == counts.total:
        # Includes an explicitly confirmed empty inventory.
        status = "E5.1"
    elif counts.e52 == counts.total:
        status = "E5.2"
    else:
        # p. 147 says *all* instances outside E3, not a mix of E5.1/E5.2.
        reason = "mixed_opportunity"

    return IndicatorSummary(package.session_id, package.thesis_id, group.indicator,
                            counts, status, supplied, reason, group.review_notes())
