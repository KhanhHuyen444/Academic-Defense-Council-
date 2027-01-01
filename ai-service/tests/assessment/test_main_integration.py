"""HTTP integration against app.main. All evidence and model calls are fixtures."""
import json
import unittest
from dataclasses import replace
from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from app.main import app
from app.adapters.llm_adapter import LLMTimeoutError, LLMTransientError
from app.assessment.dependencies import (
    analyze_request, enable_preview, get_assessment_service, get_evidence_source,
    get_publication_source,
)
from app.assessment.llm_service import AssessmentService
from app.assessment.llm_service import AnalysisResult
from app.assessment.llm_mapping import MappingResult
from app.assessment.feedback import build_feedback
from app.assessment.publication import PublicationApproval
from app.assessment.schemas import AssessmentRequest

if __package__:
    from .test_llm_service import FakeAdapter
    from .test_request_mapping import Source, example
    from . import test_session_aggregation as session_tests
else:
    from test_llm_service import FakeAdapter
    from test_request_mapping import Source, example
    import test_session_aggregation as session_tests


class ApprovedFixture:
    def __init__(self, approval):
        self.approval = approval
        self.calls = []

    def load_approval(self, *, session_id, thesis_id):
        self.calls.append((session_id, thesis_id))
        return self.approval


class MainAssessmentTests(unittest.TestCase):
    def setUp(self):
        self.previous = app.dependency_overrides.copy()
        self.addCleanup(self.restore)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.request, inputs = example()
        self.inputs = replace(inputs, reviewed=None, catalog_version=inputs.catalog.version,
                              catalog_locked_before_session=True)
        self.source = Source(self.inputs)
        self.adapter = FakeAdapter(inputs.reviewed.semantic_json)
        self.service = AssessmentService(self.adapter)
        app.dependency_overrides.update({
            get_evidence_source: lambda: self.source,
            get_assessment_service: lambda: self.service,
            enable_preview: lambda: True,
            get_publication_source: lambda: None,
        })

    def restore(self):
        app.dependency_overrides.clear()
        app.dependency_overrides.update(self.previous)

    def post(self, body=None):
        return self.client.post("/assessment/evaluate",
            json=self.request.model_dump(mode="json") if body is None else body)

    def approval(self):
        # Separate fixture computation represents a previously approved record.
        result = analyze_request(self.request, self.source, self.service, preview=True, independent=True)
        self.assertEqual(result.status, "independent_preview")
        self.adapter.calls.clear()
        self.source.calls.clear()
        return PublicationApproval(self.request.session_id, self.request.thesis_id,
            self.request.model_dump_json(), result.feedback.model_dump_json(), "fixture-approval")

    def test_openapi_registered_once(self):
        # FastAPI versions may retain included routers as nested entries.
        def flatten(routes):
            for route in routes:
                nested = getattr(route, "original_router", None)
                if nested is None:
                    yield route
                else:
                    yield from flatten(nested.routes)
        routes = [r for r in flatten(app.routes) if getattr(r, "path", None) == "/assessment/evaluate"]
        self.assertEqual(len(routes), 1)
        doc = self.client.get("/openapi.json").json()
        operation = doc["paths"]["/assessment/evaluate"]["post"]
        for spec, name in ((operation["requestBody"], "AssessmentRequest"),
                           (operation["responses"]["200"], "AssessmentResponse")):
            self.assertEqual(spec["content"]["application/json"]["schema"]["$ref"],
                             "#/components/schemas/" + name)
        self.assertEqual(self.client.get("/docs").status_code, 200)

    def test_approved_fixture_maps_real_scoring(self):
        approval = ApprovedFixture(self.approval())
        app.dependency_overrides[get_publication_source] = lambda: approval
        response = self.post()
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(set(data), {"session_id", "scorer_type", "dimensions", "overall_feedback"})
        self.assertEqual(data["scorer_type"], "AI_PRE_HITL")
        self.assertEqual(set(data["dimensions"]), {"D1", "D2", "D3", "D4", "D5"})
        self.assertEqual(data["dimensions"]["D1"]["score"], 4)
        self.assertEqual(data["dimensions"]["D3"]["score"], "NE-O")
        self.assertEqual(len(self.adapter.calls), 1)
        self.assertEqual(approval.calls, [(self.request.session_id, self.request.thesis_id)])

    def test_no_approval_and_mismatched_approval_withheld(self):
        approval = self.approval()
        for record in (None, replace(approval, thesis_id=UUID(int=99)),
                       replace(approval, request_json="different"),
                       replace(approval, feedback_json="different")):
            with self.subTest(record=record):
                source = ApprovedFixture(record)
                app.dependency_overrides[get_publication_source] = lambda: source
                self.assertEqual(self.post().status_code, 500)

    def test_ne_v_http_mapping_from_separate_scoring_fixture(self):
        # A separate scoring fixture exercises NE-V, which requires a catalog
        # that could not be established. It is not a production evidence source.
        case = session_tests.SessionTests()
        case.setUp()
        from app.assessment.indicators import INDICATORS
        case.note = case.note.model_copy(update={"indicators": tuple(INDICATORS)})
        case.pkg = case.pkg.model_copy(update={"e4": (case.note,)})
        rows = (case.make("D1", "NE-V"), *(case.make(d) for d in ("D2", "D3", "D4", "D5")))
        session = case.preview(rows)
        request = AssessmentRequest(session_id=session.session_id, thesis_id=session.thesis_id,
                                   transcript=[t.model_dump() for t in session.package.e1.turns])
        feedback = build_feedback(session)
        self.assertEqual(feedback.dimensions.D1.score, "NE-V")
        result = AnalysisResult("independent_preview", mapping=MappingResult(
            "{}", (), preview=session, mode="independent"), feedback=feedback)
        approval = ApprovedFixture(PublicationApproval(request.session_id, request.thesis_id,
            request.model_dump_json(), feedback.model_dump_json(), "fixture-approval"))
        app.dependency_overrides[get_publication_source] = lambda: approval
        with patch("app.assessment.router.analyze_request", return_value=result):
            response = self.post(request.model_dump(mode="json"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["dimensions"]["D1"]["score"], "NE-V")

    def test_production_defaults_are_unconfigured(self):
        app.dependency_overrides.clear()
        response = self.post()
        self.assertEqual(response.status_code, 500)
        self.assertFalse(self.adapter.calls)

    def test_request_validation_before_model(self):
        original = self.request.model_dump(mode="json")
        cases = [
            dict(original, session_id="invalid"),
            dict(original, thesis_id=str(UUID(int=0))),
            dict(original, transcript=[]),
            dict(original, transcript=[dict(original["transcript"][0], answer=None)]),
            dict(original, transcript=[original["transcript"][0]] * 2),
            dict(original, transcript=[dict(original["transcript"][0], agent_role="INVALID")]),
        ]
        cases.append({k: v for k, v in original.items() if k != "thesis_id"})
        for body in cases:
            with self.subTest(body=body):
                self.assertEqual(self.post(body).status_code, 422)
        self.assertFalse(self.adapter.calls)

    def test_incomplete_evidence_never_calls_model(self):
        session = self.inputs.session
        for inputs in (
            replace(self.inputs, session=session.model_copy(update={"status": "ACTIVE"})),
            replace(self.inputs, session=session.model_copy(update={"pending_turn_indices": (2,)})),
            replace(self.inputs, chunks=None),
            replace(self.inputs, chunks=(self.inputs.chunks[0].model_copy(update={"thesis_id": UUID(int=99)}),)),
            replace(self.inputs, catalog_version="other"),
        ):
            self.source.inputs = inputs
            self.assertEqual(self.post().status_code, 500)
        self.assertFalse(self.adapter.calls)

    def test_provider_and_semantic_failures(self):
        cases = (
            (LLMTimeoutError("fixture"), 500),
            (LLMTransientError("fixture", error_code="LLM_RATE_LIMIT"), 429),
            ("{", 500),
            ("{}", 500),
            (json.dumps({"score": 9}), 500),
        )
        for output, expected_status in cases:
            self.adapter.output = output
            self.assertEqual(self.post().status_code, expected_status)
        self.assertEqual(len(self.adapter.calls), 5)

    def test_invalid_citation_and_changed_transcript_withheld(self):
        payload = json.loads(self.adapter.output)
        payload["observations"][0]["chunk_ids"] = [str(UUID(int=99))]
        self.adapter.output = json.dumps(payload)
        self.assertEqual(self.post().status_code, 500)
        self.assertEqual(len(self.adapter.calls), 1)
        self.adapter.calls.clear()
        body = self.request.model_dump(mode="json")
        body["transcript"][0]["answer"] = "Changed fixture answer"
        self.assertEqual(self.post(body).status_code, 500)
        self.assertFalse(self.adapter.calls)

    def test_distinct_sessions_do_not_share_evidence(self):
        body = self.request.model_dump(mode="json")
        body["session_id"] = str(UUID(int=99))
        self.assertEqual(self.post(body).status_code, 500)
        self.assertEqual(self.post().status_code, 500)
        self.assertEqual(len(self.adapter.calls), 1)

    def test_two_valid_sessions_keep_separate_scoring(self):
        second_id = UUID(int=99)
        first_id = self.request.session_id
        transcript = self.inputs.session.transcript.model_copy(update={"session_id": second_id})
        second = replace(self.inputs,
            actions=tuple(a.model_copy(update={"session_id": second_id}) for a in self.inputs.actions),
            sources=tuple(c.model_copy(update={"session_id": second_id}) for c in self.inputs.sources),
            catalog=self.inputs.catalog.model_copy(update={"session_id": second_id}),
            session=self.inputs.session.model_copy(update={"transcript": transcript}))

        class ScopedSource:
            def load(_, *, session_id, thesis_id):
                return {first_id: self.inputs, second_id: second}[session_id]

        class ScopedAdapter(FakeAdapter):
            def generate(adapter, system_prompt, user_prompt, **kwargs):
                session_id = json.loads(user_prompt)["session_id"]
                payload = json.loads(self.adapter.output)
                payload["session_id"] = session_id
                local = FakeAdapter(json.dumps(payload))
                response = local.generate(system_prompt, user_prompt, **kwargs)
                adapter.calls.extend(local.calls)
                return response

        seen = []
        class Recording(AssessmentService):
            def analyze(service, package, **kwargs):
                result = super().analyze(package, **kwargs)
                seen.append((package.session_id, result.feedback.session_id))
                return result

        adapter = ScopedAdapter(self.adapter.output)
        self.source = ScopedSource()
        self.service = Recording(adapter)
        self.assertEqual(self.post().status_code, 500)
        body = self.request.model_dump(mode="json")
        body["session_id"] = str(second_id)
        self.assertEqual(self.post(body).status_code, 500)
        self.assertEqual(seen, [(first_id, first_id), (second_id, second_id)])
        self.assertEqual(len(adapter.calls), 2)
