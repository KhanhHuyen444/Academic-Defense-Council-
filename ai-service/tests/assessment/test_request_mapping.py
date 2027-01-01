import unittest
from dataclasses import replace
from datetime import datetime, timezone
from uuid import UUID

from pydantic import ValidationError

from app.assessment.dependencies import analyze_request
from app.assessment.evidence import StoredChunk
from app.assessment.llm_service import AssessmentService
from app.assessment.request_mapping import BackendSession, EvidenceInputs, evidence_issues, request_package
from app.assessment.schemas import AssessmentRequest

if __package__:
    from .test_llm_validation import fixture
    from .test_llm_service import FakeAdapter
else:
    from test_llm_validation import fixture
    from test_llm_service import FakeAdapter


class Source:
    def __init__(self, inputs):
        self.inputs = inputs
        self.calls = []

    def load(self, *, session_id, thesis_id):
        self.calls.append((session_id, thesis_id))
        return self.inputs


def example():
    package, catalog, _, reviewed = fixture()
    request = AssessmentRequest(session_id=package.session_id, thesis_id=package.thesis_id,
                                transcript=[t.model_dump() for t in package.e1.turns])
    session = BackendSession(status="COMPLETED", ended_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
                             transcript=package.e1, pending_turn_indices=())
    chunks = tuple(StoredChunk(thesis_id=c.thesis_id, chunk_id=c.chunk_id,
                               page_number=c.page_number, content=c.content) for c in package.e3)
    return request, EvidenceInputs(package.e2, package.e3, catalog, reviewed, session, chunks)


