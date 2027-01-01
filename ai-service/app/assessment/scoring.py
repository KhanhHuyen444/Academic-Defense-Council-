"""Internal calibration only. No public response, official decision or session score."""

from dataclasses import dataclass
from fractions import Fraction

from .anchors import AnchorCheck, Finding, compare, select
from .assistance_caps import Assistance, ContributionReview, inspect_assistance
from .evidence import EvidencePackage
from .gates import CatalogState, DimensionGateResult, GateEvidence, evaluate_gate
from .indicators import INDICATORS


@dataclass(frozen=True)
class DimensionScoringResult:
    gate: DimensionGateResult
    evidence: tuple[GateEvidence, ...]
    findings: tuple[Finding, ...]
    reviews: tuple[ContributionReview, ...]
    checks: tuple[AnchorCheck, ...]
    ratios: tuple[tuple[str, Fraction | None], ...]
    assistance: Assistance | None
    anchor_score: int | None
    preview_score: int | None
    preview_enabled: bool
    issues: tuple[str, ...]
    hold_pending_rules: bool = False

    @property
    def official_eligible(self):
        return False

    @property
    def approval(self):
        return self.gate.approval

    @property
    def proposed_ne(self):
        return self.gate.proposed_ne

    @property
    def matched_branches(self):
        """Only fully satisfied alternatives, including their derived conditions."""
        return tuple((check.anchor.level, branch) for check in self.checks
                     for branch in check.anchor.alternatives
                     if all(dict(check.conditions)[key] is True for key in branch))

    @property
    def citations(self):
        """Resolve supplied reasons to existing E1 turns, without inventing excerpts."""
        turns = {(group.summary.indicator, item.instance_key): item.turn_indices
                 for group in self.evidence for item in group.observations.instances or ()}
        return tuple((f.condition, f.reason, tuple(dict.fromkeys(
            index for k in f.instance_keys for index in turns[f.indicator, k])))
            for f in self.findings if self.checks)


# If there was no opportunity (or verification was impossible), these
# conditional obligations are waived, never counted as positive evidence.
WAIVED = {
    "D1": {"2.consistent"},
    "D3": {"4.all_checkable_match", "4.no_contradiction"},
    "D4": {"2.clarifies_or_admits_unknown", "3.direct_reasoned_response",
           "2.on_point_brief", "3.on_point_brief", "3.no_unreasoned_concession"},
}
ALL = {"1.all_match", "2.consistent", "3.all_core", "1.all_clear", "2.all_linked", "3.logical_consistent",
       "1.all_specific", "2.direct", "3.proportionate", "4.all_checkable_match",
       "1.all_parts", "2.clarifies_or_admits_unknown", "3.direct_reasoned_response",
       "1.specific_matches_thesis", "2.reasoned_impact"}


def _conditions(package, dimension, groups, items, findings, assistance, reviews):
    terms = {key for check in compare(dimension, {}) for key, _ in check.conditions}
    if dimension == "D5":
        terms.update(("3.proposes_alternative", "4.positions_work"))
    values = {}
    issues = []
    pending_rules = []
    for key in terms:
        if not key[0].isdigit():
            continue
        code = dimension + "." + key[0]
        group = groups.get(code)
        if group and group.summary.derived_status in ("E5.1", "E5.2"):
            if key in WAIVED.get(dimension, ()):
                values[key] = True
            elif dimension == "D4" or (dimension, code) in (("D1", "D1.2"), ("D3", "D3.4")):
                # No event to support a negative finding, e.g. an unreasoned concession.
                values[key] = False
    supplied = set()
    for f in findings:
        key = f.condition
        if (key not in terms or not key[0].isdigit() or f.indicator != dimension + "." + key[0]
                or key in supplied or f.session_id != package.session_id or f.thesis_id != package.thesis_id):
            raise ValueError("Invalid condition, scope or duplicate finding")
        supplied.add(key)
        refs = set(f.instance_keys)
        if len(refs) != len(f.instance_keys) or any((f.indicator, k) not in items for k in refs):
            raise ValueError("Unknown or duplicate instance citation")
        cited = [items[f.indicator, k] for k in refs]
        if any(i.status not in ("E5.3", "E5.4") for i in cited):
            raise ValueError("Cannot judge semantic content on non-evaluable instances")
        group = groups[f.indicator]
        ratio = group.summary.counts.response_ratio
        if f.met and key in ALL:
            if ratio != 1 or len(refs) != group.summary.counts.e53 + group.summary.counts.e54:
                issues.append(f"{key}:inconsistent_all_instances")
                continue
        if f.met is not None and ("most_" in key or "partial_" in key):
            # No 2/3 or serious-error decision. The two-instance case p. 142/149
            # has an explicit partial outcome; the semantic finding is still needed.
            counts = group.summary.counts
            if counts.e53 + counts.e54 > 2 or (
                    f.met and not ("partial_" in key and counts.e53 == counts.e54 == 1)):
                values[key] = None
                pending_rules.append(f"{key}:calibration_required")
                continue
        rows = [r for r in reviews if r.indicator == f.indicator and r.instance_key in refs]
        if f.met and key in ("1.no_claim", "2.no_link", "1.no_concrete_basis",
                             "2.always_verbatim", "1.only_repetition",
                             "2.only_repetition") and group.summary.counts.e54:
            issues.append(f"{key}:contradicts_responsive_instance")
        if f.met and key in ("3.proposes_alternative", "4.positions_work") and not any(
                item.status == "E5.4" for item in cited):
            issues.append(f"{key}:missing_responsive_instance")
        if f.met and key in ("1.specific", "2.explains_impact", "1.claim", "2.relevant",
                             "1.ordinary_focused", "1.all_minor_drift") and not any(
                r.annotation.label != "N4" for r in rows):
            issues.append(f"{key}:no_creditable_contribution")
        if f.met and ("prompt" in key or key == "1.new_specific_after_ai"):
            label = "N5" if key == "1.new_specific_after_ai" else "N3"
            if not any(r.annotation.label == label and r.focal and r.ai_named_focus for r in rows):
                issues.append(f"{key}:unsupported_prompt_attribution")
        if f.met and key.endswith("only_repetition") and {r.annotation.label for r in rows} != {"N4"}:
            issues.append(f"{key}:not_only_repetition")
        values[key] = f.met
    values["independent"] = assistance.independent
    if dimension == "D5":
        # No inference of opportunities for D5.3/4 (pp. 147, 152).
        extensions = [values.get(term) for code, term in (
            ("D5.3", "3.proposes_alternative"), ("D5.4", "4.positions_work"))
            if groups[code].summary.derived_status in ("E5.3", "E5.4")]
        if not extensions or True in extensions:
            values.update(extension_if_applicable=True, missed_extension=False)
        elif None not in extensions:
            # Do not lower a score using the unapproved opportunity refinement.
            pending_rules.append("D5:opportunity_review_required")
    return compare(dimension, values), issues, pending_rules


