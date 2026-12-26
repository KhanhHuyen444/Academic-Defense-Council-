"""Synthetic independent reference for local calibration tests only."""
import unittest
from dataclasses import replace
from uuid import UUID

from app.assessment.evidence import AIActionEvidence, EvidencePackage, ThesisEvidence, TranscriptEvidence
from app.assessment.indicators import INDICATORS
from app.assessment.llm_schemas import SemanticAnalysis
from app.assessment.llm_validation import ReferenceMismatch, ReviewedSnapshot, validate_references
from app.assessment.prompts import LockedCatalog
from app.assessment.schemas import AssessmentRequest


def fixture():
    scope = dict(session_id=UUID(int=1), thesis_id=UUID(int=2))
    req = AssessmentRequest(**scope, transcript=[dict(
        turn_index=i, agent_role="METHOD_AGENT", question="Vì sao?", answer="Nội dung mới") for i in (9, 2)])
    chunk = UUID(int=3)
    pkg = EvidencePackage(**scope, e1=TranscriptEvidence.from_request(req),
        e2=tuple(AIActionEvidence(**scope, turn_index=i, actions=("Câu hỏi mở",)) for i in (9, 2)),
        e3=(ThesisEvidence(**scope, chunk_id=chunk, content="Nội dung", page_number=1),))
    catalog = LockedCatalog(**scope, version="fixture", elements=("Nội dung",), chunk_ids=(chunk,))
    span = dict(turn_index=2, field="answer", start=0, end=8, references_e4=True)
    facts = {"D1.1": "1.all_match", "D1.3": "3.all_core", "D2.1": "1.all_clear",
             "D2.2": "2.all_linked", "D2.3": "3.logical_consistent", "D4.1": "1.all_parts"}
    data = dict(**scope, analysis_status="complete", gaps=[], verification_candidates=[],
                observations=[], reviews=[], findings=[], annotations=[dict(
                    segment=span, label="N1", indicators=list(facts), ai_spans=[], new_part=None,
                    reason="Independently supplied fixture")])
    for code in INDICATORS:
        active = code in facts
        data["observations"].append(dict(indicator=code, instance_key="a", turn_indices=[2],
            spans=[span] if active else [], action_turns=[2], chunk_ids=[chunk] if active else [],
            opportunity="present" if active else "absent", opportunity_reason="Fixture inventory",
            status="E5.4" if active else "E5.1", rationale="Fixture evidence"))
        if active:
            data["reviews"].append(dict(indicator=code, instance_key="a", segment=span,
                role="fixture", focal=True, ai_named_focus=False, ai_spans=[],
                student_addition=None, reason="Fixture segment"))
            data["findings"].append(dict(indicator=code, condition=facts[code], judgment="met",
                                         instance_keys=["a"], reason="Fixture judgement"))
    reviewed = ReviewedSnapshot(pkg, catalog, SemanticAnalysis.model_validate(data).model_dump_json(),
                                (9, 2), transcript_complete=True)
    return pkg, catalog, data, reviewed


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        self.pkg, self.cat, self.data, self.review = fixture()
        self.obs = self.data["observations"][0]

    def check(self, review=None):
        return validate_references(self.pkg, SemanticAnalysis.model_validate(self.data),
                                   catalog=self.cat, reviewed=review)

    def test_complete_untrusted(self):
        self.assertIn("semantics_unverified", self.check())
        self.assertEqual(self.check(self.review), ())

    def test_scope(self):
        for key in ("session_id", "thesis_id"):
            old = self.data[key]
            self.data[key] = UUID(int=90)
            with self.assertRaises(ReferenceMismatch):
                self.check()
            self.data[key] = old

    def test_unknown_turn(self):
        self.obs["turn_indices"].append(999)
        with self.assertRaisesRegex(ReferenceMismatch, "unknown_turn"):
            self.check()

    def test_answer_bounds(self):
        self.obs["spans"][0]["end"] = 90
        with self.assertRaisesRegex(ReferenceMismatch, "span_out"):
            self.check()

    def test_question_bounds(self):
        self.data["annotations"][0]["ai_spans"] = [dict(turn_index=9, field="question", start=0, end=10)]
        with self.assertRaisesRegex(ReferenceMismatch, "span_out"):
            self.check()

    def test_chunk_and_action(self):
        self.obs["chunk_ids"] = [UUID(int=77)]
        with self.assertRaisesRegex(ReferenceMismatch, "chunk"):
            self.check()
        self.obs["chunk_ids"] = []
        self.pkg = self.pkg.model_copy(update={"e2": ()})
        with self.assertRaisesRegex(ReferenceMismatch, "action"):
            self.check()

    def test_wrong_indicator_instance(self):
        self.obs["instance_key"] = "other"
        with self.assertRaisesRegex(ReferenceMismatch, "finding"):
            self.check()

    def test_review_span(self):
        row = self.data["reviews"][0]
        row["segment"] = dict(row["segment"], start=8, end=10)
        # Valid E4 segment, but this particular instance did not cite it.
        self.data["annotations"].append(dict(self.data["annotations"][0], segment=row["segment"]))
        with self.assertRaisesRegex(ReferenceMismatch, "review"):
            self.check()

    def test_overlap_and_conflict(self):
        note = self.data["annotations"][0]
        self.data["annotations"].extend([dict(note, label="N2"),
                                       dict(note, segment=dict(note["segment"], start=1))])
        self.assertIn("annotation_overlap", self.check())
        self.assertIn("annotation_conflict", self.check())

    def test_incomplete_and_empty(self):
        self.data["observations"].pop()
        self.assertIn("D5.4:missing_inventory", self.check())
        self.data.update(observations=[], reviews=[], findings=[], annotations=[])
        self.assertEqual(sum("missing_inventory" in x for x in self.check()), 17)

    def test_ai_time_requires_trusted_order(self):
        note = self.data["annotations"][0]
        note.update(label="N4", ai_spans=[dict(turn_index=9, field="question", start=0, end=3)])
        for row in self.data["reviews"]:
            row["ai_spans"] = note["ai_spans"]
        self.assertIn("ai_link_unverified", self.check())
        snap = replace(self.review, semantic_json=SemanticAnalysis.model_validate(self.data).model_dump_json())
        self.assertNotIn("ai_after_answer", self.check(snap))
        self.assertIn("ai_after_answer", self.check(replace(snap, turn_order=(2, 9))))

    def test_candidate_unknown_source(self):
        self.data["verification_candidates"] = [dict(statement=self.obs["spans"][0],
            attributed_content="claim", chunk_ids=[UUID(int=44)], reason="check")]
        with self.assertRaisesRegex(ReferenceMismatch, "candidate"):
            self.check()

    def test_unconfirmed_transcript(self):
        self.assertIn("transcript_not_complete", self.check(replace(self.review, transcript_complete=False)))

    def test_review_bound_to_source_not_just_uuid(self):
        changed = self.pkg.e3[0].model_copy(update={"content": "different source"})
        self.pkg = self.pkg.model_copy(update={"e3": (changed,)})
        with self.assertRaisesRegex(ReferenceMismatch, "review_scope"):
            self.check(self.review)

    def test_finding_instance_is_scoped(self):
        self.data["findings"][0]["instance_keys"] = ["different"]
        self.data["observations"][-1]["instance_key"] = "different"
        with self.assertRaisesRegex(ReferenceMismatch, "finding"):
            self.check()

    def test_dangling_e4(self):
        self.data["annotations"] = []
        with self.assertRaisesRegex(ReferenceMismatch, "unknown_e4"):
            self.check()
