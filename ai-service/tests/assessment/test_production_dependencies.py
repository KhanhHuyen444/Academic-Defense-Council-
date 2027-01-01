"""Real FastAPI dependencies with synthetic readers and offline Gemini transport."""
import os
import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.adapters.llm_adapter import GeminiAdapter
from app.assessment.dependencies import (
    EvidenceProjection, ProjectedEvidenceSource, get_assessment_service, install_assessment_sources,
)
from app.assessment.evidence import TranscriptEvidence
from app.assessment.prompts import PROMPT_VERSION, RUBRIC_VERSION
if __package__:
    from .test_request_mapping import example
else:
    from test_request_mapping import example


class ProductionDependenciesTests(unittest.TestCase):
    def setUp(self):
        self.req, original = example()
        self.req.transcript[0].turn_index = 1
        self.ids = ((1, UUID(int=11)), (2, UUID(int=12)))
        session = original.session.model_copy(update={
            "turn_ids": self.ids, "transcript": TranscriptEvidence.from_request(self.req)})
        actions = (original.actions[0].model_copy(update={"turn_index": 1}), original.actions[1])
        source = original.sources[0].model_copy(update={"turn_indices": (2,)})
        self.inputs = replace(original, reviewed=None, session=session, actions=actions,
                              sources=(source,), catalog_version=original.catalog.version,
                              catalog_locked_before_session=True)
        self.chunk = source.chunk_id
        self.snapshot = EvidenceProjection(self.inputs, "v1", ((self.chunk, "v1"),),
                                           ((UUID(int=12), self.chunk),))
        self.reader = Mock()
        self.reader.read.return_value = self.snapshot
        self.publisher = Mock()
        self.publisher.load_approval.return_value = None
        self.assertFalse(app.dependency_overrides)
        for name in ("assessment_evidence", "assessment_preview", "assessment_publication"):
            if hasattr(app.state, name):
                self.addCleanup(setattr, app.state, name, getattr(app.state, name))
            else:
                self.addCleanup(delattr, app.state, name)
        install_assessment_sources(app, self.reader, self.publisher, preview_v1=True)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.reply = SimpleNamespace(text=original.reviewed.semantic_json,
            usage_metadata=SimpleNamespace(prompt_token_count=12, candidates_token_count=8,
                                           total_token_count=20))
        self.generate = Mock(return_value=self.reply)
        for binding in (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model",
                       LLM_API_KEY="fixture-private-key"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(GeminiAdapter, "_build_client", return_value=SimpleNamespace(
                models=SimpleNamespace(generate_content=self.generate))),
        ):
            binding.start()
            self.addCleanup(binding.stop)

    def withheld(self):
        response = self.client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.text, "Internal Server Error")
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_factory_and_publication_unavailable(self):
        service = get_assessment_service(ProjectedEvidenceSource(self.reader))
        self.assertIsInstance(service.adapter, GeminiAdapter)
        self.assertEqual(service.adapter.model_name, "fixture-model")
        self.withheld()
        scope = dict(session_id=self.req.session_id, thesis_id=self.req.thesis_id)
        self.reader.read.assert_called_once_with(**scope)
        self.generate.assert_called_once()
        self.publisher.load_approval.assert_called_once_with(**scope)

    def test_publication_failure_is_sanitized(self):
        self.publisher.load_approval.side_effect = RuntimeError("sensitive approval")
        with self.assertLogs("app.assessment.router", level="ERROR") as captured:
            self.withheld()
        self.assertIn("publication_source_error", str(captured.output))
        self.assertNotIn("sensitive approval", str(captured.output))

    def test_missing_configuration(self):
        for key in ("LLM_MODEL", "LLM_API_KEY", "LLM_PROVIDER"):
            with patch.dict(os.environ, {key: ""}):
                self.withheld()
        self.generate.assert_not_called()

    def test_scope_and_version(self):
        for snapshot in (
            replace(self.snapshot, document_version="v2"),
            replace(self.snapshot, chunk_versions=()),
            replace(self.snapshot, citations=((UUID(int=11), self.chunk),)),
            replace(self.snapshot, citations=()),
            replace(self.snapshot, citations=self.snapshot.citations * 2),
        ):
            self.reader.read.return_value = snapshot
            self.withheld()
        self.generate.assert_not_called()

    def test_session_integrity(self):
        session = self.inputs.session
        for changes in (dict(status="ACTIVE"), dict(ended_at=None), dict(turn_ids=None),
                        dict(pending_turn_indices=(2,)), dict(turn_ids=self.ids[:1]),
                        dict(transcript=session.transcript.model_copy(update={"session_id": UUID(int=4)}))):
            data = replace(self.inputs, session=session.model_copy(update=changes))
            self.reader.read.return_value = replace(self.snapshot, inputs=data)
            self.withheld()
        self.generate.assert_not_called()

    def test_foreign_chunk(self):
        chunk = self.inputs.chunks[0].model_copy(update={"thesis_id": UUID(int=44)})
        self.reader.read.return_value = replace(self.snapshot, inputs=replace(self.inputs, chunks=(chunk,)))
        self.withheld()
        self.generate.assert_not_called()

    def test_invalid_semantics_and_retry_metadata(self):
        self.reply.text = '{"score":99}'
        self.generate.side_effect = [RuntimeError("429 private-failure"), self.reply]
        with patch.object(GeminiAdapter, "_compute_delay", return_value=0), self.assertLogs(
                "ai_service.llm", level="INFO") as captured:
            self.withheld()
        self.publisher.load_approval.assert_not_called()
        calls = [row for row in captured.output if "llm_call " in row]
        self.assertEqual(len(calls), 2)
        for index, row in enumerate(calls):
            for value in (PROMPT_VERSION, RUBRIC_VERSION, "provider=gemini", "model=fixture-model",
                          f"retry_count={index}", f"attempt={index + 1}", "call_id=", "latency_ms="):
                self.assertIn(value, row)
        self.assertIn("LLM_RATE_LIMIT", calls[0])
        self.assertIn("total_tokens=20", calls[1])
        self.assertIn("assessment_validation", captured.output[-1])
        for private in ("fixture-private-key", "private-failure", self.req.transcript[0].answer):
            self.assertNotIn(private, str(captured.output))