def score_dimension(package: EvidencePackage, gate: DimensionGateResult,
                    evidence: tuple[GateEvidence, ...], findings: tuple[Finding, ...] = (),
                    reviews: tuple[ContributionReview, ...] = (), *,
                    preview_v1: bool = False, hold_pending_rules: bool = False) -> DimensionScoringResult:
    if type(preview_v1) is not bool or type(hold_pending_rules) is not bool:
        raise ValueError("Explicit boolean preview required")
    evidence, findings, reviews = tuple(evidence), tuple(findings), tuple(reviews)
    dimension = gate.dimension
    options = {} if gate.catalog is None else dict(catalog=gate.catalog, catalog_version=gate.catalog_version)
    rebuilt = evaluate_gate(package, dimension, evidence, transcript=gate.transcript,
                            preview_v1=gate.preview_enabled, **options)
    if gate != rebuilt:
        raise ValueError("Gate does not match the evidence snapshot")
    groups = {e.summary.indicator: e for e in evidence}
    items = {(code, item.instance_key): item for code, e in groups.items()
             for item in e.observations.instances or ()}
    ratios = tuple((code, e.summary.counts.response_ratio if e.summary.counts else None)
                   for code, e in groups.items())
    issues = list(gate.issues) + list(gate.review_notes)
    checks = ()
    assistance = None
    level = after = None
    if not preview_v1:
        issues.append("preview_disabled")
    elif gate.evaluable is not True:
        issues.append("gate_unknown" if gate.evaluable is None else "gate_not_met")
    else:
        if dimension == "D1" and gate.catalog != CatalogState.LOCKED:
            issues.append("D1.3:catalog_not_locked")
        for code, indicator in INDICATORS.items():
            if indicator.dimension != dimension:
                continue
            if code not in groups:
                issues.append(f"{code}:missing_summary")
                continue
            summary = groups[code].summary
            if summary.unresolved:
                issues.append(f"{code}:{summary.unresolved}")
            if summary.counts and summary.counts.pending:
                issues.append(f"{code}:pending")
            if summary.conflict:
                issues.append(f"{code}:e5_conflict")
            issues.extend(summary.review_notes)
        for (code, key), item in items.items():
            if item.status not in ("E5.3", "E5.4"):
                continue
            if code in ("D1.1", "D1.3", "D3.3", "D3.4", "D5.1", "D5.4") and not item.chunk_ids:
                issues.append(f"{code}:{key}:missing_E3")
            if code == "D1.2" and len(set(item.turn_indices)) < 2:
                issues.append(f"{code}:{key}:need_two_turns")
            if dimension == "D4":
                actions = {a for row in package.e2 or () if row.turn_index in item.action_turns
                           for a in row.actions}
                needed = {"D4.2": "Làm rõ", "D4.3": "Chất vấn"}.get(code)
                if not actions or (needed and needed not in actions):
                    issues.append(f"{code}:{key}:missing_E2")
        assistance = inspect_assistance(package, dimension, items, reviews, preview_v1=preview_v1)
        issues.extend(assistance.issues)
        if not issues:
            checks, problems, pending_rules = _conditions(
                package, dimension, groups, items, findings, assistance, reviews)
            issues.extend(problems)
            if not issues:
                level, reason = select(checks)
                if reason:
                    issues.append(reason)
                after = assistance.limit(level)
            if pending_rules and hold_pending_rules:
                # Keep the anchor trace, but do not count an unapproved rule
                # as a resolved score in session aggregation.
                after = None
            issues.extend(pending_rules)
    return DimensionScoringResult(gate, evidence, findings, reviews, checks, ratios, assistance,
                                  level, after, preview_v1, tuple(dict.fromkeys(issues)), hold_pending_rules)
