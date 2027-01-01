"""Rubric 3 pp. 142–147. Alternatives are OR, terms within a clause are AND."""

from dataclasses import dataclass
from types import MappingProxyType

from pydantic import Field, field_validator

from .annotations import ScopedEvidence
from .indicators import IndicatorCode


class Finding(ScopedEvidence):
    """Supplied semantic judgement, not an independently verified fact or a score."""

    indicator: IndicatorCode
    condition: str
    met: bool | None
    instance_keys: tuple[str, ...] = Field(min_length=1)
    reason: str

    @field_validator("reason")
    @classmethod
    def require_reason(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Cite the basis of the finding")
        return value


@dataclass(frozen=True)
class Anchor:
    level: int
    alternatives: tuple[tuple[str, ...], ...]


def _matrix(*rows: str) -> tuple[Anchor, ...]:
    return tuple(Anchor(level, tuple(tuple(branch.split()) for branch in row.split("|")))
                 for level, row in enumerate(rows, 1))


# The first digit identifies the indicator within the dimension.
# 'most' and 'partial' terms remain subject to calibration p. 152.
ANCHORS = MappingProxyType({
    "D1": _matrix(
        "3.none_correct_independent | 1.main_mismatch | 2.central_conflict | 3.repeat_or_evade",
        "1.partial_match 3.many_missing | 1.partial_match 3.mainly_prompted | 2.minor_conflict",
        "1.most_match 3.most_independent 2.consistent | 1.most_match 3.some_prompted 2.consistent | "
        "1.all_minor_drift 3.most_independent 2.consistent | 1.all_minor_drift 3.some_prompted 2.consistent",
        "1.all_match 3.all_core 2.consistent independent",
    ),
    "D2": _matrix(
        "1.no_claim | 2.no_link | 3.central_conflict | 2.only_repetition",
        "1.claim 2.partial_links_rest_assertions | 3.minor_reversal_or_conflict | 2.mainly_prompted",
        "1.most_clear 2.most_linked_minor_gaps 3.no_central_conflict | "
        "1.all_clear 2.all_linked 2.link_after_prompt 3.no_central_conflict",
        "1.all_clear 2.all_linked 3.logical_consistent independent",
    ),
    "D3": _matrix(
        "1.no_concrete_basis | 2.irrelevant | 4.main_contradiction_defeats_claim | 1.only_repetition",
        "1.partial_specific | 2.indirect | 3.clear_overreach | 4.correctable_still_supports",
        "1.most_specific 2.relevant 4.no_contradiction | "
        "1.all_specific 2.relevant 3.slight_overreach 4.no_contradiction | "
        "1.all_specific 2.relevant 1.some_prompted 4.no_contradiction",
        "1.all_specific 2.direct 3.proportionate 4.all_checkable_match independent",
    ),
    "D4": _matrix(
        "1.most_off_topic | 2.always_verbatim | 1.off_topic 3.always_unreasoned",
        "1.partial_focus | 1.ordinary_focused 3.concedes_or_reasserts_without_answer",
        "1.most_focused_minor_omissions 2.on_point_brief 3.on_point_brief 1.no_evasion_or_repetition 3.no_unreasoned_concession",
        "1.all_parts 2.clarifies_or_admits_unknown 3.direct_reasoned_response",
    ),
    "D5": _matrix(
        "1.denial_evasion_or_incorrect | 1.only_repetition",
        "1.generic 2.no_impact_explanation | 1.prompted_little_added | 1.imperfect_but_right_direction",
        "1.specific 2.explains_impact missed_extension | 1.specific 2.explains_impact 1.new_specific_after_ai",
        "1.specific_matches_thesis 2.reasoned_impact extension_if_applicable independent",
    ),
})


@dataclass(frozen=True)
class AnchorCheck:
    anchor: Anchor
    met: bool | None
    conditions: tuple[tuple[str, bool | None], ...]


def compare(dimension, values):
    checks = []
    for anchor in ANCHORS[dimension]:
        clauses = []
        terms = {}
        for branch in anchor.alternatives:
            parts = [values.get(key) for key in branch]
            terms.update(zip(branch, parts))
            clauses.append(False if False in parts else None if None in parts else True)
        met = True if True in clauses else None if None in clauses else False
        checks.append(AnchorCheck(anchor, met, tuple(terms.items())))
    return tuple(checks)


def select(checks):
    matches = [item.anchor.level for item in checks if item.met is True]
    if len(matches) > 1:
        return None, "ambiguous_anchors"
    if not matches:
        return None, "incomplete_anchors" if any(c.met is None for c in checks) else "no_match"
    level = matches[0]
    # p. 146: a lower anchor requires failure of the higher conditions,
    # not simply missing evidence about them.
    if any(c.met is None and c.anchor.level > level for c in checks):
        return None, "higher_anchor_unknown"
    return level, None
