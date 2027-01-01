"""Real ASGI requests to an isolated app, never import app.main or initialize a provider."""
import asyncio
from dataclasses import replace
from importlib.util import find_spec
import json
import threading
import unittest
from uuid import UUID

from app.assessment.llm_service import AssessmentService

if __package__:
    from .test_llm_service import FakeAdapter
    from .test_request_mapping import Source, example
else:
    from test_llm_service import FakeAdapter
    from test_request_mapping import Source, example

HTTP_AVAILABLE = all(find_spec(name) for name in ("fastapi", "httpx", "starlette", "anyio"))
if HTTP_AVAILABLE:
    import httpx
    from fastapi import FastAPI
    from app.assessment.dependencies import (
        enable_preview, get_assessment_mode, get_assessment_service, get_evidence_source,
    )
    from app.assessment.router import router

URL = "/assessment/evaluate"


class RecordingService(AssessmentService):
    last = None
    thread = None

    def analyze(self, *args, **kwargs):
        self.thread = threading.get_ident()
        self.last = super().analyze(*args, **kwargs)
        return self.last


@unittest.skipUnless(HTTP_AVAILABLE, "Requires existing FastAPI, Starlette, anyio and httpx")
class RouterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.app = FastAPI(debug=True)
        self.app.include_router(router)
        request, self.inputs = example()
        self.body = request.model_dump(mode="json")
        self.adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
        self.service = RecordingService(self.adapter)
        self.source = Source(self.inputs)
        self.app.dependency_overrides.update({
            get_assessment_service: lambda: self.service,
            get_evidence_source: lambda: self.source,
            enable_preview: lambda: True,
            get_assessment_mode: lambda: "calibration",
        })
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),
                                        base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def post(self):
        return await self.client.post(URL, json=self.body)

    def withheld(self, response):
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.text, "Internal Server Error")

    async def test_client_cannot_attest_completion(self):
        self.body["session"] = self.inputs.session.model_dump(mode="json")
        response = await self.post()
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertFalse(self.adapter.calls)

    async def test_concurrent_and_repeated_previews_stay_private(self):
        before = self.inputs.session.model_dump_json()
        for response in await asyncio.gather(self.post(), self.post()):
            self.withheld(response)
        self.withheld(await self.post())
        self.assertEqual(self.service.last.status, "preview")
        self.assertEqual(before, self.inputs.session.model_dump_json())

    async def test_preview_is_never_published(self):
        self.withheld(await self.post())
        self.assertEqual(self.service.last.status, "preview")
        self.assertFalse(self.service.last.official_eligible)
        self.assertEqual(self.service.last.mapping.preview.counts, (3, 2, 0))
        self.assertEqual(len(self.adapter.calls), 1)
        self.assertNotEqual(self.service.thread, threading.get_ident())
        self.assertEqual(self.source.calls, [(UUID(int=1), UUID(int=2))])

    async def test_method_and_route(self):
        self.assertEqual((await self.client.get(URL)).status_code, 405)
        self.assertEqual((await self.client.post("/evaluate")).status_code, 404)
        self.assertFalse(self.adapter.calls)

    async def test_unconfigured_is_closed(self):
        self.app.dependency_overrides.clear()
        self.withheld(await self.post())
        self.assertFalse(self.adapter.calls)

    async def test_missing_or_extra_fields(self):
        original = self.body.copy()
        for name in ("session_id", "thesis_id", "transcript"):
            self.body = original.copy()
            del self.body[name]
            self.assertEqual((await self.post()).status_code, 422)
        self.body = dict(original, preview_v1=True)
        self.assertEqual((await self.post()).status_code, 422)
        self.body = original
        self.body["transcript"][0]["score"] = 4
        self.assertEqual((await self.post()).status_code, 422)
        self.assertFalse(self.adapter.calls)

    async def test_bad_uuids(self):
        for key in ("session_id", "thesis_id"):
            value = self.body[key]
            self.body[key] = "bad-id"
            self.assertEqual((await self.post()).status_code, 422)
            self.body[key] = value
        self.assertFalse(self.source.calls)

    async def test_agent_and_indices(self):
        turn = self.body["transcript"][0]
        for value in (True, 1.0, "1", self.body["transcript"][1]["turn_index"]):
            turn["turn_index"] = value
            self.assertEqual((await self.post()).status_code, 422)
        turn.update(turn_index=9, agent_role="INVALID")
        self.assertEqual((await self.post()).status_code, 422)
        self.assertFalse(self.source.calls)

    async def test_empty_transcript(self):
        self.body["transcript"] = []
        self.assertEqual((await self.post()).status_code, 422)
        self.assertFalse(self.source.calls)

    async def test_request_body_never_echoed(self):
        self.body["transcript"].append(dict(self.body["transcript"][0], answer="sensitive thesis"))
        r = await self.post()
        self.assertEqual(r.status_code, 422)
        self.assertNotIn("sensitive thesis", r.text)
        self.assertEqual(r.json()["detail"][0]["loc"], ["body"])
        r = await self.client.post(URL, content='{"sensitive thesis":',
                                   headers={"content-type": "application/json"})
        self.assertEqual(r.status_code, 422)
        self.assertNotIn("sensitive", r.text)

    async def test_missing_evidence(self):
        for key in ("actions", "sources", "catalog", "reviewed"):
            self.source.inputs = replace(self.inputs, **{key: None})
            self.withheld(await self.post())
        self.assertFalse(self.adapter.calls)

    async def test_mismatched_review(self):
        self.body["transcript"][0]["answer"] = "changed"
        self.withheld(await self.post())
        self.assertFalse(self.adapter.calls)

    async def test_unverified_proposal(self):
        data = json.loads(self.adapter.output)
        data["findings"][0]["reason"] = "changed"
        self.adapter.output = json.dumps(data)
        self.withheld(await self.post())
        self.assertEqual(self.service.last.status, "incomplete")
        self.assertIn("semantics_unverified", self.service.last.mapping.blockers)

    async def test_provider_failures(self):
        for output, state in ((RuntimeError("secret"), "adapter_error"),
                              (TimeoutError("secret"), "adapter_timeout"),
                              ("", "empty_response"), ("{", "invalid_json"), ("{}", "invalid_schema")):
            with self.subTest(state=state):
                self.adapter.output = output
                self.withheld(await self.post())
                self.assertEqual(self.service.last.status, state)
                self.assertIsNone(self.service.last.mapping)

    async def test_dangling_reference(self):
        data = json.loads(self.adapter.output)
        data["observations"][0]["turn_indices"].append(500)
        self.adapter.output = json.dumps(data)
        self.withheld(await self.post())
        self.assertEqual(self.service.last.status, "reference_error")

    async def test_dependency_exception_redacted(self):
        def broken():
            raise RuntimeError("secret")
        self.app.dependency_overrides[get_evidence_source] = broken
        self.withheld(await self.post())
        self.assertFalse(self.adapter.calls)

    async def test_openapi(self):
        doc = (await self.client.get("/openapi.json")).json()
        self.assertEqual(set(doc["paths"][URL]), {"post"})
        post = doc["paths"][URL]["post"]
        self.assertFalse(post.get("parameters"))
        for spec, name in ((post["requestBody"], "AssessmentRequest"),
                           (post["responses"]["200"], "AssessmentResponse")):
            self.assertEqual(spec["content"]["application/json"]["schema"]["$ref"],
                             "#/components/schemas/" + name)
        schemas = doc["components"]["schemas"]
        for model, fields in (
            ("AssessmentRequest", "session_id thesis_id transcript"),
            ("TranscriptTurn", "turn_index agent_role question answer"),
            ("AssessmentResponse", "session_id scorer_type dimensions overall_feedback"),
            ("Dimensions", "D1 D2 D3 D4 D5"),
            ("DimensionEvaluation", "score evidence_turns rationale"),
        ):
            self.assertEqual(set(schemas[model]["properties"]), set(fields.split()))
