import unittest
from dataclasses import FrozenInstanceError, replace
from fractions import Fraction
from itertools import combinations
from uuid import UUID

from app.assessment.anchors import Finding
from app.assessment.annotations import ContributionAnnotation, IndicatorEvidence
from app.assessment.assistance_caps import ContributionReview
from app.assessment.evidence import AIActionEvidence, EvidencePackage, ThesisEvidence, TranscriptEvidence
from app.assessment.flags import ThesisCheck
from app.assessment.gates import CatalogState, GateEvidence, TranscriptState, evaluate_gate
from app.assessment.observations import IndicatorObservation, ObservationSet, TextSpan
from app.assessment.schemas import AssessmentRequest, AssessmentResponse
from app.assessment.scoring import score_dimension
from app.assessment.session_aggregation import VersionedDimension, aggregate_session

SCOPE = dict(session_id=UUID(int=1), thesis_id=UUID(int=2))
CHUNK = UUID(int=3)
O, V, W, R = "E5.1", "E5.2", "E5.3", "E5.4"
# Synthetic, deliberately unequal scores (4, 4, 2, 4, 4).
CASES = {
    "D1": ((R, O, R), ("1.all_match", "3.all_core")),
    "D2": ((R, R, R), ("1.all_clear", "2.all_linked", "3.logical_consistent")),
    "D3": ((R, R, R, W), ("4.correctable_still_supports", "!4.all_checkable_match",
                            "!4.no_contradiction")),
    "D4": ((R, O, O), ("1.all_parts",)),
    "D5": ((R, R, O, O), ("1.specific_matches_thesis", "2.reasoned_impact")),
}


