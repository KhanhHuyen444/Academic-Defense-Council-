import unittest

from app.assessment.annotations import ContributionAnnotation
from app.assessment.assistance_caps import ContributionReview, inspect_assistance
from app.assessment.evidence import AIActionEvidence, EvidencePackage, TranscriptEvidence
from app.assessment.observations import IndicatorObservation, TextSpan
from app.assessment.schemas import AssessmentRequest

SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")


class AssistanceTests(unittest.TestCase):
    def inspect(self, *labels, dimension="D3", focal=True, named=True, verified=True,
                new=True, status="E5.4", preview=True, actions=True):
        code = dimension + ".1"
        req = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=8, agent_role="METHOD_AGENT", question="?", answer="abcdef")])
        notes = tuple(ContributionAnnotation(**SCOPE, turn_index=8, start=i, end=i+1, label=n,
                                             ai_turn_indices=() if n == "N1" else (8,))
                      for i, n in enumerate(labels))
        e2 = AIActionEvidence(**SCOPE, turn_index=8, actions=("Cung cấp hoặc gợi ý nội dung",))
        package = EvidencePackage(**SCOPE, e1=TranscriptEvidence.from_request(req),
                                  e2=(e2,) if actions else None, e4=notes)
        item = IndicatorObservation(**SCOPE, indicator=code, instance_key="x", status=status,
                                    turn_indices=(8,), spans=tuple(
                                        TextSpan(turn_index=8, start=a.start, end=a.end,
                                                 field="answer", references_e4=True) for a in notes))
        reviews = tuple(ContributionReview(**SCOPE, indicator=code, instance_key="x", annotation=a,
                                           focal=focal, ai_link_verified=verified, new_part_only=new,
                                           ai_named_focus=named if a.label in ("N3", "N5") else False)
                        for a in notes)
        return inspect_assistance(package, dimension, {(code, "x"): item}, reviews, preview_v1=preview)

    def test_independent(self):
        for n in ("N1", "N2"):
            result = self.inspect(n)
            self.assertTrue(result.independent)
            self.assertIsNone(result.ceiling)

    def test_cap_never_raises(self):
        result = self.inspect("N3")
        self.assertEqual(result.ceiling, 3)
        self.assertEqual([result.limit(i) for i in range(1, 5)], [1, 2, 3, 3])

    def test_label_alone_insufficient(self):
        self.assertIsNone(self.inspect("N3", named=False).ceiling)
        self.assertTrue(self.inspect("N3", named=None).issues)
        self.assertTrue(self.inspect("N3", focal=None).issues)

    def test_n4_no_credit(self):
        self.assertTrue(self.inspect("N4").issues)
        self.assertIsNone(self.inspect("N4", status="E5.3").ceiling)

    def test_n5_new_only(self):
        self.assertTrue(self.inspect("N5", new=None).issues)
        self.assertIsNone(self.inspect("N5", named=False).ceiling)

    def test_mixed_segments_page_150(self):
        self.assertEqual(self.inspect("N4", "N5", dimension="D5").ceiling, 3)

    def test_missing_annotations(self):
        self.assertTrue(self.inspect().issues)

    def test_unknown_ai_link(self):
        self.assertTrue(self.inspect("N3", verified=None).issues)
        self.assertTrue(self.inspect("N3", actions=False).issues)

    def test_d4_exempt(self):
        self.assertEqual(self.inspect("N3", dimension="D4").limit(4), 4)

    def test_disabled(self):
        self.assertIsNone(self.inspect("N3", preview=False).limit(4))
