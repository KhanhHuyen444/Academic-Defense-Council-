"""Feedback is an internal projection of synthetic scoring evidence."""
import json
import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import UUID

from pydantic import ValidationError

from app.assessment.dependencies import analyze_request
from app.assessment.feedback import DimensionFeedback, InternalFeedback, build_feedback, validate_feedback
from app.assessment.llm_service import AssessmentService
from app.assessment.schemas import AssessmentResponse
from app.assessment.validators import validate_assessment
from app.adapters.llm_adapter import GeminiAdapter, LLMTimeoutError, LLMTransientError
if __package__:
    from .test_llm_service import FakeAdapter
    from .test_request_mapping import Source, example
    from . import test_session_aggregation as session_tests
else:
    from test_llm_service import FakeAdapter
    from test_request_mapping import Source, example
    import test_session_aggregation as session_tests


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        self.request, original = example()
        self.payload = json.loads(original.reviewed.semantic_json)
        self.inputs = replace(original, reviewed=None, catalog_version=original.catalog.version,
                              catalog_locked_before_session=True)
        self.adapter = FakeAdapter(json.dumps(self.payload))

    def run_service(self):
        return analyze_request(self.request, Source(self.inputs), AssessmentService(self.adapter),
                               independent=True, preview=True)

    def test_full_internal_feedback_one_call(self):
        before = self.request.model_dump_json()
        result = self.run_service()
        self.assertEqual(result.status, "independent_preview")
        self.assertFalse(result.official_eligible)
        self.assertEqual(len(self.adapter.calls), 1)
        self.assertEqual(self.request.model_dump_json(), before)
        self.assertEqual(result.feedback.status, "complete")
        self.assertEqual(result.feedback.dimensions.D1.score, 4)
        self.assertEqual(result.feedback.dimensions.D1.evidence_turns, [2])
        self.assertIn("khớp nội dung nghiên cứu", result.feedback.dimensions.D1.rationale)
        self.assertEqual(result.feedback.dimensions.D3.score, "NE-O")
        self.assertEqual(result.feedback.dimensions.D3.evidence_turns, [])
        self.assertNotIn("scorer_type", result.feedback.model_dump())
        validate_feedback(result.mapping.preview, result.feedback)

    def test_feedback_does_not_change_scores_or_citations(self):
        result = self.run_service()
        data = result.feedback.model_dump()
        data["dimensions"]["D1"]["score"] = 3
        with self.assertRaises(ValueError):
            validate_feedback(result.mapping.preview, InternalFeedback.model_validate(data))
        data = result.feedback.model_dump()
        data["dimensions"]["D1"]["evidence_turns"] = [999]
        with self.assertRaises(ValueError):
            validate_feedback(result.mapping.preview, InternalFeedback.model_validate(data))
        data = result.feedback.model_dump()
        data["session_id"] = UUID(int=99)
        with self.assertRaises(ValueError):
            validate_feedback(result.mapping.preview, InternalFeedback.model_validate(data))

    def test_strict_scores_and_nonblank_text(self):
        for score in (0, 5, True, 1.0, "4"):
            with self.subTest(score=score), self.assertRaises(ValidationError):
                DimensionFeedback(score=score, state="scored", evidence_turns=[2], rationale="Lý do")
        for change in ({"rationale": " "}, {"evidence_turns": [2, 2]}, {"score": "NE-O"}):
            with self.subTest(change=change), self.assertRaises(ValidationError):
                DimensionFeedback(**dict(score=4, state="scored", evidence_turns=[2],
                                         rationale="Lý do") | change)

    def test_missing_dimension_and_empty_overall(self):
        data = self.run_service().feedback.model_dump()
        data["overall_feedback"] = " "
        with self.assertRaises(ValidationError):
            InternalFeedback.model_validate(data)
        data = self.run_service().feedback.model_dump()
        del data["dimensions"]["D5"]
        with self.assertRaises(ValidationError):
            InternalFeedback.model_validate(data)

    def test_public_contract_validation_separate(self):
        response = dict(session_id=self.request.session_id, scorer_type="AI_PRE_HITL",
                        overall_feedback="Nhận xét", dimensions={
                            f"D{i}": dict(score=4, evidence_turns=[9, 2], rationale="Lý do")
                            for i in range(1, 6)})
        validate_assessment(self.request, AssessmentResponse.model_validate(response))
        for turns in ([2, 9], [2, 2], [999]):
            response["dimensions"]["D1"]["evidence_turns"] = turns
            with self.subTest(turns=turns), self.assertRaises(ValueError):
                validate_assessment(self.request, AssessmentResponse.model_validate(response))
        response["overall_feedback"] = ""
        with self.assertRaises(ValidationError):
            AssessmentResponse.model_validate(response)

    def test_ne_v_and_unresolved_are_neutral(self):
        case = session_tests.SessionTests()
        case.setUp()
        rows = (case.make("D1", "NE-V"), *case.rows[1:4], case.make("D5", "unknown"))
        session = case.preview(rows)
        feedback = build_feedback(session)
        self.assertEqual(feedback.dimensions.D1.score, "NE-V")
        self.assertIn("xác minh", feedback.dimensions.D1.rationale)
        self.assertIsNone(feedback.dimensions.D5.score)
        self.assertEqual(feedback.dimensions.D5.state, "unresolved")
        self.assertEqual(feedback.status, "partial")

    def test_n4_is_not_independent_evidence(self):
        note = self.payload["annotations"][0]
        ai = [dict(turn_index=9, field="question", start=0, end=3, references_e4=False)]
        note.update(label="N4", ai_spans=ai)
        for row in self.payload["reviews"]:
            row["ai_spans"] = ai
        action = self.inputs.actions[0].model_copy(update={"actions": ("Cung cấp hoặc gợi ý nội dung",)})
        self.inputs = replace(self.inputs, actions=(action, self.inputs.actions[1]))
        self.adapter.output = json.dumps(self.payload)
        result = self.run_service()
        self.assertEqual(result.feedback.dimensions.D1.state, "unresolved")
        self.assertEqual(result.feedback.dimensions.D1.evidence_turns, [])

    def test_n5_feedback_uses_post_cap_score_and_new_part(self):
        note = self.payload["annotations"][0]
        ai = [dict(turn_index=9, field="question", start=0, end=3, references_e4=False)]
        part = dict(note["segment"], start=3, references_e4=False)
        note.update(label="N5", ai_spans=ai, new_part=part)
        for row in self.payload["reviews"]:
            row.update(ai_spans=ai, student_addition=part, ai_named_focus=True)
        for code in ("D5.1", "D5.2"):
            note["indicators"].append(code)
            obs = next(o for o in self.payload["observations"] if o["indicator"] == code)
            obs.update(status="E5.4", opportunity="present", spans=[note["segment"]],
                       chunk_ids=[str(self.inputs.chunks[0].chunk_id)])
            self.payload["reviews"].append(dict(indicator=code, instance_key="a", segment=note["segment"],
                role="fixture", focal=True, ai_named_focus=True, ai_spans=ai,
                student_addition=part, reason="Fixture"))
        for code, condition in (("D5.1", "1.specific"), ("D5.2", "2.explains_impact"),
                                ("D5.1", "1.new_specific_after_ai")):
            self.payload["findings"].append(dict(indicator=code, condition=condition, judgment="met",
                                                 instance_keys=["a"], reason="Fixture"))
        action = self.inputs.actions[0].model_copy(update={"actions": ("Cung cấp hoặc gợi ý nội dung",)})
        self.inputs = replace(self.inputs, actions=(action, self.inputs.actions[1]))
        self.adapter.output = json.dumps(self.payload)
        result = self.run_service()
        self.assertEqual(result.feedback.dimensions.D5.score, 3)
        self.assertIn("giới hạn do nội dung trọng tâm", result.feedback.dimensions.D5.rationale)
        self.assertEqual(result.mapping.preview.package.e4[0].start, 3)

    def test_metadata_and_provider_failures(self):
        result = self.run_service()
        self.assertEqual(result.metadata.phase, "ASSESSMENT_EVALUATION")
        self.assertIsNone(result.metadata.total_tokens)
        self.assertIsNone(result.metadata.provider)
        self.assertEqual(result.metadata.prompt_version, result.prompt_version)
        self.assertEqual(result.metadata.retry_count, 0)
        for error, status in ((LLMTimeoutError("timeout"), "adapter_timeout"),
                              (LLMTransientError("rate", error_code="LLM_RATE_LIMIT"),
                               "adapter_rate_limit")):
            self.adapter.output = error
            self.adapter.calls.clear()
            result = self.run_service()
            self.assertEqual(result.status, status)
            self.assertIsNone(result.feedback)
            self.assertEqual(len(self.adapter.calls), 1)

    def test_invalid_semantics_and_default_no_publication(self):
        self.adapter.output = "{}"
        result = self.run_service()
        self.assertEqual(result.status, "invalid_schema")
        self.assertEqual(result.metadata.status, "FAILED")
        self.assertIsNone(result.feedback)
        self.assertFalse(result.official_eligible)

    def test_provider_usage_is_preserved_when_available(self):
        generate = Mock(return_value=SimpleNamespace(
            text=json.dumps(self.payload), usage_metadata=SimpleNamespace(
                prompt_token_count=12, candidates_token_count=8, total_token_count=24)))
        client = SimpleNamespace(models=SimpleNamespace(generate_content=generate))
        with patch("app.adapters.llm_adapter.load_ai_service_env"):
            adapter = GeminiAdapter(api_key="fixture", model_name="fixture-model",
                                    client_factory=lambda _: client)
        result = analyze_request(self.request, Source(self.inputs), AssessmentService(adapter),
                                 independent=True, preview=True)
        self.assertEqual((result.metadata.provider, result.metadata.total_tokens), ("gemini", 24))
        self.assertEqual(len(adapter.technical_logger.records), 1)
        record = adapter.technical_logger.records[0]
        self.assertEqual((record.provider, record.total_tokens), ("gemini", 24))
        self.assertEqual(generate.call_count, 1)
