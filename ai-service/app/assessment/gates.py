"""Rubric 3 v1, pp. 141–147, 152. Internal gate checks, never assessment scores."""

from dataclasses import dataclass
from enum import Enum
from types import MappingProxyType
from typing import Literal
from uuid import UUID

from .aggregation import IndicatorSummary, aggregate_e5
from .annotations import IndicatorEvidence
from .evidence import EvidencePackage
from .indicators import INDICATORS
from .observations import ObservationSet


@dataclass(frozen=True)
class GateRule:
    operator: Literal["OR", "AND", "SINGLE"]
    indicators: tuple[str, ...]
    page: int


GATES = MappingProxyType({
    "D1": GateRule("OR", ("D1.1", "D1.3"), 142),
    "D2": GateRule("AND", ("D2.1", "D2.2"), 143),
    "D3": GateRule("SINGLE", ("D3.1",), 143),
    "D4": GateRule("SINGLE", ("D4.1",), 144),
    "D5": GateRule("SINGLE", ("D5.1",), 145),
})


class TranscriptState(Enum):
    UNKNOWN = "unknown"
    PARTIAL = "partial"
    COMPLETE = "complete"


class CatalogState(Enum):
    MISSING = "missing"
    UNLOCKED = "unlocked"
    LOCKED = "locked"
    # Requires explicit research confirmation, never inferred from a RAG failure.
    CANNOT_ESTABLISH = "cannot_establish"


@dataclass(frozen=True)
class GateEvidence:
    """Keep the original validated references alongside the summary (which has no IDs of turns)."""

    observations: ObservationSet
    summary: IndicatorSummary

    @classmethod
    def from_group(cls, group: ObservationSet) -> "GateEvidence":
        return cls(group, aggregate_e5(group))


@dataclass(frozen=True)
class GateIndicator:
    code: str
    evidence: GateEvidence | None
    original: IndicatorEvidence | None
    evaluable: bool | None
    issues: tuple[str, ...]


@dataclass(frozen=True)
class DimensionGateResult:
    session_id: UUID
    thesis_id: UUID
    dimension: str
    rule: GateRule
    indicators: tuple[GateIndicator, ...]
    transcript: TranscriptState
    catalog: CatalogState | None
    catalog_version: str | None
    # True is evidence sufficiency only. None means no reliable decision yet.
    evaluable: bool | None
    issues: tuple[str, ...]
    review_notes: tuple[str, ...]
    preview_enabled: bool
    proposed_ne: Literal["NE-O", "NE-V"] | None

    @property
    def approval(self) -> Literal["pending_gvhd"]:
        return "pending_gvhd"

    @property
    def official_eligible(self) -> bool:
        # Phase 2.3B has no approval workflow or official publication path.
        return False


def _inspect(code: str, entry: GateEvidence | None, catalog: CatalogState,
             original: IndicatorEvidence | None) -> GateIndicator:
    if entry is None:
        return GateIndicator(code, None, original, None, ("missing_summary",))

    summary = entry.summary
    issues = []
    if summary.conflict:
        issues.append("e5_conflict")
    if summary.review_notes:
        issues.append("review_required")
    if summary.unresolved:
        issues.append(summary.unresolved)
    if summary.counts and summary.counts.pending and "pending" not in issues:
        issues.append("pending")
    status = summary.derived_status
    if code == "D1.3" and status in ("E5.3", "E5.4") and catalog != CatalogState.LOCKED:
        issues.append("catalog_conflict" if catalog == CatalogState.CANNOT_ESTABLISH
                      else "catalog_not_locked")
    value = None if issues or status is None else status in ("E5.3", "E5.4")
    return GateIndicator(code, entry, original, value, tuple(issues))


