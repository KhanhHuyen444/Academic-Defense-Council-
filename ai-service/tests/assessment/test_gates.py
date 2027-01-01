import unittest
from dataclasses import FrozenInstanceError, replace
from itertools import product
from uuid import UUID

from pydantic import ValidationError

from app.assessment.annotations import IndicatorEvidence
from app.assessment.evidence import EvidencePackage, TranscriptEvidence
from app.assessment.gates import (
    GATES, CatalogState, GateEvidence, TranscriptState, evaluate_gate,
)
from app.assessment.observations import IndicatorObservation, ObservationSet, TextSpan
from app.assessment.schemas import AssessmentRequest, AssessmentResponse


SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")
OTHER = UUID("30000000-0000-4000-8000-000000000003")
O, V, W, R = "E5.1", "E5.2", "E5.3", "E5.4"
LOCK = dict(catalog=CatalogState.LOCKED, catalog_version="test-v1")


class GateTests(unittest.TestCase):
    def setUp(self):
        self.request = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=i, agent_role="METHOD_AGENT", question="Vì sao?", answer=answer)
            for i, answer in [(7, "Nội dung"), (3, "")]
        ])
        self.e1 = TranscriptEvidence.from_request(self.request)
        self.package = EvidencePackage(**SCOPE, e1=self.e1)

    def entry(self, code, statuses, *, shared=False):
        if isinstance(statuses, str):
            statuses = (statuses,)
        spans = (TextSpan(turn_index=7, field="answer", start=0, end=2),) if shared else ()
        items = None if statuses is None else tuple(
            IndicatorObservation(**SCOPE, indicator=code, instance_key=str(i),
                                 turn_indices=(7,), status=status, spans=spans)
            for i, status in enumerate(statuses)
        )
        return GateEvidence.from_group(ObservationSet(package=self.package, indicator=code,
                                                      instances=items))

    def check(self, dimension, rows, **options):
        # Explicit calibration opt-in for these fixtures only.
        settings = dict(transcript=TranscriptState.COMPLETE, preview_v1=True)
        settings.update(options)
        evidence = tuple(self.entry(code, state) for code, state in rows.items())
        return evaluate_gate(self.package, dimension, evidence, **settings)

    def test_two_gate_incomplete_inputs(self):
        # Technical hold even when a pending group already derives E5.4.
        for dimension, left, right in (("D1", "D1.1", "D1.3"), ("D2", "D2.1", "D2.2")):
            for a, b in ((left, right), (right, left)):
                for state, incomplete in product((O, W, R), (None, (None,), (R, None))):
                    with self.subTest(a=a, state=state, incomplete=incomplete):
                        result = self.check(dimension, {a: state, b: incomplete},
                                            **(LOCK if dimension == "D1" else {}))
                        known_or = dimension == "D1" and state in (W, R) and incomplete is None
                        self.assertIs(result.evaluable, True if known_or else None)
                        self.assertIsNone(result.proposed_ne)
                        self.assertFalse(result.official_eligible)

    def test_gate_table(self):
        expected = {
            "D1": ("OR", ("D1.1", "D1.3"), 142),
            "D2": ("AND", ("D2.1", "D2.2"), 143),
            "D3": ("SINGLE", ("D3.1",), 143),
            "D4": ("SINGLE", ("D4.1",), 144),
            "D5": ("SINGLE", ("D5.1",), 145),
        }
        self.assertEqual({k: (v.operator, v.indicators, v.page) for k, v in GATES.items()}, expected)

    def test_unknown_dimension(self):
        with self.assertRaises(ValueError):
            evaluate_gate(self.package, "D6")

    def test_d1_full_matrix_locked_catalog(self):
        # Rows D1.1 = O,V,W,R. Columns D1.3 = O,W,R. V is invalid for D1.3.
        expected = ((False, True, True), (None, True, True),
                    (True, True, True), (True, True, True))
        for i, a in enumerate((O, V, W, R)):
            for j, b in enumerate((O, W, R)):
                with self.subTest(a=a, b=b):
                    result = self.check("D1", {"D1.1": a, "D1.3": b}, **LOCK)
                    self.assertIs(result.evaluable, expected[i][j])
                    self.assertEqual(result.proposed_ne, "NE-O" if a == b == O else None)

    def test_d1_disallows_e52_for_d13(self):
        for a in (O, V, W, R):
            with self.assertRaises(ValidationError):
                self.check("D1", {"D1.1": a, "D1.3": V}, **LOCK)

    def test_d1_either_branch_suffices(self):
        self.assertTrue(self.check("D1", {"D1.1": W}).evaluable)
        self.assertTrue(self.check("D1", {"D1.3": R}, **LOCK).evaluable)

    def test_d1_unconfirmed_catalog_is_not_inability(self):
        for catalog in (CatalogState.MISSING, CatalogState.UNLOCKED):
            for b in (O, W, R):
                result = self.check("D1", {"D1.1": V, "D1.3": b}, catalog=catalog)
                self.assertIsNone(result.proposed_ne)
                self.assertIsNone(result.evaluable)
                self.assertIn(f"catalog_{catalog.value}", result.issues)

    def test_lock_requires_version(self):
        with self.assertRaises(ValueError):
            self.check("D1", {}, catalog=CatalogState.LOCKED)

    def test_ne_v_requires_explicit_inability(self):
        for rows in ({"D1.1": V}, {"D1.1": V, "D1.3": O}):
            result = self.check("D1", rows, catalog=CatalogState.CANNOT_ESTABLISH)
            self.assertEqual(result.proposed_ne, "NE-V")
            self.assertFalse(result.official_eligible)
            self.assertIsNone(self.check("D1", rows).proposed_ne)

    def test_d1_catalog_conflict(self):
        result = self.check("D1", {"D1.1": V, "D1.3": R},
                            catalog=CatalogState.CANNOT_ESTABLISH)
        self.assertIn("D1.3:catalog_conflict", result.issues)
        self.assertIsNone(result.proposed_ne)

    def test_d1_original_d13_not_silently_ignored(self):
        original = IndicatorEvidence(**SCOPE, indicator="D1.3", status=W)
        self.package = EvidencePackage(**SCOPE, e1=self.e1, e5=(original,))
        result = self.check("D1", {"D1.1": V}, catalog=CatalogState.CANNOT_ESTABLISH)
        self.assertIsNone(result.proposed_ne)
        self.assertEqual(result.indicators[1].original, original)
        self.assertIn("D1.3:catalog_conflicts_with_original", result.issues)

    def test_d1_uncovered_rule(self):
        result = self.check("D1", {"D1.1": V, "D1.3": O}, **LOCK)
        self.assertIn("no_matching_v1_ne_rule", result.issues)
        self.assertIsNone(result.proposed_ne)

    def test_d2_full_matrix(self):
        for a, b in product((O, W, R), repeat=2):
            with self.subTest(a=a, b=b):
                result = self.check("D2", {"D2.1": a, "D2.2": b})
                self.assertIs(result.evaluable, O not in (a, b))
                self.assertEqual(result.proposed_ne, "NE-O" if O in (a, b) else None)

    def test_d2_invalid_e52(self):
        for a, b in product((O, V, W, R), repeat=2):
            if V in (a, b):
                with self.assertRaises(ValidationError):
                    self.check("D2", {"D2.1": a, "D2.2": b})

    def test_d2_missing_or_pending_partner(self):
        for state in (O, W, R):
            for first, second in (("D2.1", "D2.2"), ("D2.2", "D2.1")):
                for extra in ({}, {second: None}, {second: (None,)}):
                    result = self.check("D2", {first: state, **extra})
                    self.assertIsNone(result.evaluable)
                    self.assertIsNone(result.proposed_ne)

    def test_d3_no_ne_v_from_d34(self):
        result = self.check("D3", {"D3.1": W, "D3.4": V})
        self.assertTrue(result.evaluable)
        self.assertIsNone(result.proposed_ne)

    def test_example_page_149_ne_o(self):
        result = self.check("D3", {"D3.1": ()})
        self.assertEqual(result.proposed_ne, "NE-O")
        self.assertEqual(result.indicators[0].evidence.summary.counts.total, 0)

    def test_d4_missing_clarification_and_challenge(self):
        result = self.check("D4", {"D4.1": W, "D4.2": O, "D4.3": O})
        self.assertTrue(result.evaluable)
        self.assertIsNone(result.proposed_ne)

    def test_example_page_150_d4_without_challenge(self):
        self.assertTrue(self.check("D4", {"D4.1": R, "D4.2": R, "D4.3": O}).evaluable)

    def test_d5_non_gates(self):
        for status in (W, R):
            self.assertTrue(self.check("D5", {"D5.1": status, "D5.3": O, "D5.4": V}).evaluable)
        self.assertIsNone(self.check("D5", {"D5.3": R, "D5.4": R}).evaluable)

    def test_single_gate_matrix(self):
        for dim in ("D3", "D4", "D5"):
            for status in (O, W, R, None, (None,)):
                result = self.check(dim, {dim + ".1": status})
                expected = {O: False, W: True, R: True}.get(status)
                self.assertIs(result.evaluable, expected)
                self.assertEqual(result.proposed_ne, "NE-O" if status == O else None)

    def test_empty_answer_does_not_create_evidence(self):
        result = self.check("D3", {})
        self.assertIsNone(result.indicators[0].evidence)
        self.assertIn("D3.1:missing_summary", result.issues)
        self.assertIsNone(result.proposed_ne)

    def test_missing_inventory_distinct_from_pending(self):
        self.assertIn("D4.1:missing_inventory", self.check("D4", {"D4.1": None}).issues)
        self.assertIn("D4.1:pending", self.check("D4", {"D4.1": (None,)}).issues)

    def test_pending_responsive_stays_provisional(self):
        result = self.check("D3", {"D3.1": (R, None)})
        summary = result.indicators[0].evidence.summary
        self.assertEqual((summary.derived_status, summary.counts.pending), (R, 1))
        self.assertIsNone(result.evaluable)
        self.assertFalse(result.official_eligible)

    def test_mixed_opportunity_unresolved(self):
        result = self.check("D1", {"D1.1": (O, V), "D1.3": O})
        self.assertIn("D1.1:mixed_opportunity", result.issues)
        self.assertIsNone(result.proposed_ne)

    def test_conflict_retains_original_and_derived(self):
        original = IndicatorEvidence(**SCOPE, indicator="D3.1", status=O, turn_indices=(7,))
        self.package = EvidencePackage(**SCOPE, e1=self.e1, e5=(original,))
        result = self.check("D3", {"D3.1": W})
        summary = result.indicators[0].evidence.summary
        self.assertEqual((summary.supplied_status, summary.derived_status), (O, W))
        self.assertIn("D3.1:e5_conflict", result.issues)
        self.assertIsNone(result.evaluable)
        self.assertIsNone(result.proposed_ne)

    def test_shared_evidence_review(self):
        entry = self.entry("D4.1", (R, W), shared=True)
        result = evaluate_gate(self.package, "D4", (entry,), transcript=TranscriptState.COMPLETE)
        self.assertIn("Shared span", result.review_notes[0])
        self.assertEqual(result.indicators[0].evidence.summary.counts.total, 2)
        self.assertIsNone(result.evaluable)

    def test_incomplete_transcript(self):
        for state in (TranscriptState.UNKNOWN, TranscriptState.PARTIAL):
            for status in ((), R):
                result = self.check("D5", {"D5.1": status}, transcript=state)
                self.assertIsNone(result.evaluable)
                self.assertIsNone(result.proposed_ne)
                self.assertIn("transcript_" + state.value, result.issues)

    def test_default_no_completion_or_approval(self):
        result = evaluate_gate(self.package, "D3", (self.entry("D3.1", O),))
        self.assertEqual(result.transcript, TranscriptState.UNKNOWN)
        self.assertEqual(result.approval, "pending_gvhd")
        self.assertFalse(result.preview_enabled)
        self.assertFalse(result.official_eligible)
        self.assertIsNone(result.proposed_ne)

    def test_explicit_preview_only(self):
        for dim, rows, options in (("D5", {"D5.1": O}, {}),
                                   ("D1", {"D1.1": V}, dict(catalog=CatalogState.CANNOT_ESTABLISH))):
            result = self.check(dim, rows, preview_v1=False, **options)
            self.assertIsNone(result.proposed_ne)
            self.assertFalse(result.official_eligible)
        with self.assertRaises(ValueError):
            self.check("D5", {}, preview_v1="true")

    def test_no_score_or_official_result(self):
        result = self.check("D4", {"D4.1": O})
        self.assertEqual(result.proposed_ne, "NE-O")
        self.assertFalse(result.official_eligible)
        self.assertNotIn("score", vars(result))
        self.assertNotIn("official_ne", vars(result))
        self.assertIsNot(type(result.evaluable), int)

    def test_session_and_thesis_mismatch(self):
        entry = self.entry("D3.1", R)
        for field in ("session_id", "thesis_id"):
            bad = replace(entry, summary=replace(entry.summary, **{field: OTHER}))
            with self.assertRaisesRegex(ValueError, "mismatch"):
                evaluate_gate(self.package, "D3", (bad,))

    def test_other_dimension_rejected(self):
        with self.assertRaisesRegex(ValueError, "does not belong"):
            self.check("D2", {"D3.1": W})

    def test_duplicate_summary(self):
        entry = self.entry("D3.1", R)
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            evaluate_gate(self.package, "D3", (entry, entry))

    def test_mismatched_snapshot(self):
        entry = self.entry("D3.1", R)
        other = EvidencePackage(**SCOPE, e1=self.e1, e2=())
        with self.assertRaisesRegex(ValueError, "snapshot"):
            evaluate_gate(other, "D3", (entry,))

    def test_tampered_summary(self):
        entry = self.entry("D3.1", R)
        bad = replace(entry, summary=replace(entry.summary, derived_status=O))
        with self.assertRaisesRegex(ValueError, "source observations"):
            evaluate_gate(self.package, "D3", (bad,))

    def test_references_unchanged_and_public_json_isolated(self):
        entry = self.entry("D4.1", R)
        original = (self.package.model_dump_json(), repr(entry.summary), self.request.model_dump_json())
        result = evaluate_gate(self.package, "D4", (entry,), transcript=TranscriptState.COMPLETE)
        self.assertEqual(original, (self.package.model_dump_json(), repr(entry.summary),
                                    self.request.model_dump_json()))
        self.assertIs(result.indicators[0].evidence.summary, entry.summary)
        self.assertEqual(result.indicators[0].evidence.observations.instances[0].turn_indices, (7,))
        self.assertEqual(set(AssessmentResponse.model_fields),
                         {"session_id", "scorer_type", "dimensions", "overall_feedback"})
        with self.assertRaises(FrozenInstanceError):
            result.proposed_ne = "NE-O"
