import json
import unittest
from uuid import UUID

from app.adapters.llm_adapter import BaseLLMAdapter, LLMResponse
from app.assessment.llm_schemas import SemanticAnalysis
from app.assessment.llm_service import AssessmentService
from app.assessment.prompts import PROMPT_VERSION, RUBRIC_VERSION
if __package__:
    from .test_llm_validation import fixture
else:
    from test_llm_validation import fixture


class FakeAdapter(BaseLLMAdapter):
    def __init__(self, output):
        self.output = output
        self.calls = []

    def generate(self, system_prompt, user_prompt, json_mode=False):
        self.calls.append((system_prompt, user_prompt, json_mode))
        if isinstance(self.output, Exception):
            raise self.output
        return LLMResponse(call_id=str(UUID(int=5)), model_name="fake", text=self.output,
                           input_tokens=80, output_tokens=900, latency_ms=21)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.pkg, self.cat, self.data, self.review = fixture()
        self.adapter = FakeAdapter(self.review.semantic_json)
        self.service = AssessmentService(self.adapter)

    def analyze(self, **kw):
        return self.service.analyze(self.pkg, catalog=self.cat, preview_v1=True, **kw)

    def test_full_preview(self):
        before = self.pkg.model_dump_json()
        result = self.analyze(reviewed=self.review)
        self.assertEqual(result.status, "preview")
        self.assertEqual(result.mapping.preview.counts, (3, 2, 0))
        self.assertEqual(result.mapping.preview.preview_mean, 4)
        self.assertFalse(result.official_eligible)
        self.assertFalse(result.mapping.preview.official_eligible)
        self.assertEqual(self.pkg.model_dump_json(), before)
        self.assertEqual(len(self.adapter.calls), 1)
        system, user, mode = self.adapter.calls[0]
        self.assertTrue(mode)
        self.assertIn("SemanticAnalysis", system)
        self.assertEqual(json.loads(user)["e1"], self.pkg.e1.model_dump(mode="json"))

    def test_success_metadata(self):
        r = self.analyze()
        self.assertEqual((r.metadata.call_id, r.metadata.model_name, r.metadata.input_tokens,
                          r.metadata.output_tokens, r.metadata.latency_ms),
                         (str(UUID(int=5)), "fake", 80, 900, 21))
        self.assertEqual((r.prompt_version, r.rubric_version), (PROMPT_VERSION, RUBRIC_VERSION))

    def test_valid_unverified_is_not_scored(self):
        result = self.analyze()
        self.assertEqual(result.status, "incomplete")
        self.assertIsNone(result.mapping.preview)
        self.assertIn("semantics_unverified", result.mapping.blockers)

    def test_default_no_preview(self):
        result = self.service.analyze(self.pkg, catalog=self.cat, reviewed=self.review)
        self.assertIn("preview_disabled", result.mapping.blockers)
        self.assertIsNone(result.mapping.preview)

    def test_empty(self):
        self.adapter.output = "  \n"
        result = self.analyze()
        self.assertEqual(result.status, "empty_response")
        self.assertIsNone(result.mapping)

    def test_invalid_json(self):
        for value in ("{", "[] trailing", '{"key":1,"key":2}', "NaN"):
            self.adapter.output = value
            result = self.analyze()
            self.assertEqual(result.status, "invalid_json")
            self.assertIsNotNone(result.metadata)
            self.assertIsNone(result.mapping)

    def test_invalid_schema(self):
        payload = json.loads(self.adapter.output)
        payload["approval"] = True
        self.adapter.output = json.dumps(payload)
        result = self.analyze()
        self.assertEqual(result.status, "invalid_schema")
        self.assertIsNone(result.mapping)

    def test_adapter_exception_no_retry_or_leak(self):
        self.adapter.output = RuntimeError("sensitive diagnostic")
        result = self.analyze()
        self.assertEqual(result.status, "adapter_error")
        self.assertEqual(len(self.adapter.calls), 1)
        self.assertNotIn("sensitive", repr(result))
        self.assertIsNone(result.mapping)

    def test_adapter_timeout(self):
        self.adapter.output = TimeoutError()
        result = self.analyze()
        self.assertEqual(result.status, "adapter_timeout")
        self.assertIsNone(result.mapping)
        self.assertEqual(len(self.adapter.calls), 1)

    def test_bad_identity(self):
        for name in ("session", "thesis"):
            self.adapter.output = json.dumps(dict(json.loads(self.review.semantic_json),
                                                   **{name+"_id": str(UUID(int=99))}))
            r = self.analyze()
            self.assertEqual((r.status, r.detail), ("reference_error", name+"_mismatch"))
            self.assertIsNone(r.mapping)

    def test_prompt_limit_before_call(self):
        self.service = AssessmentService(self.adapter, max_chars=5)
        self.assertEqual(self.analyze().status, "prompt_too_large")
        self.assertFalse(self.adapter.calls)

    def test_bad_source_before_call(self):
        self.cat = self.cat.model_copy(update={"thesis_id": UUID(int=99)})
        self.assertEqual(self.analyze().status, "invalid_input")
        self.assertFalse(self.adapter.calls)

    def test_conflict(self):
        self.data.update(analysis_status="partial", gaps=["conflict"])
        self.data["findings"][0]["judgment"] = "conflict"
        self.adapter.output = SemanticAnalysis.model_validate(self.data).model_dump_json()
        result = self.analyze()
        self.assertEqual(result.status, "conflict")
        self.assertIsNone(result.mapping.preview)

    def test_partial_inventory(self):
        self.data["observations"].pop()
        self.adapter.output = SemanticAnalysis.model_validate(self.data).model_dump_json()
        result = self.analyze()
        self.assertEqual(result.status, "incomplete")
        self.assertIn("D5.4:missing_inventory", result.mapping.blockers)
        self.assertIsNone(result.mapping.preview)
