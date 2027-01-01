"""Tests for PostgresProjectionReader and Option A direct AI_PRE_HITL runtime wiring."""
from __future__ import annotations

import os
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.adapters.llm_adapter import GeminiAdapter, LLMTransientError
from app.assessment.dependencies import (
    ProjectedEvidenceSource,
    install_assessment_sources,
)
from app.assessment.postgres_reader import PostgresProjectionReader
from app.assessment.publication import map_direct_response
from app.main import app

if __package__:
    from .test_request_mapping import example
else:
    from test_request_mapping import example


class _FakeCursor:
    def __init__(self, responses):
        self._responses = list(responses)
        self.queries = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=None):
        self.queries.append((sql, params))
        self._current = self._responses.pop(0)

    def fetchone(self):
        return self._current

    def fetchall(self):
        return self._current


class _FakeConn:
    def __init__(self, cursor):
        self._cursor = cursor

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def cursor(self):
        return self._cursor


class PostgresRuntimeAssessmentTests(unittest.TestCase):
    def setUp(self):
        self.req, self.orig_inputs = example()
        self.req.transcript[0].turn_index = 1
        self.session_id = self.req.session_id
        self.thesis_id = self.req.thesis_id
        self.chunk = self.orig_inputs.sources[0]
        self.turn1_id = UUID(int=101)
        self.turn2_id = UUID(int=102)
        self.turn3_id = UUID(int=103)
        self.turn4_id = UUID(int=104)
        self.ended_at = datetime(2026, 12, 30, 10, 0, tzinfo=timezone.utc)
        self.doc_created = datetime(2026, 12, 29, 8, 0, tzinfo=timezone.utc)
        self.semantic_json = self.orig_inputs.reviewed.semantic_json

        # Preserve app.state across tests
        self._saved_state = {}
        for attr in (
            "assessment_evidence",
            "assessment_publication",
            "assessment_preview",
            "assessment_direct_pre_hitl",
        ):
            if hasattr(app.state, attr):
                self._saved_state[attr] = (True, getattr(app.state, attr))
            else:
                self._saved_state[attr] = (False, None)
        self.addCleanup(self._restore_app_state)
        self.assertFalse(app.dependency_overrides)

    def _restore_app_state(self):
        for attr, (existed, val) in self._saved_state.items():
            if existed:
                setattr(app.state, attr, val)
            elif hasattr(app.state, attr):
                delattr(app.state, attr)

    def _verified_shared_state(self):
        return {
            "schema_version": 1,
            "catalog": {
                "version": "catalog-session-v1",
                "thesis_id": str(self.thesis_id),
                "elements": list(self.orig_inputs.catalog.elements),
            },
        }

    def _build_cursor(
        self,
        *,
        found: bool = True,
        cited: bool = True,
        shared_state: object = "DEFAULT",
        custom_citations: list | None = None,
        chunk_rows: list | None = None,
    ):
        if not found:
            return _FakeCursor([None])
        domain_ctx = {
            "key_objectives": list(self.orig_inputs.catalog.elements),
        }
        resolved_shared_state = self._verified_shared_state() if shared_state == "DEFAULT" else shared_state
        session_row = (
            str(self.session_id),
            str(self.thesis_id),
            "COMPLETED",
            self.ended_at,
            resolved_shared_state,
            domain_ctx,
            self.doc_created,
        )
        t1, t2 = self.req.transcript[0], self.req.transcript[1]
        if custom_citations is not None:
            t2_citations = custom_citations
        elif cited:
            t2_citations = [
                {
                    "chunk_id": str(self.chunk.chunk_id),
                    "page_number": self.chunk.page_number,
                    "snippet": self.chunk.content[:24],
                }
            ]
        else:
            t2_citations = []

        turn_rows = [
            (str(self.turn1_id), 1, t1.agent_role, "OPENING", t1.question, t1.answer, []),
            (str(self.turn2_id), 2, t2.agent_role, "PROBE", t2.question, t2.answer, t2_citations),
            # Unanswered turn (NULL) and whitespace-only turn MUST be excluded
            (str(self.turn3_id), 3, "CRITICAL_REVIEWER", "CLARIFY", "Q3?", None, []),
            (str(self.turn4_id), 4, "CRITICAL_REVIEWER", "MOVE_ON", "Q4?", "   \t\n ", []),
        ]
        resolved_chunks = (
            chunk_rows
            if chunk_rows is not None
            else [(str(self.chunk.chunk_id), self.chunk.page_number, self.chunk.content)]
        )
        return _FakeCursor([session_row, turn_rows, resolved_chunks])

    def test_postgres_reader_projects_answered_turns_and_excludes_null_or_whitespace(self):
        cursor = self._build_cursor(found=True, cited=True)
        reader = PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor))
        source = ProjectedEvidenceSource(reader)

        inputs = source.load(session_id=self.session_id, thesis_id=self.thesis_id)
        self.assertEqual([t.turn_index for t in inputs.session.transcript.turns], [1, 2])
        self.assertEqual(inputs.session.pending_turn_indices, ())
        self.assertEqual(len(inputs.actions), 2)
        self.assertEqual(inputs.catalog_locked_before_session, True)
        self.assertEqual(inputs.catalog_version, "catalog-session-v1")
        self.assertEqual(inputs.catalog.version, "catalog-session-v1")
        self.assertEqual(inputs.citation_links, ((2, self.chunk.chunk_id),))
        self.assertEqual(inputs.chunks[0].chunk_id, self.chunk.chunk_id)
        chunk_sql, chunk_params = cursor.queries[2]
        self.assertIn("chunk_id = ANY(%s::uuid[])", chunk_sql)
        self.assertEqual(chunk_params[1], [self.chunk.chunk_id])

    def test_postgres_reader_falls_back_to_thesis_chunks_when_no_citations(self):
        cursor = self._build_cursor(found=True, cited=False)
        reader = PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor))
        source = ProjectedEvidenceSource(reader)

        inputs = source.load(session_id=self.session_id, thesis_id=self.thesis_id)
        self.assertEqual(len(inputs.chunks), 1)
        self.assertEqual(inputs.sources[0].turn_indices, ())
        self.assertEqual(inputs.citation_links, ())
        self.assertEqual(inputs.catalog.chunk_ids, (self.chunk.chunk_id,))

    def test_d6_1_rejects_invalid_or_missing_citations_without_fallback(self):
        # Missing cited chunk in DB -> MUST fail-closed (no fallback to LIMIT 4!)
        cursor_missing = self._build_cursor(found=True, cited=True, chunk_rows=[])
        with self.assertRaises(ValueError):
            PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor_missing)).read(
                session_id=self.session_id, thesis_id=self.thesis_id
            )
        # Only 3 queries (session, turns, cited chunks) — never a 4th fallback query
        self.assertEqual(len(cursor_missing.queries), 3)

        # Page number mismatch -> MUST reject
        cursor_bad_page = self._build_cursor(
            found=True,
            custom_citations=[
                {
                    "chunk_id": str(self.chunk.chunk_id),
                    "page_number": self.chunk.page_number + 99,
                    "snippet": self.chunk.content[:24],
                }
            ],
        )
        with self.assertRaises(ValueError):
            PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor_bad_page)).read(
                session_id=self.session_id, thesis_id=self.thesis_id
            )

        # Snippet not present in chunk content -> MUST reject
        cursor_bad_snippet = self._build_cursor(
            found=True,
            custom_citations=[
                {
                    "chunk_id": str(self.chunk.chunk_id),
                    "page_number": self.chunk.page_number,
                    "snippet": "FABRICATED_SNIPPET_NOT_IN_CHUNK",
                }
            ],
        )
        with self.assertRaises(ValueError):
            PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor_bad_snippet)).read(
                session_id=self.session_id, thesis_id=self.thesis_id
            )

        # Malformed citation missing required fields -> MUST reject
        cursor_malformed = self._build_cursor(
            found=True,
            custom_citations=[{"chunk_id": str(self.chunk.chunk_id)}],
        )
        with self.assertRaises(ValueError):
            PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor_malformed)).read(
                session_id=self.session_id, thesis_id=self.thesis_id
            )

    def test_d6_2_unverified_catalog_without_session_snapshot_blocks_official_output(self):
        # No catalog snapshot in shared_state -> catalog_locked_before_session must be False
        cursor = self._build_cursor(found=True, cited=True, shared_state=None)
        reader = PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor))
        projection = reader.read(session_id=self.session_id, thesis_id=self.thesis_id)
        self.assertIs(projection.inputs.catalog_locked_before_session, False)

        # And POST /assessment/evaluate must withhold (500) without calling LLM
        cursor_http = self._build_cursor(found=True, cited=True, shared_state={"schema_version": 1})
        reader_http = PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor_http))
        install_assessment_sources(app, reader_http, preview_v1=True, direct_pre_hitl=True)
        generate = Mock()
        with (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model", LLM_API_KEY="fixture-secret"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(
                GeminiAdapter,
                "_build_client",
                return_value=SimpleNamespace(models=SimpleNamespace(generate_content=generate)),
            ),
            TestClient(app) as client,
        ):
            res = client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))
        self.assertEqual(res.status_code, 500)
        generate.assert_not_called()

    def test_d6_3_rate_limit_returns_http_429_with_llm_rate_limit_code_without_secret(self):
        cursor = self._build_cursor(found=True, cited=True)
        reader = PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor))
        install_assessment_sources(app, reader, preview_v1=True, direct_pre_hitl=True)
        rate_limited = Mock(side_effect=LLMTransientError("SECRET_GEMINI_KEY_LEAK", error_code="LLM_RATE_LIMIT"))
        with (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model", LLM_API_KEY="fixture-secret"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(
                GeminiAdapter,
                "_build_client",
                return_value=SimpleNamespace(models=SimpleNamespace(generate_content=rate_limited)),
            ),
            TestClient(app) as client,
        ):
            res = client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))
        self.assertEqual(res.status_code, 429)
        self.assertEqual(res.headers["cache-control"], "no-store")
        body = res.json()
        self.assertEqual(body["error"]["code"], "LLM_RATE_LIMIT")
        self.assertNotIn("SECRET_GEMINI_KEY_LEAK", res.text)
        self.assertNotIn("fixture-secret", res.text)

    def test_evaluate_returns_200_matching_backend_d7_contract(self):
        cursor = self._build_cursor(found=True, cited=True)
        reader = PostgresProjectionReader(connect_fn=lambda: _FakeConn(cursor))
        install_assessment_sources(app, reader, preview_v1=True, direct_pre_hitl=True)

        reply = SimpleNamespace(
            text=self.semantic_json,
            usage_metadata=SimpleNamespace(prompt_token_count=12, candidates_token_count=8, total_token_count=20),
        )
        generate = Mock(return_value=reply)
        with (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model", LLM_API_KEY="fixture-secret"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(
                GeminiAdapter,
                "_build_client",
                return_value=SimpleNamespace(models=SimpleNamespace(generate_content=generate)),
            ),
            TestClient(app) as client,
        ):
            res = client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))

        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers["cache-control"], "no-store")
        body = res.json()
        self.assertEqual(set(body.keys()), {"session_id", "scorer_type", "dimensions", "overall_feedback"})
        self.assertEqual(body["session_id"], str(self.session_id))
        self.assertEqual(body["scorer_type"], "AI_PRE_HITL")
        self.assertIsInstance(body["overall_feedback"], str)
        self.assertEqual(set(body["dimensions"].keys()), {"D1", "D2", "D3", "D4", "D5"})
        for dim in body["dimensions"].values():
            self.assertEqual(set(dim.keys()), {"score", "evidence_turns", "rationale"})
            self.assertIn(dim["score"], (1, 2, 3, 4, "NE-O", "NE-V"))
            self.assertEqual(len(set(dim["evidence_turns"])), len(dim["evidence_turns"]))
            self.assertTrue(all(idx in (1, 2) for idx in dim["evidence_turns"]))
        generate.assert_called_once()

    def test_fail_closed_on_missing_session_llm_error_and_disabled_direct_mode(self):
        # 1. Missing session in DB -> 500, LLM not called
        missing_cursor = self._build_cursor(found=False)
        reader = PostgresProjectionReader(connect_fn=lambda: _FakeConn(missing_cursor))
        install_assessment_sources(app, reader, preview_v1=True, direct_pre_hitl=True)
        generate = Mock()
        with (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model", LLM_API_KEY="fixture-secret"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(
                GeminiAdapter,
                "_build_client",
                return_value=SimpleNamespace(models=SimpleNamespace(generate_content=generate)),
            ),
            TestClient(app) as client,
        ):
            r_missing = client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))
        self.assertEqual(r_missing.status_code, 500)
        self.assertEqual(r_missing.text, "Internal Server Error")
        generate.assert_not_called()

        # 2. LLM error with secret message -> 500, no secret/traceback leaked
        ok_cursor = self._build_cursor(found=True, cited=True)
        reader2 = PostgresProjectionReader(connect_fn=lambda: _FakeConn(ok_cursor))
        install_assessment_sources(app, reader2, preview_v1=True, direct_pre_hitl=True)
        failing_generate = Mock(side_effect=LLMTransientError("TOP_SECRET_API_KEY_LEAK"))
        with (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model", LLM_API_KEY="fixture-secret"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(
                GeminiAdapter,
                "_build_client",
                return_value=SimpleNamespace(models=SimpleNamespace(generate_content=failing_generate)),
            ),
            TestClient(app) as client,
        ):
            r_err = client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))
        self.assertEqual(r_err.status_code, 500)
        self.assertEqual(r_err.text, "Internal Server Error")
        self.assertNotIn("TOP_SECRET_API_KEY_LEAK", r_err.text)

        # 3. direct_pre_hitl=False with publication=None -> withheld 500
        ok_cursor3 = self._build_cursor(found=True, cited=True)
        reader3 = PostgresProjectionReader(connect_fn=lambda: _FakeConn(ok_cursor3))
        install_assessment_sources(app, reader3, preview_v1=True, direct_pre_hitl=False)
        reply = SimpleNamespace(
            text=self.semantic_json,
            usage_metadata=SimpleNamespace(prompt_token_count=12, candidates_token_count=8, total_token_count=20),
        )
        with (
            patch.dict(os.environ, LLM_PROVIDER="gemini", LLM_MODEL="fixture-model", LLM_API_KEY="fixture-secret"),
            patch("app.adapters.llm_adapter.load_ai_service_env"),
            patch.object(
                GeminiAdapter,
                "_build_client",
                return_value=SimpleNamespace(models=SimpleNamespace(generate_content=Mock(return_value=reply))),
            ),
            TestClient(app) as client,
        ):
            r_withheld = client.post("/assessment/evaluate", json=self.req.model_dump(mode="json"))
        self.assertEqual(r_withheld.status_code, 500)
        self.assertEqual(r_withheld.text, "Internal Server Error")

    def test_map_direct_response_rejects_invalid_or_incomplete_result(self):
        self.assertIsNone(map_direct_response(self.req, SimpleNamespace(status="error", mapping=None, feedback=None)))


if __name__ == "__main__":
    unittest.main()
