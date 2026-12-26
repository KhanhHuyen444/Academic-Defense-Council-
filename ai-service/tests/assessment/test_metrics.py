import unittest
from fractions import Fraction
from uuid import UUID

from app.assessment.annotations import ContributionAnnotation, IndicatorEvidence
from app.assessment.evidence import EvidencePackage, TranscriptEvidence
from app.assessment.gates import GateEvidence
from app.assessment.indicators import INDICATORS
from app.assessment.metrics import indicator_coverage, segment_counts
from app.assessment.observations import IndicatorObservation, ObservationSet
from app.assessment.schemas import AssessmentRequest

SCOPE = dict(session_id=UUID(int=1), thesis_id=UUID(int=2))


class MetricTests(unittest.TestCase):
    def setUp(self):
        req = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=7, agent_role="METHOD_AGENT", question="?", answer="abcdefghij")])
        self.e1 = TranscriptEvidence.from_request(req)
        self.pkg = EvidencePackage(**SCOPE, e1=self.e1)

    def entry(self, code, *states):
        items = tuple(IndicatorObservation(**SCOPE, instance_key=str(i), indicator=code,
                                           turn_indices=(7,), status=s) for i, s in enumerate(states))
        return GateEvidence.from_group(ObservationSet(package=self.pkg, indicator=code, instances=items))

    def test_complete_and_multiple_instances(self):
        rows = [self.entry("D1.1", "E5.2"), self.entry("D2.1", "E5.3"),
                self.entry("D3.1", "E5.4", "E5.4")]
        rows.extend(self.entry(c) for c in INDICATORS if c not in ("D1.1", "D2.1", "D3.1"))
        result = indicator_coverage(self.pkg, rows, transcript_complete=True)
        self.assertTrue(result.complete)
        self.assertEqual(result.count("E5.1"), 14)
        self.assertEqual(result.count("E5.2"), 1)
        self.assertEqual(result.ratio, Fraction(2, 17))
        self.assertIsNone(indicator_coverage(self.pkg, rows).ratio)

    def test_duplicate_rejected(self):
        entry = self.entry("D2.2", "E5.4")
        with self.assertRaises(ValueError):
            indicator_coverage(self.pkg, (entry, entry))

    def test_pending_does_not_complete(self):
        entry = self.entry("D2.2", "E5.4", None)
        result = indicator_coverage(self.pkg, (entry,), transcript_complete=True)
        self.assertEqual(entry.summary.derived_status, "E5.4")
        self.assertIn("D2.2:pending", result.issues)
        self.assertEqual(result.covered, 0)
        self.assertIsNone(result.ratio)

    def test_conflict(self):
        self.pkg = EvidencePackage(**SCOPE, e1=self.e1, e5=(
            IndicatorEvidence(**SCOPE, indicator="D1.1", status="E5.3"),))
        entry = self.entry("D1.1", "E5.4")
        result = indicator_coverage(self.pkg, (entry,))
        self.assertIn("D1.1:e5_conflict", result.issues)
        self.assertEqual((entry.summary.supplied_status, entry.summary.derived_status), ("E5.3", "E5.4"))
        self.assertEqual(result.covered, 0)

    def test_missing(self):
        result = indicator_coverage(self.pkg, ())
        self.assertEqual(result.count(None), 17)
        self.assertIsNone(result.ratio)

    def test_empty_vs_missing_annotations(self):
        self.assertIsNone(segment_counts(self.pkg).counts)
        result = segment_counts(EvidencePackage(**SCOPE, e1=self.e1, e4=()))
        self.assertEqual(sum(dict(result.counts).values()), 0)
        self.assertIsNone(result.support_ratio)

    def test_shared_segment_and_all_labels(self):
        notes = tuple(ContributionAnnotation(**SCOPE, turn_index=7, start=i, end=i+1,
                      label=f"N{i+1}", indicators=("D1.3",)) for i in range(5))
        duplicate = notes[2].model_copy(update={"indicators": ("D2.1",)})
        result = segment_counts(EvidencePackage(**SCOPE, e1=self.e1, e4=(*notes, duplicate)))
        self.assertEqual(dict(result.counts), {f"N{i}": 1 for i in range(1, 6)})
        self.assertIsNone(result.support_ratio)

    def test_overlap_preserved(self):
        notes = tuple(ContributionAnnotation(**SCOPE, turn_index=7, start=i, end=i+2,
                                              label="N4") for i in (0, 1))
        result = segment_counts(EvidencePackage(**SCOPE, e1=self.e1, e4=notes))
        self.assertIn("overlapping_e4:7", result.issues)
        self.assertEqual(dict(result.counts)["N4"], 2)
        self.assertIsNone(result.support_ratio)
