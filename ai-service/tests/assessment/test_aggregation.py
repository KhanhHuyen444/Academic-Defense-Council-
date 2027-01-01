import unittest
from dataclasses import FrozenInstanceError
from fractions import Fraction

from app.assessment.aggregation import aggregate_e5, count_instances
from app.assessment.annotations import IndicatorEvidence
from app.assessment.evidence import EvidencePackage, TranscriptEvidence
from app.assessment.observations import IndicatorObservation, ObservationSet
from app.assessment.schemas import AssessmentRequest


SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")


class AggregationTests(unittest.TestCase):
    def group(self, statuses, supplied=None, indicator="D1.1"):
        request = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=i, agent_role="RESEARCH_AGENT", question="Giải thích?", answer="Nội dung")
            for i in range(1, 9)
        ])
        e5 = None if supplied is None else (
            IndicatorEvidence(**SCOPE, indicator=indicator, status=supplied),
        )
        package = EvidencePackage(**SCOPE, e1=TranscriptEvidence.from_request(request), e5=e5)
        rows = None if statuses is None else tuple(
            IndicatorObservation(**SCOPE, indicator=indicator, instance_key=str(i),
                                 turn_indices=(i,), status=state)
            for i, state in enumerate(statuses, 1)
        )
        return ObservationSet(package=package, indicator=indicator, instances=rows)

    def test_missing_inventory(self):
        result = aggregate_e5(self.group(None))
        self.assertIsNone(result.counts)
        self.assertIsNone(result.derived_status)
        self.assertEqual(result.unresolved, "missing_inventory")

    def test_confirmed_no_instance_in_session(self):
        result = aggregate_e5(self.group(()))
        self.assertEqual(result.counts.total, 0)
        self.assertEqual(result.derived_status, "E5.1")
        self.assertIsNone(result.counts.response_ratio)

    def test_pending_is_not_no_opportunity(self):
        for states in ((None,), ("E5.3", None), ("E5.2", None), ("E5.1", None)):
            result = aggregate_e5(self.group(states))
            self.assertEqual(result.unresolved, "pending")
            self.assertIsNone(result.derived_status)
            self.assertEqual(result.counts.pending, 1)

    def test_all_counts_and_pending_subset(self):
        group = self.group(("E5.1", "E5.2", "E5.3", "E5.4", "E5.3", None))
        counts = count_instances(group)
        self.assertEqual((counts.total, counts.pending, counts.e51, counts.e52,
                          counts.e53, counts.e54), (6, 1, 1, 1, 2, 1))
        self.assertEqual(counts.response_ratio, Fraction(1, 3))
        self.assertEqual(aggregate_e5(group).derived_status, "E5.4")

    def test_all_no_opportunity(self):
        self.assertEqual(aggregate_e5(self.group(("E5.1",) * 2)).derived_status, "E5.1")

    def test_all_unverified(self):
        self.assertEqual(aggregate_e5(self.group(("E5.2",) * 2)).derived_status, "E5.2")

    def test_all_evaluable_weak(self):
        result = aggregate_e5(self.group(("E5.1", "E5.2", "E5.3")))
        self.assertEqual(result.derived_status, "E5.3")
        self.assertEqual(result.counts.response_ratio, Fraction(0, 1))

    def test_all_responsive(self):
        result = aggregate_e5(self.group(("E5.4",) * 2))
        self.assertEqual(result.derived_status, "E5.4")
        self.assertEqual(result.counts.response_ratio, Fraction(1, 1))

    def test_published_example_page_149(self):
        result = aggregate_e5(self.group(("E5.4", "E5.3"), indicator="D3.1"))
        self.assertEqual(result.derived_status, "E5.4")
        self.assertEqual(result.counts.response_ratio, Fraction(1, 2))

    def test_mixed_non_evaluable_is_unresolved(self):
        result = aggregate_e5(self.group(("E5.1", "E5.2")))
        self.assertIsNone(result.derived_status)
        self.assertEqual(result.unresolved, "mixed_opportunity")

    def test_no_denominator(self):
        for states in ((None,), ("E5.1",), ("E5.2",), ("E5.1", "E5.2")):
            self.assertIsNone(count_instances(self.group(states)).response_ratio)

    def test_no_majority_or_two_thirds_decision(self):
        for n in (1, 2, 3):
            states = ("E5.4",) * n + ("E5.3",) * (3 - n)
            result = aggregate_e5(self.group(states))
            self.assertEqual(result.counts.response_ratio, Fraction(n, 3))
            self.assertEqual(result.derived_status, "E5.4")
            self.assertNotIn("score", vars(result))
            self.assertNotIn("NE-", repr(result))

    def test_conflict_preserves_package_and_both_statuses(self):
        group = self.group(("E5.3", "E5.4"), supplied="E5.3")
        original = group.package.model_dump_json()
        result = aggregate_e5(group)
        self.assertTrue(result.conflict)
        self.assertEqual((result.derived_status, result.supplied_status), ("E5.4", "E5.3"))
        self.assertEqual(group.package.model_dump_json(), original)
        with self.assertRaises(FrozenInstanceError):
            result.derived_status = "E5.3"

    def test_matching_and_noncomparable_statuses(self):
        self.assertIs(aggregate_e5(self.group(("E5.3",), "E5.3")).conflict, False)
        self.assertIsNone(aggregate_e5(self.group(("E5.4",))).conflict)
        result = aggregate_e5(self.group(None, "E5.4"))
        self.assertIsNone(result.conflict)
        self.assertIsNone(result.derived_status)
        self.assertEqual(result.supplied_status, "E5.4")
