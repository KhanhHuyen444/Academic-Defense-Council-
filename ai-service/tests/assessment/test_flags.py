import unittest
from uuid import UUID

from pydantic import ValidationError

from app.assessment.evidence import EvidencePackage, ThesisEvidence, TranscriptEvidence
from app.assessment.flags import ThesisCheck, review_flags
from app.assessment.observations import TextSpan
from app.assessment.schemas import AssessmentRequest

SCOPE = dict(session_id=UUID(int=1), thesis_id=UUID(int=2))
CHUNK = UUID(int=3)


class FlagTests(unittest.TestCase):
    def setUp(self):
        req = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=7, agent_role="METHOD_AGENT", question="?", answer="claim")])
        self.pkg = EvidencePackage(**SCOPE, e1=TranscriptEvidence.from_request(req),
                                   e3=(ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="excerpt"),))
        self.args = dict(**SCOPE, statement=TextSpan(turn_index=7, field="answer", start=0, end=5),
                         claimed_in_thesis=True, outcome="not_found", reason="fixture review",
                         checked_chunks=(CHUNK,), scope="thesis", scope_verified=True)

    def check(self, **changes):
        return review_flags(self.pkg, (ThesisCheck(**(self.args | changes)),), preview_v1=True)[0]

    def test_not_found(self):
        flag = self.check()
        self.assertEqual(flag.proposed_flag, "F-NF")
        self.assertEqual(flag.disposition, "lecturer_review")
        self.assertEqual(flag.check.checked_chunks, (CHUNK,))

    def test_no_claim_or_unknown(self):
        for claim in (False, None):
            self.assertIsNone(self.check(claimed_in_thesis=claim).proposed_flag)

    def test_distinct_outcomes(self):
        for state in ("unchecked", "missing_source", "incomplete", "outside_scope", "found", "contradiction"):
            with self.subTest(state=state):
                review = self.check(outcome=state)
                self.assertIsNone(review.proposed_flag)
                self.assertEqual(review.disposition, state)

    def test_insufficient_search(self):
        for changes in (dict(scope_verified=None), dict(scope=" "), dict(checked_chunks=())):
            self.assertIsNone(self.check(**changes).proposed_flag)

    def test_invalid_references(self):
        for changes in (dict(checked_chunks=(UUID(int=9),)), dict(session_id=UUID(int=9)),
                        dict(statement=TextSpan(turn_index=7, field="answer", start=1, end=10))):
            with self.assertRaises(ValueError):
                self.check(**changes)

    def test_default_no_flag(self):
        c = ThesisCheck(**self.args)
        self.assertIsNone(review_flags(self.pkg, (c,))[0].proposed_flag)
        with self.assertRaises(ValueError):
            review_flags(self.pkg, (c, c))

    def test_no_similarity_input(self):
        with self.assertRaises(ValidationError):
            self.check(similarity=0.01)
