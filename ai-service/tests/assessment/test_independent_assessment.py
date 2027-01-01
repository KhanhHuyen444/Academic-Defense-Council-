"""Synthetic Rubric 3 fixtures. No provider or database is contacted."""
import json
import unittest
import unicodedata
from dataclasses import replace
from uuid import UUID

from app.assessment.dependencies import analyze_request
from app.assessment.flags import ThesisCheck
from app.assessment.llm_schemas import SemanticAnalysis
from app.assessment.llm_service import AssessmentService
from app.assessment.observations import TextSpan

if __package__:
    from .test_llm_service import FakeAdapter
    from .test_request_mapping import Source, example
else:
    from test_llm_service import FakeAdapter
    from test_request_mapping import Source, example


class IndependentAssessmentTests(unittest.TestCase):
    def setUp(self):
        self.request, inputs = example()
        self.data = json.loads(inputs.reviewed.semantic_json)
        self.inputs = replace(inputs, reviewed=None, catalog_version=inputs.catalog.version,
                              catalog_locked_before_session=True)

    def run_assessment(self, inputs=None, *, preview=True):
        adapter = FakeAdapter(SemanticAnalysis.model_validate(self.data).model_dump_json())
        result = analyze_request(self.request, Source(inputs or self.inputs), AssessmentService(adapter),
                                 preview=preview, independent=True)
        return result, adapter

    def test_internal_end_to_end(self):
        before = self.request.model_dump_json()
        result, adapter = self.run_assessment()
        self.assertEqual(result.status, "independent_preview")
        self.assertEqual(result.mapping.mode, "independent")
        session = result.mapping.preview
        self.assertEqual(len(session.dimensions), 5)
        self.assertEqual(sum(len(d.result.evidence) for d in session.dimensions), 17)
        self.assertEqual(session.counts, (3, 2, 0))
        self.assertFalse(result.official_eligible)
        self.assertFalse(session.official_eligible)
        self.assertEqual(before, self.request.model_dump_json())
        self.assertEqual(len(adapter.calls), 1)
        self.assertEqual(result.metadata.model_name, "fake")

    def test_explicit_mode_and_preview_required(self):
        adapter = FakeAdapter(SemanticAnalysis.model_validate(self.data).model_dump_json())
        result = analyze_request(self.request, Source(self.inputs), AssessmentService(adapter), preview=True)
        self.assertEqual(result.status, "semantics_unverified")
        self.assertFalse(adapter.calls)
        result, _ = self.run_assessment(preview=False)
        self.assertIn("preview_disabled", result.mapping.blockers)
        self.assertIsNone(result.mapping.preview)
        _, original = example()
        result, adapter = self.run_assessment(replace(self.inputs, reviewed=original.reviewed))
        self.assertEqual(result.status, "unexpected_review_snapshot")
        self.assertFalse(adapter.calls)

    def test_source_preconditions(self):
        session = self.inputs.session
        transcript = session.transcript
        changed = transcript.turns[0].model_copy(update={"answer": "changed"})
        cases = (
            (replace(self.inputs, session=session.model_copy(update={"status": "ACTIVE"})),
             "backend_completion_unconfirmed"),
            (replace(self.inputs, session=session.model_copy(update={"pending_turn_indices": (2,)})),
             "pending_turn"),
            (replace(self.inputs, session=session.model_copy(update={"transcript": transcript.model_copy(
                update={"turns": (changed, *transcript.turns[1:])})})), "transcript_content_mismatch"),
            (replace(self.inputs, actions=self.inputs.actions[:1]), "incomplete_e2"),
            (replace(self.inputs, chunks=None), "chunk_provenance_unverified"),
            (replace(self.inputs, catalog_version="other"), "catalog_version_mismatch"),
            (replace(self.inputs, catalog_locked_before_session=None), "catalog_lock_unverified"),
            (replace(self.inputs, sources=None), "missing_e3"),
            (replace(self.inputs, chunks=(self.inputs.chunks[0].model_copy(
                update={"thesis_id": UUID(int=99)}),)), "chunk_thesis_mismatch"),
        )
        for inputs, expected in cases:
            with self.subTest(expected=expected):
                result, adapter = self.run_assessment(inputs)
                self.assertEqual(result.status, expected)
                self.assertFalse(adapter.calls)

    def test_wrong_model_references(self):
        for field in ("session_id", "thesis_id"):
            with self.subTest(field=field):
                old = self.data[field]
                self.data[field] = str(UUID(int=99))
                result, _ = self.run_assessment()
                self.assertEqual(result.status, "reference_error")
                self.data[field] = old
        obs = self.data["observations"][0]
        obs["turn_indices"] = [999]
        obs["spans"] = []
        obs["action_turns"] = []
        result, _ = self.run_assessment()
        self.assertEqual((result.status, result.detail), ("reference_error", "unknown_turn"))

    def test_unknown_chunk_and_action(self):
        obs = self.data["observations"][0]
        obs["chunk_ids"] = [str(UUID(int=99))]
        result, _ = self.run_assessment()
        self.assertEqual(result.detail, "unknown_chunk")
        obs["chunk_ids"] = []
        obs["turn_indices"].append(99)
        obs["action_turns"] = [99]
        result, _ = self.run_assessment()
        self.assertEqual(result.status, "reference_error")

    def test_repetition_and_new_part(self):
        action = self.inputs.actions[0].model_copy(update={"actions": ("Cung cấp hoặc gợi ý nội dung",)})
        inputs = replace(self.inputs, actions=(action, self.inputs.actions[1]))
        note = self.data["annotations"][0]
        ai = [dict(turn_index=9, field="question", start=0, end=3, references_e4=False)]
        note.update(label="N4", ai_spans=ai)
        for row in self.data["reviews"]:
            row["ai_spans"] = ai
        result, _ = self.run_assessment(inputs)
        self.assertIsNotNone(result.mapping.preview)
        self.assertNotIn("D1", result.mapping.preview.scored)
        part = dict(note["segment"], start=3, references_e4=False)
        note.update(label="N5", new_part=part)
        for row in self.data["reviews"]:
            row["student_addition"] = part
        result, _ = self.run_assessment(inputs)
        self.assertEqual(result.mapping.preview.package.e4[0].start, 3)
        self.assertTrue(result.mapping.preview.dimensions[0].result.reviews[0].new_part_only)

    def test_ai_cannot_cite_later_or_unprovided_content(self):
        note = self.data["annotations"][0]
        note.update(label="N3", ai_spans=[dict(turn_index=9, field="question", start=0, end=3)])
        result, _ = self.run_assessment()
        self.assertIn("missing_specific_ai_action", result.mapping.blockers)
        note["ai_spans"] = [dict(turn_index=9, field="question", start=0, end=100)]
        result, _ = self.run_assessment()
        self.assertEqual(result.detail, "span_out_of_bounds")

    def test_chronology_uses_transcript_order_not_numeric_index(self):
        note = self.data["annotations"][0]
        note.update(label="N2", segment=dict(note["segment"], turn_index=9),
                    ai_spans=[dict(turn_index=2, field="question", start=0, end=3)])
        for obs in self.data["observations"]:
            obs.update(turn_indices=[9], action_turns=[9])
            for span in obs["spans"]:
                span["turn_index"] = 9
        for row in self.data["reviews"]:
            row.update(segment=note["segment"], ai_spans=note["ai_spans"])
        result, _ = self.run_assessment()
        self.assertIn("ai_after_answer", result.mapping.blockers)

    def test_no_implicit_n1_without_action_labels(self):
        actions = tuple(a.model_copy(update={"actions": ()}) if a.turn_index == 2 else a
                        for a in self.inputs.actions)
        for obs in self.data["observations"]:
            obs["action_turns"] = []
        result, _ = self.run_assessment(replace(self.inputs, actions=actions))
        self.assertIn("annotation_action_unverified", result.mapping.blockers)

    def test_n5_copied_or_unseparated_part_remains_unverified(self):
        self.request.transcript[0].question = "Nội dung mới"
        transcript = self.inputs.session.transcript
        first = transcript.turns[0].model_copy(update={"question": "Nội dung mới"})
        transcript = transcript.model_copy(update={"turns": (first, *transcript.turns[1:])})
        action = self.inputs.actions[0].model_copy(update={"actions": ("Cung cấp hoặc gợi ý nội dung",)})
        inputs = replace(self.inputs, session=self.inputs.session.model_copy(update={"transcript": transcript}),
                         actions=(action, self.inputs.actions[1]))
        note = self.data["annotations"][0]
        ai = [dict(turn_index=9, field="question", start=0, end=3)]
        for end in (3, note["segment"]["end"]):
            part = dict(note["segment"], start=0, end=end, references_e4=False)
            note.update(label="N5", ai_spans=ai, new_part=part)
            for row in self.data["reviews"]:
                row.update(ai_spans=ai, student_addition=part)
            result, _ = self.run_assessment(inputs)
            self.assertIn("new_part_unverified", result.mapping.blockers)
            self.assertIsNone(result.mapping.preview)

    def test_n5_canonical_and_contiguous_ai_copies_are_not_new(self):
        for question, ranges in (
            (unicodedata.normalize("NFD", "Nội"), [(0, 5)]),
            ("Nội", [(1, 3), (0, 1)]),
        ):
            with self.subTest(ranges=ranges):
                self.request.transcript[0].question = question
                session = self.inputs.session
                transcript = session.transcript
                first = transcript.turns[0].model_copy(update={"question": question})
                transcript = transcript.model_copy(update={"turns": (first, *transcript.turns[1:])})
                action = self.inputs.actions[0].model_copy(
                    update={"actions": ("Cung cấp hoặc gợi ý nội dung",)})
                inputs = replace(self.inputs, session=session.model_copy(update={"transcript": transcript}),
                                 actions=(action, self.inputs.actions[1]))
                ai = [dict(turn_index=9, field="question", start=i, end=j) for i, j in ranges]
                note = self.data["annotations"][0]
                part = dict(note["segment"], end=3, references_e4=False)
                note.update(label="N5", ai_spans=ai, new_part=part)
                for row in self.data["reviews"]:
                    row.update(ai_spans=ai, student_addition=part)
                result, _ = self.run_assessment(inputs)
                self.assertIn("new_part_unverified", result.mapping.blockers)
                self.assertIsNone(result.mapping.preview)

    def test_unverified_ai_link_and_thesis_claim_block_scoring(self):
        note = self.data["annotations"][0]
        note.update(label="N2", ai_spans=[])
        result, _ = self.run_assessment()
        self.assertIn("ai_link_unverified", result.mapping.blockers)
        self.assertIsNone(result.mapping.preview)
        note.update(label="N1")
        self.data["verification_candidates"] = [dict(statement=note["segment"],
            attributed_content="Synthetic claim", chunk_ids=None, reason="Needs source review")]
        result, _ = self.run_assessment()
        self.assertIn("thesis_verification_required", result.mapping.blockers)
        self.assertIsNone(result.mapping.preview)

    def test_thesis_check_requires_source_scope(self):
        scope = dict(session_id=self.request.session_id, thesis_id=self.request.thesis_id)
        check = ThesisCheck(**scope, statement=TextSpan(turn_index=2, field="answer", start=0, end=8),
                            claimed_in_thesis=True, outcome="not_found",
                            checked_chunks=(self.inputs.chunks[0].chunk_id,), scope="fixture excerpt",
                            scope_verified=True, reason="Synthetic reviewed source scope")
        result, _ = self.run_assessment(replace(self.inputs, thesis_checks=(check,)))
        self.assertEqual(result.mapping.preview.flags[0].proposed_flag, "F-NF")
        result, _ = self.run_assessment(replace(self.inputs, thesis_checks=(
            check.model_copy(update={"scope_verified": False}),)))
        self.assertIsNone(result.mapping.preview.flags[0].proposed_flag)
        result, _ = self.run_assessment(replace(self.inputs, thesis_checks=(
            check.model_copy(update={"thesis_id": UUID(int=99)}),)))
        self.assertEqual(result.status, "inconsistent_evidence")

    def test_flagged_d3_is_held_without_automatic_penalty(self):
        span = self.data["annotations"][0]["segment"]
        obs = next(o for o in self.data["observations"] if o["indicator"] == "D3.1")
        obs.update(status="E5.4", opportunity="present", spans=[span],
                   chunk_ids=[str(self.inputs.chunks[0].chunk_id)])
        self.data["annotations"][0]["indicators"].append("D3.1")
        self.data["reviews"].append(dict(indicator="D3.1", instance_key="a", segment=span,
            role="fixture", focal=True, ai_named_focus=False, ai_spans=[],
            student_addition=None, reason="Synthetic source attribution"))
        check = ThesisCheck(session_id=self.request.session_id, thesis_id=self.request.thesis_id,
            statement=TextSpan(turn_index=2, field="answer", start=0, end=8),
            claimed_in_thesis=True, outcome="not_found", checked_chunks=(self.inputs.chunks[0].chunk_id,),
            scope="Synthetic full checked scope", scope_verified=True, reason="Synthetic check")
        result, _ = self.run_assessment(replace(self.inputs, thesis_checks=(check,)))
        self.assertEqual(dict(result.mapping.preview.states)["D3"], "evidence_review")
        self.assertIn("D3:review_remaining_evidence", result.mapping.preview.blockers)
        self.assertIsNone(result.mapping.preview.preview_mean)

    def test_invalid_semantic_output(self):
        adapter = FakeAdapter('{"score":4}')
        result = analyze_request(self.request, Source(self.inputs), AssessmentService(adapter),
                                 preview=True, independent=True)
        self.assertEqual(result.status, "invalid_schema")
        self.assertFalse(result.official_eligible)
