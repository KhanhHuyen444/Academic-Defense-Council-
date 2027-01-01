import unittest

from pydantic import ValidationError

from app.assessment.annotations import ContributionAnnotation, IndicatorEvidence

SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")


class AnnotationTests(unittest.TestCase):
    def test_all_contribution_codes(self):
        for code in ("N1", "N2", "N3", "N4", "N5"):
            note = ContributionAnnotation(**SCOPE, turn_index=7, start=0, end=1, label=code)
            self.assertEqual(note.label, code)

    def test_no_implicit_label_or_unknown_code(self):
        for values in ({}, {"label": "N0"}, {"label": "N6"}, {"label": None}):
            with self.assertRaises(ValidationError):
                ContributionAnnotation(**SCOPE, turn_index=7, start=0, end=1, **values)

    def test_invalid_span(self):
        for start, end in ((-1, 1), (1, 1), (2, 1)):
            with self.assertRaises(ValidationError):
                ContributionAnnotation(**SCOPE, turn_index=7, start=start, end=end, label="N5")

    def test_all_status_codes(self):
        for code in ("E5.1", "E5.2", "E5.3", "E5.4"):
            self.assertEqual(IndicatorEvidence(**SCOPE, indicator="D1.1", status=code).status, code)

    def test_pending_is_not_a_rubric_code(self):
        self.assertIsNone(IndicatorEvidence(**SCOPE, indicator="D1.1").status)
        for invalid in ("E5.0", "E5.5", "NE-O", "pending", 1):
            with self.assertRaises(ValidationError):
                IndicatorEvidence(**SCOPE, indicator="D1.1", status=invalid)

    def test_verification_scope(self):
        for code in ("D1.1", "D3.4", "D5.4"):
            IndicatorEvidence(**SCOPE, indicator=code, status="E5.2")
        with self.assertRaises(ValidationError):
            IndicatorEvidence(**SCOPE, indicator="D3.1", status="E5.2")
