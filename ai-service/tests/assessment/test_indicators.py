import unittest

from pydantic import ValidationError

from app.assessment.annotations import IndicatorEvidence
from app.assessment.indicators import INDICATORS


class IndicatorTests(unittest.TestCase):
    def test_exact_matrix(self):
        expected = {
            f"D{dim}.{n}": f"D{dim}"
            for dim, count in enumerate((3, 3, 4, 3, 4), 1)
            for n in range(1, count + 1)
        }
        self.assertEqual(len(INDICATORS), 17)
        self.assertEqual({k: v.dimension for k, v in INDICATORS.items()}, expected)

    def test_references_and_evidence(self):
        for code, item in INDICATORS.items():
            self.assertEqual(item.code, code)
            self.assertTrue(item.description and item.evidence and item.pages)
            self.assertTrue(set(item.pages) <= {89, 90, 91, 92})
        self.assertIn("E3", INDICATORS["D1.3"].evidence)

    def test_unknown_indicator(self):
        with self.assertRaisesRegex(ValidationError, "Unknown Rubric 3 indicator"):
            IndicatorEvidence(session_id="00000000-0000-4000-8000-000000000001",
                              thesis_id="00000000-0000-4000-8000-000000000002",
                              indicator="D4.4")
