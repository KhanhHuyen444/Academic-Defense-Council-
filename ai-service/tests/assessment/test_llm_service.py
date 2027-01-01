import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import UUID

from app.adapters.llm_adapter import (
    BaseLLMAdapter, GeminiAdapter, LLMAuthenticationError, LLMConfigurationError, LLMResponse,
    LLMTimeoutError, LLMTransientError,
)
from app.assessment.llm_schemas import SemanticAnalysis
from app.assessment.llm_service import AssessmentService
from app.assessment.prompts import PROMPT_VERSION, RUBRIC_VERSION
if __package__:
    from .test_llm_validation import fixture
else:
    from test_llm_validation import fixture


class FakeAdapter(BaseLLMAdapter):
    def __init__(self, output):
        super().__init__()
        self.output = output
        self.calls = []
        self.attempt = 1

    def generate(self, system_prompt, user_prompt, json_mode=False, response_schema=None,
                 *, phase="QUESTION_GENERATION", agent_role=None, strategy=None):
        self.calls.append((system_prompt, user_prompt, json_mode, response_schema, phase))
        if isinstance(self.output, Exception):
            raise self.output
        return LLMResponse(call_id=str(UUID(int=5)), model_name="fake", text=self.output,
                           input_tokens=80, output_tokens=900, latency_ms=21,
                           attempt=self.attempt)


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
        system, user, mode, schema, phase = self.adapter.calls[0]
        self.assertTrue(mode)
        self.assertIs(schema, SemanticAnalysis)
        self.assertEqual(phase, "ASSESSMENT_EVALUATION")
        self.assertIn("SemanticAnalysis", system)
        self.assertEqual(json.loads(user)["e1"], self.pkg.e1.model_dump(mode="json"))

    def test_success_metadata(self):
        r = self.analyze()
        self.assertEqual((r.metadata.call_id, r.metadata.model_name, r.metadata.input_tokens,
                          r.metadata.output_tokens, r.metadata.latency_ms),
                         (str(UUID(int=5)), "fake", 80, 900, 21))
        self.assertEqual((r.prompt_version, r.rubric_version), (PROMPT_VERSION, RUBRIC_VERSION))
        self.assertEqual(r.metadata.phase, "ASSESSMENT_EVALUATION")
        self.assertEqual(r.metadata.retry_count, 0)
        self.assertIsNone(r.metadata.provider)
        self.assertIsNone(r.metadata.total_tokens)

    def test_valid_unverified_is_not_scored(self):
        result = self.analyze()
        self.assertEqual(result.status, "incomplete")
        self.assertIsNone(result.mapping.preview)
        self.assertIn("semantics_unverified", result.mapping.blockers)

    def test_adapter_attempt_metadata_is_preserved(self):
        self.adapter.attempt = 3
        result = self.analyze()
        self.assertEqual(result.metadata.attempt, 3)
        self.assertEqual(result.metadata.retry_count, 2)
        self.assertEqual(len(self.adapter.calls), 1)

    def test_gemini_adapter_with_fake_client_records_assessment_phase(self):
        generate_content = Mock(return_value=SimpleNamespace(
            text=self.review.semantic_json,
            usage_metadata=SimpleNamespace(prompt_token_count=12, candidates_token_count=8),
        ))
        client = SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
        with patch("app.adapters.llm_adapter.load_ai_service_env"):
            adapter = GeminiAdapter(api_key="fake-test-key", model_name="fake-test-model",
                                    client_factory=lambda _: client)
        result = AssessmentService(adapter).analyze(self.pkg, catalog=self.cat,
                                                   reviewed=self.review, preview_v1=True)
        self.assertEqual(result.status, "preview")
        self.assertEqual(generate_content.call_count, 1)
        config = generate_content.call_args.kwargs["config"]
        self.assertEqual(config.response_mime_type, "application/json")
        self.assertIs(config.response_schema, SemanticAnalysis)
        self.assertEqual(len(adapter.technical_logger.records), 1)
        self.assertEqual(adapter.technical_logger.records[0].phase, "ASSESSMENT_EVALUATION")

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

    def test_missing_fields_and_invalid_enum_are_rejected(self):
        for change in ("missing", "enum", "type"):
            with self.subTest(change=change):
                payload = json.loads(self.review.semantic_json)
                if change == "missing":
                    del payload["session_id"]
                elif change == "enum":
                    payload["analysis_status"] = "approved"
                else:
                    payload["observations"] = "not a list"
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

    def test_provider_errors_are_classified_without_service_retries(self):
        cases = (
            (LLMTimeoutError("timeout"), "adapter_timeout", "LLM_TIMEOUT"),
            (LLMTransientError("rate", error_code="LLM_RATE_LIMIT"),
             "adapter_rate_limit", "LLM_RATE_LIMIT"),
            (LLMTransientError("unavailable"), "adapter_unavailable", "LLM_TRANSIENT_ERROR"),
            (LLMAuthenticationError("auth"), "adapter_auth_error", "LLM_AUTH_ERROR"),
            (LLMConfigurationError("config"), "adapter_configuration_error", "LLM_CONFIG_ERROR"),
        )
        for error, status, code in cases:
            with self.subTest(code=code):
                self.adapter.output = error
                self.adapter.calls.clear()
                result = self.analyze()
                self.assertEqual((result.status, result.error_code), (status, code))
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
