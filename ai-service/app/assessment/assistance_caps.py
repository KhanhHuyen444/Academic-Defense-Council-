"""Segment-level contribution review. Rubric 3 pp. 93, 146, 150, 152."""

from dataclasses import dataclass

from .annotations import ContributionAnnotation, ScopedEvidence
from .indicators import IndicatorCode


class ContributionReview(ScopedEvidence):
    """External attribution of a specific segment. No inferred chronology."""

    indicator: IndicatorCode
    instance_key: str
    annotation: ContributionAnnotation
    focal: bool | None
    ai_named_focus: bool | None = None
    ai_link_verified: bool | None = None
    new_part_only: bool | None = None


@dataclass(frozen=True)
class Assistance:
    independent: bool | None
    ceiling: int | None
    reason: str
    issues: tuple[str, ...] = ()

    def limit(self, level):
        if level is None or self.issues:
            return None
        return min(level, self.ceiling) if self.ceiling is not None else level


FOCUS = {"D1": ("D1.3",), "D2": ("D2.1", "D2.2"), "D3": ("D3.1",),
         "D4": (), "D5": ("D5.1",)}


def inspect_assistance(package, dimension, instances, reviews, *, preview_v1=False):
    """Check exact E4 links and attribution before considering the v1 ceiling."""
    actions = {a.turn_index: a.actions for a in package.e2 or ()}
    required = {}
    issues = []
    for key, item in instances.items():
        if item.status not in ("E5.3", "E5.4"):
            continue
        spans = [s for s in item.spans if s.references_e4]
        if not spans and any(package.e1.get_turn(i).answer.strip() for i in item.turn_indices):
            issues.append(f"{key}:missing_annotation")
        for s in spans:
            required[key, s.turn_index, s.start, s.end] = item
    seen = set()
    credited = set()
    focal = set()
    assisted = False
    independent = True
    for row in reviews:
        a = row.annotation
        key = row.indicator, row.instance_key
        link = key, a.turn_index, a.start, a.end
        if (link not in required or link in seen or a not in (package.e4 or ())
                or row.session_id != package.session_id or row.thesis_id != package.thesis_id
                or (a.indicators and row.indicator not in a.indicators)):
            raise ValueError("Invalid or duplicate E4 review link")
        seen.add(link)
        if a.ai_turn_indices or a.label != "N1":
            if (not row.ai_link_verified or not a.ai_turn_indices
                    or any(not actions.get(i) for i in a.ai_turn_indices)):
                issues.append(f"{key}:unverified_ai_reference")
        if a.label == "N4":
            continue
        if a.label == "N5" and row.new_part_only is not True:
            issues.append(f"{key}:unisolated_new_part")
        credited.add(key)
        if row.indicator not in FOCUS[dimension]:
            continue
        if row.focal is None:
            issues.append(f"{key}:unknown_focus")
        if not row.focal:
            continue
        focal.add(row.indicator)
        if a.label in ("N1", "N2"):
            if row.ai_named_focus:
                issues.append(f"{key}:conflicting_attribution")
        else:
            independent = False
            if row.ai_named_focus is None:
                issues.append(f"{key}:unknown_origin")
            elif row.ai_named_focus:
                if not any("Cung cấp hoặc gợi ý nội dung" in actions.get(i, ())
                           for i in a.ai_turn_indices):
                    issues.append(f"{key}:missing_specific_ai_action")
                assisted = True

    if seen != required.keys():
        issues.append("missing_segment_review")
    for key, item in instances.items():
        if item.status == "E5.4" and key not in credited:
            issues.append(f"{key}:no_creditable_segment")
    for code in FOCUS[dimension]:
        if code not in focal and any(k[0] == code and i.status == "E5.4"
                                     for k, i in instances.items()):
            issues.append(f"{code}:missing_focus_review")
    if issues:
        return Assistance(None, None, "incomplete_attribution", tuple(issues))
    if dimension == "D4":
        return Assistance(None, None, "D4_exempt")
    if assisted:
        if preview_v1 is not True:
            return Assistance(False, None, "preview_disabled", ("preview_disabled",))
        return Assistance(False, 3, "AI_named_focal_content")
    return Assistance(independent and focal == set(FOCUS[dimension]), None, "no_named_focus_cap")
