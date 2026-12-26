import unittest

from pydantic import ValidationError

from app.assessment.anchors import ANCHORS, Finding, compare, select


class AnchorTests(unittest.TestCase):
    def test_twenty(self):
        self.assertEqual(set(ANCHORS), {"D1", "D2", "D3", "D4", "D5"})
        for rows in ANCHORS.values():
            self.assertEqual([row.level for row in rows], [1, 2, 3, 4])

    def test_every_alternative_and_required_term(self):
        for d, rows in ANCHORS.items():
            for row in rows:
                for branch in row.alternatives:
                    with self.subTest(d=d, level=row.level, branch=branch):
                        values = {term: False for a in rows for b in a.alternatives for term in b}
                        values.update(dict.fromkeys(branch, True))
                        def check():
                            return compare(d, values)[row.level - 1].met
                        self.assertTrue(check())
                        for term in branch:
                            values[term] = None
                            self.assertIsNone(check())
                            values[term] = False
                            self.assertFalse(check())
                            values[term] = True

    def test_multiple(self):
        self.assertEqual(select(compare("D2", {"1.no_claim": True,
                                                "3.minor_reversal_or_conflict": True})),
                         (None, "ambiguous_anchors"))

    def test_no_match(self):
        facts = {k: False for row in ANCHORS["D1"] for b in row.alternatives for k in b}
        self.assertEqual(select(compare("D1", facts)), (None, "no_match"))

    def test_missing_higher(self):
        self.assertEqual(select(compare("D3", {"2.indirect": True})), (None, "higher_anchor_unknown"))

    def test_no_score_input(self):
        with self.assertRaises(ValidationError):
            Finding(session_id="10000000-0000-4000-8000-000000000001",
                    thesis_id="20000000-0000-4000-8000-000000000002", indicator="D2.1",
                    condition="1.claim", met=True, reason="claim", instance_keys=("x",), score=4)