class RequestMappingTests(unittest.TestCase):
    def setUp(self):
        self.req, self.inputs = example()

    def reviewed_fixture_for(self, inputs):
        package = request_package(self.req, inputs)
        return replace(inputs, reviewed=replace(inputs.reviewed, package=package))

    def test_preserves_transcript(self):
        self.req.transcript[0].answer = '  Tiếng Việt 😀\n'
        self.req.transcript[1].answer = ""
        before = self.req.model_dump_json()
        pkg = request_package(self.req, EvidenceInputs())
        self.assertEqual([t.model_dump() for t in pkg.e1.turns],
                         [t.model_dump() for t in self.req.transcript])
        self.assertEqual(before, self.req.model_dump_json())
        self.assertIsNone(pkg.e4)
        self.assertIsNone(pkg.e5)

    def test_missing_and_empty(self):
        absent = request_package(self.req, EvidenceInputs())
        empty = request_package(self.req, EvidenceInputs((), ()))
        self.assertEqual((absent.e2, absent.e3), (None, None))
        self.assertEqual((empty.e2, empty.e3), ((), ()))
        self.assertEqual(evidence_issues(absent, EvidenceInputs()),
                         ("missing_e2", "missing_e3", "missing_d1_catalog", "semantics_unverified",
                          "missing_backend_session"))

    def test_backend_completion_required_even_with_review(self):
        session = self.inputs.session
        adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
        for state in (None, session.model_copy(update={"status": "ACTIVE"}),
                      session.model_copy(update={"status": "FAILED_SYSTEM"}),
                      session.model_copy(update={"ended_at": None})):
            with self.subTest(state=state):
                result = analyze_request(self.req, Source(replace(self.inputs, session=state)),
                                         AssessmentService(adapter), preview=True)
                self.assertEqual(result.status, "missing_backend_session" if state is None
                                 else "backend_completion_unconfirmed")
                self.assertFalse(result.official_eligible)
        self.assertFalse(adapter.calls)

    def test_backend_binding_includes_scope_order_and_content(self):
        session = self.inputs.session
        transcript = session.transcript
        a, b = transcript.turns
        for change, expected in (
            (dict(session_id=UUID(int=99)), "session_mismatch"),
            (dict(thesis_id=UUID(int=99)), "thesis_mismatch"),
            (dict(turns=(a,)), "transcript_turns_mismatch"),
            (dict(turns=(b, a)), "transcript_order_mismatch"),
            (dict(turns=(a.model_copy(update={"answer": a.answer + " "}), b)),
             "transcript_content_mismatch"),
        ):
            with self.subTest(change=change):
                other = session.model_copy(update={"transcript": transcript.model_copy(update=change)})
                result = analyze_request(self.req, Source(replace(self.inputs, session=other)), None)
                self.assertEqual(result.status, expected)

    def test_backend_projection_is_frozen(self):
        with self.assertRaises(ValidationError):
            self.inputs.session.status = "ACTIVE"
        with self.assertRaises(ValidationError):
            self.inputs.session.transcript.turns[0].answer = "modified"

    def test_scoped_source(self):
        src = Source(self.inputs)
        result = analyze_request(self.req, src, None)
        self.assertEqual(result.status, "missing_service")
        self.assertEqual(src.calls, [(self.req.session_id, self.req.thesis_id)])

    def test_foreign_thesis_source(self):
        foreign = self.inputs.sources[0].model_copy(update={"thesis_id": UUID(int=99)})
        inputs = replace(self.inputs, sources=(foreign,))
        with self.assertRaises(ValidationError):
            request_package(self.req, inputs)
        self.assertEqual(analyze_request(self.req, Source(inputs), None).status, "chunk_thesis_mismatch")

    def test_review_and_catalog_binding(self):
        for change, status in (
            (dict(reviewed=None), "semantics_unverified"),
            (dict(catalog=None), "missing_d1_catalog"),
            (dict(actions=None), "missing_e2"),
            (dict(sources=None), "missing_e3"),
            (dict(sources=()), "invalid_catalog_source"),
            (dict(reviewed=replace(self.inputs.reviewed, transcript_complete=False)),
             "transcript_not_complete"),
        ):
            with self.subTest(status=status):
                result = analyze_request(self.req, Source(replace(self.inputs, **change)), None)
                self.assertEqual(result.status, status)
        self.req.transcript[0].answer = "changed"
        self.assertEqual(analyze_request(self.req, Source(self.inputs), None).status,
                         "review_scope_mismatch")

    def test_no_transcript_no_load(self):
        self.req.transcript.clear()
        src = Source(self.inputs)
        self.assertEqual(analyze_request(self.req, src, None).status, "missing_transcript")
        self.assertEqual(src.calls, [])

    def test_request_to_preview_only(self):
        adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
        service = AssessmentService(adapter)
        src = Source(self.inputs)
        default = analyze_request(self.req, src, service)
        self.assertIn("preview_disabled", default.mapping.blockers)
        result = analyze_request(self.req, src, service, preview=True)
        self.assertEqual(result.status, "preview")
        self.assertEqual(result.mapping.preview.counts, (3, 2, 0))
        self.assertFalse(result.official_eligible)
        self.assertFalse(result.mapping.preview.official_eligible)

    def test_source_error_is_sanitized(self):
        class Unavailable:
            def load(self, **kwargs):
                raise RuntimeError("sensitive source content")
        result = analyze_request(self.req, Unavailable(), None)
        self.assertEqual(result.status, "evidence_source_error")
        self.assertNotIn("sensitive", repr(result))
        self.assertIsNone(result.mapping)

    def test_no_call_without_independent_review(self):
        adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
        src = Source(replace(self.inputs, reviewed=None))
        result = analyze_request(self.req, src, AssessmentService(adapter), preview=True)
        self.assertEqual(result.status, "semantics_unverified")
        self.assertFalse(adapter.calls)

    def test_pending_and_unknown_pending_state_block_assessment(self):
        for pending, transcript, expected in (
            ((2,), None, "pending_turn"),
            (None, self.inputs.session.transcript, "pending_state_unconfirmed"),
        ):
            with self.subTest(expected=expected):
                session = self.inputs.session.model_copy(update={
                    "pending_turn_indices": pending, "transcript": transcript,
                })
                adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
                result = analyze_request(self.req, Source(replace(self.inputs, session=session)),
                                         AssessmentService(adapter))
                self.assertEqual(result.status, expected)
                self.assertFalse(adapter.calls)
                self.assertIsNone(result.mapping)

    def test_invalid_request_is_revalidated_before_loading(self):
        for field, value in (("session_id", UUID(int=0)), ("thesis_id", UUID(int=0))):
            with self.subTest(field=field):
                request = self.req.model_copy(update={field: value})
                source = Source(self.inputs)
                self.assertEqual(analyze_request(request, source, None).status, "invalid_request")
                self.assertFalse(source.calls)
        body = self.req.model_dump()
        body["transcript"][0]["answer"] = None
        with self.assertRaises(ValidationError):
            AssessmentRequest.model_validate(body)
        body = self.req.model_dump()
        body["transcript"][0]["agent_role"] = "UNKNOWN"
        with self.assertRaises(ValidationError):
            AssessmentRequest.model_validate(body)

    def test_chunk_source_and_citation_links_are_required(self):
        chunk = self.inputs.chunks[0]
        cited = self.inputs.sources[0].model_copy(update={"turn_indices": (2,)})
        cases = (
            (replace(self.inputs, chunks=None), "chunk_provenance_unverified"),
            (replace(self.inputs, chunks=(chunk.model_copy(update={"thesis_id": UUID(int=99)}),)),
             "chunk_thesis_mismatch"),
            (replace(self.inputs, chunks=(chunk.model_copy(update={"page_number": 2}),)),
             "chunk_content_mismatch"),
            (replace(self.inputs, sources=(cited,)), "citation_provenance_unverified"),
            (replace(self.inputs, sources=(cited,), citation_links=()), "citation_link_mismatch"),
        )
        for inputs, expected in cases:
            with self.subTest(expected=expected):
                inputs = self.reviewed_fixture_for(inputs)
                adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
                result = analyze_request(self.req, Source(inputs), AssessmentService(adapter))
                self.assertEqual(result.status, expected)
                self.assertFalse(adapter.calls)

    def test_linked_citation_and_turn_ids(self):
        chunk = self.inputs.chunks[0]
        cited = self.inputs.sources[0].model_copy(update={"turn_indices": (2,)})
        session = self.inputs.session.model_copy(update={
            "turn_ids": ((9, UUID(int=10)), (2, UUID(int=11))),
        })
        inputs = replace(self.inputs, session=session, sources=(cited,),
                         citation_links=((2, chunk.chunk_id),))
        inputs = self.reviewed_fixture_for(inputs)
        self.assertEqual(evidence_issues(request_package(self.req, inputs), inputs), ())
        bad = session.model_copy(update={"turn_ids": ((9, UUID(int=10)), (2, UUID(int=10)))})
        self.assertIn("invalid_turn_ids", evidence_issues(request_package(self.req, inputs),
                                                         replace(inputs, session=bad)))

    def test_incomplete_actions_and_review_order_block(self):
        for inputs, expected in (
            (replace(self.inputs, actions=self.inputs.actions[:1]), "incomplete_e2"),
            (replace(self.inputs, reviewed=replace(self.inputs.reviewed, turn_order=(2, 9))),
             "review_order_mismatch"),
            (replace(self.inputs, reviewed=replace(self.inputs.reviewed, semantic_json="{}")),
             "invalid_review_snapshot"),
        ):
            with self.subTest(expected=expected):
                adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
                result = analyze_request(self.req, Source(inputs), AssessmentService(adapter))
                self.assertEqual(result.status, expected)
                self.assertFalse(adapter.calls)

    def test_action_and_citation_turns_must_exist(self):
        action = self.inputs.actions[0].model_copy(update={"turn_index": 999})
        cited = self.inputs.sources[0].model_copy(update={"turn_indices": (999,)})
        for inputs, expected in (
            (replace(self.inputs, actions=(action,)), "e2_turn_mismatch"),
            (replace(self.inputs, sources=(cited,)), "citation_turn_mismatch"),
        ):
            with self.subTest(expected=expected):
                adapter = FakeAdapter(self.inputs.reviewed.semantic_json)
                result = analyze_request(self.req, Source(inputs), AssessmentService(adapter))
                self.assertEqual(result.status, expected)
                self.assertFalse(adapter.calls)

    def test_request_to_technical_failure(self):
        for output, expected in ((TimeoutError(), "adapter_timeout"), (RuntimeError(), "adapter_error"),
                                 ("{", "invalid_json"), ("{}", "invalid_schema")):
            with self.subTest(expected=expected):
                adapter = FakeAdapter(output)
                result = analyze_request(self.req, Source(self.inputs), AssessmentService(adapter))
                self.assertEqual(result.status, expected)
                self.assertIsNone(result.mapping)
                self.assertEqual(len(adapter.calls), 1)