class SessionTests(unittest.TestCase):
    def setUp(self):
        request = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=i, agent_role="METHOD_AGENT", question="?", answer="example")
            for i in (7, 8)])
        self.note = ContributionAnnotation(**SCOPE, turn_index=7, start=0, end=4, label="N1")
        self.pkg = EvidencePackage(**SCOPE, e1=TranscriptEvidence.from_request(request),
            e2=(AIActionEvidence(**SCOPE, turn_index=7, actions=("Câu hỏi mở",)),),
            e3=(ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="fixture"),), e4=(self.note,))
        self.rows = tuple(self.make(d) for d in CASES)

    def make(self, d, mode="score"):
        statuses, terms = CASES[d]
        if mode == "pending_ne":
            statuses, terms = (O, O, None), ()
        if mode in ("NE-O", "NE-V"):
            statuses = (V if mode == "NE-V" else O,) + (O,) * (len(statuses)-1)
            terms = ()
        if mode == "unknown":
            terms = ()
        if mode == "ambiguous":
            terms = (*terms, "3.minor_reversal_or_conflict")
        if mode == "threshold":
            terms = ("1.most_focused_minor_omissions", "!1.all_parts", "1.no_evasion_or_repetition")
        entries, reviews = [], []
        for i, status in enumerate(statuses, 1):
            code = f"{d}.{i}"
            span = TextSpan(turn_index=7, field="answer", start=0, end=4, references_e4=True)
            item = IndicatorObservation(**SCOPE, instance_key="a", indicator=code,
                turn_indices=(7,), spans=(span,), status=status, action_turns=(7,), chunk_ids=(CHUNK,))
            entries.append(GateEvidence.from_group(ObservationSet(package=self.pkg, indicator=code,
                                                                    instances=(item,))))
            if status in (R, W):
                reviews.append(ContributionReview(**SCOPE, indicator=code, instance_key="a",
                                                   annotation=self.note, focal=True))
        options = {}
        if d == "D1":
            options = (dict(catalog=CatalogState.CANNOT_ESTABLISH) if mode == "NE-V" else
                       dict(catalog=CatalogState.LOCKED, catalog_version="fixture"))
        gate = evaluate_gate(self.pkg, d, entries, transcript=TranscriptState.COMPLETE,
                             preview_v1=True, **options)
        facts = tuple(Finding(**SCOPE, indicator=d+"."+term.lstrip("!")[0], condition=term.lstrip("!"),
                              met=not term.startswith("!"), instance_keys=("a",), reason="test finding")
                      for term in terms)
        result = score_dimension(self.pkg, gate, entries, facts, reviews, preview_v1=mode != "off")
        return VersionedDimension(result, "v1")

    def preview(self, rows, **opts):
        return aggregate_session(self.pkg, rows, preview_v1=True, **opts)

    def test_all_score_ne_subsets(self):
        for n in range(6):
            for selected in combinations(CASES, n):
                with self.subTest(selected=selected):
                    rows = tuple(r if r.result.gate.dimension in selected else
                                 self.make(r.result.gate.dimension, "NE-O") for r in self.rows)
                    result = self.preview(rows)
                    self.assertEqual(result.scored, selected)
                    self.assertEqual(len(result.ne), 5-n)
                    self.assertEqual(result.counts, (n, 5-n, 0))
                    self.assertEqual(result.rubric_version, "v1")
                    self.assertEqual(result.unresolved, ())
                    expected = Fraction(4*n - (2 if "D3" in selected else 0), n) if n >= 3 else None
                    self.assertEqual(result.preview_mean, expected)

    def test_mixed_ne_and_exact_mean(self):
        result = self.preview((self.make("D1", "NE-V"), *self.rows[1:4], self.make("D5", "NE-O")))
        self.assertEqual(result.ne, (("D1", "NE-V"), ("D5", "NE-O")))
        self.assertEqual(result.preview_mean, Fraction(10, 3))

    def test_missing_not_imputed(self):
        result = self.preview(self.rows[1:])
        self.assertEqual(result.unresolved, ("D1",))
        self.assertEqual(len(result.dimensions), 4)
        self.assertIn("D1:not_processed", result.blockers)
        self.assertIsNone(result.preview_mean)

    def test_unresolved_with_four_scores(self):
        for i, mode, state in ((1, "unknown", "incomplete"), (1, "ambiguous", "conflict"),
                               (3, "threshold", "rule_unresolved"), (0, "off", "preview_disabled")):
            with self.subTest(mode=mode):
                rows = list(self.rows)
                rows[i] = self.make(rows[i].result.gate.dimension, mode)
                result = self.preview(rows)
                self.assertEqual(result.states[i][1], state)
                self.assertIsNone(result.preview_mean)
                self.assertEqual(len(result.scored), 4)

    def test_disabled_dimension_ne(self):
        row = self.make("D1", "NE-O").result
        off = score_dimension(self.pkg, row.gate, row.evidence)
        result = self.preview((VersionedDimension(off, "v1"), *self.rows[1:]))
        self.assertEqual(off.proposed_ne, "NE-O")
        self.assertIsNone(result.preview_mean)

    def test_pending_behind_ne(self):
        result = self.preview((self.rows[0], self.make("D2", "pending_ne"), *self.rows[2:]))
        self.assertEqual(result.ne, (("D2", "NE-O"),))
        self.assertIn("D2.3:pending", result.warnings)
        self.assertIn("D2.3:evidence_review", result.blockers)
        self.assertIsNone(result.preview_mean)

    def test_conflict_behind_ne(self):
        self.pkg = self.pkg.model_copy(update={"e5": (
            IndicatorEvidence(**SCOPE, indicator="D2.3", status=R),)})
        rows = tuple(self.make(d, "NE-O" if d == "D2" else "score") for d in CASES)
        result = self.preview(rows)
        self.assertEqual(result.ne, (("D2", "NE-O"),))
        self.assertIn("D2.3:e5_conflict", result.warnings)
        self.assertIn("D2.3:evidence_review", result.blockers)
        self.assertIsNone(result.preview_mean)

    def test_dangling_finding_even_on_ne(self):
        r = self.make("D1", "NE-O").result
        bad = self.rows[0].result.findings[0].model_copy(update={"instance_keys": ("missing",)})
        with self.assertRaises(ValueError):
            self.preview((VersionedDimension(replace(r, findings=(bad,)), "v1"),))

    def test_duplicate(self):
        with self.assertRaises(ValueError):
            self.preview((*self.rows, self.rows[0]))

    def test_scope_and_unknown_dimension(self):
        r = self.rows[0].result
        for change in (dict(session_id=UUID(int=99)), dict(thesis_id=UUID(int=99)), dict(dimension="D6")):
            with self.assertRaises(ValueError):
                self.preview((VersionedDimension(replace(r, gate=replace(r.gate, **change)), "v1"),))

    def test_version(self):
        with self.assertRaises(ValueError):
            self.preview((replace(self.rows[0], rubric_version="v2"), *self.rows[1:]))
        self.assertIsNone(self.preview((replace(self.rows[0], rubric_version=None),
                                        *self.rows[1:])).preview_mean)

    def test_invalid_scores_and_changed_anchor(self):
        r = self.rows[0].result
        for value in (True, 0, 5, 4.0, "4", 2):
            with self.assertRaises(ValueError):
                self.preview((VersionedDimension(replace(r, anchor_score=value, preview_score=value), "v1"),))

    def test_score_and_ne(self):
        r = self.make("D1", "NE-O").result
        with self.assertRaises(ValueError):
            self.preview((VersionedDimension(replace(r, preview_score=2, anchor_score=2), "v1"),))

    def test_inconsistent_limit(self):
        for index, score in ((2, 3), (1, 2)):
            with self.assertRaises(ValueError):
                self.preview((VersionedDimension(replace(self.rows[index].result, preview_score=score), "v1"),))

    def test_changed_derived_result(self):
        r = self.rows[0].result
        for change in (dict(checks=()), dict(issues=("tampered",)), dict(gate=replace(r.gate, evaluable=False))):
            with self.assertRaises(ValueError):
                self.preview((VersionedDimension(replace(r, **change), "v1"),))

    def test_flag_review_preserves_points(self):
        for i in (7, 8):
            check = ThesisCheck(**SCOPE, statement=TextSpan(turn_index=i, field="answer", start=0, end=4),
                                outcome="not_found", claimed_in_thesis=True, checked_chunks=(CHUNK,),
                                scope="fixture", scope_verified=True, reason="fixture")
            result = self.preview(self.rows, thesis_checks=(check,))
            self.assertEqual(result.flags[0].proposed_flag, "F-NF")
            self.assertEqual(result.dimensions[2].result.preview_score, 2)
            self.assertEqual(result.preview_mean, None if i == 7 else Fraction(18, 5))

    def test_preview_and_approval(self):
        result = aggregate_session(self.pkg, self.rows)
        self.assertIsNone(result.preview_mean)
        self.assertFalse(result.preview_enabled)
        self.assertIsNone(result.flags)
        self.assertEqual(self.preview(self.rows, thesis_checks=()).flags, ())
        self.assertFalse(self.preview(self.rows).official_eligible)
        self.assertEqual(result.approval, "pending_gvhd")
        self.assertFalse(hasattr(result, "lecturer_score"))
        with self.assertRaises(ValueError):
            aggregate_session(self.pkg, self.rows, preview_v1=1)

    def test_snapshot_and_public_json(self):
        before = self.pkg.model_dump_json(), repr(self.rows)
        result = self.preview(tuple(reversed(self.rows)))
        self.assertEqual(result.dimensions, self.rows)
        self.assertIs(result.dimensions[0].result, self.rows[0].result)
        self.assertEqual((self.pkg.model_dump_json(), repr(self.rows)), before)
        self.assertIn("thesis_checks_not_supplied", result.warnings)
        with self.assertRaises(FrozenInstanceError):
            result.preview_mean = 0
        self.assertEqual(set(AssessmentResponse.model_fields),
                         {"session_id", "scorer_type", "dimensions", "overall_feedback"})