def evaluate_gate(
    package: EvidencePackage,
    dimension: str,
    evidence: tuple[GateEvidence, ...] = (),
    *,
    transcript: TranscriptState = TranscriptState.UNKNOWN,
    catalog: CatalogState = CatalogState.MISSING,
    catalog_version: str | None = None,
    preview_v1: bool = False,
) -> DimensionGateResult:
    """Validate one dimension's inputs. Only an explicit opt-in previews v1 NE.

    Evidence may include other indicators of the same dimension. They are
    checked for provenance but cannot replace a gate or veto its condition.
    """
    if dimension not in GATES:
        raise ValueError("Unknown dimension")
    if not isinstance(transcript, TranscriptState) or not isinstance(catalog, CatalogState):
        raise ValueError("Invalid transcript or catalog state")
    if type(preview_v1) is not bool:
        raise ValueError("preview_v1 must be a boolean")
    if catalog == CatalogState.LOCKED:
        if not isinstance(catalog_version, str) or not catalog_version.strip():
            raise ValueError("Locked D1.3 catalog requires a version")
    elif catalog_version is not None:
        raise ValueError("Only a locked catalog can supply a locked version")

    by_code = {}
    for entry in evidence:
        summary = entry.summary
        code = summary.indicator
        if code not in INDICATORS or INDICATORS[code].dimension != dimension:
            raise ValueError(f"Indicator {code} does not belong to {dimension}")
        if code in by_code:
            raise ValueError(f"Duplicate IndicatorSummary: {code}")
        if summary.session_id != package.session_id or summary.thesis_id != package.thesis_id:
            raise ValueError("Summary session_id or thesis_id mismatch")
        if entry.observations.package != package:
            raise ValueError("ObservationSet belongs to a different evidence snapshot")
        if summary != aggregate_e5(entry.observations):
            raise ValueError(f"Summary does not match source observations: {code}")
        by_code[code] = entry

    rule = GATES[dimension]
    originals = {row.indicator: row for row in package.e5 or ()}
    gates = tuple(_inspect(code, by_code.get(code), catalog, originals.get(code))
                  for code in rule.indicators)
    issues = [f"{gate.code}:{issue}" for gate in gates for issue in gate.issues]
    notes = tuple(dict.fromkeys(note for entry in evidence for note in entry.summary.review_notes))
    if transcript != TranscriptState.COMPLETE:
        issues.append(f"transcript_{transcript.value}")
    if dimension == "D1" and catalog in (CatalogState.MISSING, CatalogState.UNLOCKED):
        issues.append(f"catalog_{catalog.value}")

    # Unresolved evidence is retained, never replaced by either side of a conflict.
    blocked = any(issue in ("e5_conflict", "catalog_conflict", "review_required", "pending")
                  for gate in gates for issue in gate.issues)
    if (dimension == "D1" and catalog == CatalogState.CANNOT_ESTABLISH
            and gates[1].original and gates[1].original.status in ("E5.3", "E5.4")):
        issues.append("D1.3:catalog_conflicts_with_original")
        blocked = True
    values = tuple(gate.evaluable for gate in gates)
    result = None
    proposed = None
    if transcript == TranscriptState.COMPLETE and not blocked:
        if rule.operator == "OR":
            left, right = gates
            if True in values:
                result = True
            elif left.evaluable is False:
                first = left.evidence.summary.derived_status
                if first == "E5.1" and right.evaluable is False:
                    result = False
                    if preview_v1:
                        proposed = "NE-O"
                elif first == "E5.2":
                    # p. 142: inability to establish the catalog is a separate fact.
                    if catalog == CatalogState.CANNOT_ESTABLISH and (
                        right.evaluable is False or right.issues in (
                            ("missing_summary",), ("missing_inventory",)
                        )
                    ):
                        result = False
                        if preview_v1:
                            proposed = "NE-V"
                    elif right.evaluable is False:
                        issues.append("no_matching_v1_ne_rule")
        elif None not in values:
            # D2 requires both indicators. D3–D5 have one gate each.
            result = all(values)
            if result is False and preview_v1:
                proposed = "NE-O"

    return DimensionGateResult(
        session_id=package.session_id, thesis_id=package.thesis_id, dimension=dimension,
        rule=rule, indicators=gates, transcript=transcript,
        catalog=catalog if dimension == "D1" else None,
        catalog_version=catalog_version if dimension == "D1" else None,
        evaluable=result, issues=tuple(issues), review_notes=notes,
        preview_enabled=preview_v1, proposed_ne=proposed,
    )
