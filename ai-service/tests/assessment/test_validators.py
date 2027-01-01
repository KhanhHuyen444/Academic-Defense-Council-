import unittest

from app.assessment.schemas import AssessmentRequest, AssessmentResponse
from app.assessment.validators import validate_assessment


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        self.request = AssessmentRequest(
            session_id="71de7efe-1f88-4ebb-a178-02b4f8cd1c77",
            thesis_id="0cb83a11-2b66-4461-ac61-1cdc57d996e3",
            transcript=[
                dict(turn_index=i, agent_role="METHOD_AGENT", question="Vì sao?", answer="...")
                for i in (1, 3)
            ],
        )
        self.response = AssessmentResponse(
            session_id=str(self.request.session_id).upper(),
            scorer_type="AI_PRE_HITL",
            dimensions={
                f"D{i}": dict(score=2, evidence_turns=[1, 3], rationale="Lý do ở lượt 1 và 3.")
                for i in range(1, 6)
            },
            overall_feedback="Nhận xét.",
        )

    def test_existing_nonconsecutive_turns(self):
        validate_assessment(self.request, self.response)

    def test_session_mismatch(self):
        self.response.session_id = self.request.thesis_id
        with self.assertRaisesRegex(ValueError, "session_id"):
            validate_assessment(self.request, self.response)

    def test_missing_turn_in_each_dimension(self):
        for name, dimension in self.response.dimensions:
            with self.subTest(name=name):
                dimension.evidence_turns = [1, 2]
                with self.assertRaisesRegex(ValueError, f"{name}: unknown turn_index 2"):
                    validate_assessment(self.request, self.response)
                dimension.evidence_turns = [1, 3]

    def test_ne_allows_empty_evidence(self):
        self.response.dimensions.D5.score = "NE-O"
        self.response.dimensions.D5.evidence_turns = []
        validate_assessment(self.request, self.response)

    def test_ne_does_not_allow_invented_turns(self):
        self.response.dimensions.D1.score = "NE-V"
        self.response.dimensions.D1.evidence_turns = [7]
        with self.assertRaisesRegex(ValueError, "unknown turn_index 7"):
            validate_assessment(self.request, self.response)

    def test_numeric_score_requires_citation(self):
        self.response.dimensions.D4.evidence_turns = []
        with self.assertRaisesRegex(ValueError, "D4: .*evidence_turns"):
            validate_assessment(self.request, self.response)
