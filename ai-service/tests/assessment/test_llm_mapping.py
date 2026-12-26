import unittest
from dataclasses import replace

from app.assessment.llm_mapping import map_analysis
from app.assessment.llm_schemas import SemanticAnalysis
if __package__:
    from .test_llm_validation import fixture
else:
    from test_llm_validation import fixture


class MappingTests(unittest.TestCase):
    def setUp(self):
        self.pkg, self.cat, self.data, self.review = fixture()

    def run_map(self, preview=True):
        return map_analysis(self.pkg, SemanticAnalysis.model_validate(self.data),
                            catalog=self.cat, reviewed=self.review, preview_v1=preview)

    def test_reviewed_snapshot(self):
        before = self.pkg.model_dump_json()
        result = self.run_map()
        self.assertEqual(result.blockers, ())
        self.assertEqual(result.preview.counts, (3, 2, 0))
        self.assertEqual(result.preview.preview_mean, 4)
        self.assertFalse(result.preview.official_eligible)
        self.assertEqual(result.preview.package.e4[0].label, "N1")
        self.assertEqual(result.preview.dimensions[0].result.citations[0][2], (2,))
        self.assertEqual(before, self.pkg.model_dump_json())

    def test_preview_disabled(self):
        self.assertIsNone(self.run_map(False).preview)

    def test_changed_proposal_not_trusted(self):
        self.data["findings"][0]["reason"] = "different"
        result = self.run_map()
        self.assertIn("review_snapshot_differs", result.blockers)
        self.assertIsNone(result.preview)

    def test_conflict_preserved(self):
        self.data.update(analysis_status="partial", gaps=["conflict"])
        self.data["findings"][0]["judgment"] = "conflict"
        result = self.run_map()
        self.assertIsNone(result.preview)
        self.assertIn("finding_conflict", result.blockers)
        self.assertEqual(SemanticAnalysis.model_validate_json(result.proposal_json).findings[0].judgment,
                         "conflict")

    def test_no_n5_credit_from_offsets(self):
        note = self.data["annotations"][0]
        note.update(label="N5", new_part=dict(note["segment"], start=3, references_e4=False),
                    ai_spans=[dict(turn_index=9, field="question", start=0, end=3)])
        for row in self.data["reviews"]:
            row.update(ai_spans=note["ai_spans"], student_addition=note["new_part"])
        self.review = replace(self.review,
            semantic_json=SemanticAnalysis.model_validate(self.data).model_dump_json(),
            verified_ai_segments=frozenset({(2, 0, 8)}))
        result = self.run_map()
        self.assertIn("new_part_unverified", result.blockers)
        self.assertIsNone(result.preview)
        self.review = replace(self.review, verified_new_parts=frozenset({(2, 3, 8)}))
        checked = self.run_map()
        self.assertEqual(checked.preview.package.e4[0].start, 3)
        self.assertTrue(checked.preview.dimensions[0].result.reviews[0].new_part_only)
        self.assertIsNone(checked.preview.preview_mean)

    def test_unknown_finding_never_becomes_false(self):
        self.data.update(analysis_status="partial", gaps=["unknown_condition"])
        self.data["findings"][0]["judgment"] = "unknown"
        result = self.run_map()
        self.assertIn("finding_unknown", result.blockers)
        self.assertIsNone(result.preview)

    def test_candidate_is_not_a_flag(self):
        self.data["verification_candidates"].append(dict(statement=self.data["annotations"][0]["segment"],
            attributed_content="claim", chunk_ids=None, reason="verify"))
        r = self.run_map()
        self.assertIn("thesis_verification_required", r.blockers)
        self.assertEqual(r.candidates[0].reason, "verify")
        self.assertIsNone(r.preview)
