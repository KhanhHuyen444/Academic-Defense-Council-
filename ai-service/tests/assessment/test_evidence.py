import json
import unittest

from pydantic import TypeAdapter, ValidationError

from app.assessment.annotations import ContributionAnnotation, IndicatorEvidence
from app.assessment.evidence import AIActionEvidence, EvidencePackage, ThesisEvidence, TranscriptEvidence
from app.assessment.schemas import AssessmentRequest, AssessmentResponse, DimensionEvaluation


SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")
CHUNK = "30000000-0000-4000-8000-000000000003"
BODY = dict(**SCOPE, transcript=[
    dict(turn_index=7, agent_role="CRITICAL_REVIEWER", question="Vì sao?", answer="Ừ. Đề tài 🌱\n "),
    dict(turn_index=19, agent_role="METHOD_AGENT", question="Còn gì?", answer=""),
])


class CompatibilityTests(unittest.TestCase):
    def test_uuid_role_and_decoded_json_body(self):
        raw = json.dumps(BODY).encode()
        expected = AssessmentRequest.model_validate_json(raw)
        self.assertEqual(expected, AssessmentRequest.model_validate(BODY))
        adapter = TypeAdapter(AssessmentRequest)
        self.assertEqual(expected, adapter.validate_python(json.loads(raw)))
        self.assertEqual(expected.model_dump(mode="json"), BODY)

    def test_strict_decoded_types(self):
        for value in (True, 1.0, "1"):
            body = json.loads(json.dumps(BODY))
            body["transcript"][0]["turn_index"] = value
            with self.assertRaises(ValidationError):
                TypeAdapter(AssessmentRequest).validate_python(body)
            for change in (dict(score=value), dict(evidence_turns=[value])):
                data = dict(score=1, evidence_turns=[7], rationale="Lượt 7")
                data.update(change)
                with self.assertRaises(ValidationError):
                    TypeAdapter(DimensionEvaluation).validate_python(data)

    def test_public_fields_unchanged(self):
        self.assertEqual(set(AssessmentRequest.model_fields), set(BODY))
        self.assertEqual(set(AssessmentResponse.model_fields),
                         {"session_id", "scorer_type", "dimensions", "overall_feedback"})
        with self.assertRaises(ValidationError):
            AssessmentRequest.model_validate(dict(BODY, e2=[]))


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.request = AssessmentRequest.model_validate(BODY)
        self.e1 = TranscriptEvidence.from_request(self.request)
        self.action = AIActionEvidence(**SCOPE, turn_index=7, actions=("Chất vấn",))
        self.source = ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 3", page_number=4,
                                     turn_indices=(7,), indicators=("D1.1",))
        self.note = ContributionAnnotation(**SCOPE, turn_index=7, start=0, end=2, label="N4")
        self.obs = IndicatorEvidence(**SCOPE, indicator="D1.1", turn_indices=(7,), chunk_ids=(CHUNK,))

    def package(self, **layers):
        return EvidencePackage(**SCOPE, e1=self.e1, **layers)

    def test_e1_preserves_pairs_and_empty_answer(self):
        self.assertEqual([t.model_dump() for t in self.e1.turns], BODY["transcript"])
        self.assertEqual(self.e1.get_turn(19).answer, "")
        self.assertEqual(self.e1.session_id, self.request.session_id)
        self.assertEqual(self.e1.thesis_id, self.request.thesis_id)
        self.assertNotIn("turn_id", self.e1.get_turn(7).model_dump())

    def test_e1_is_independent_snapshot(self):
        self.request.transcript[0].answer = "changed"
        self.assertEqual(self.e1.get_turn(7).answer, BODY["transcript"][0]["answer"])
        with self.assertRaises(ValidationError):
            self.e1.get_turn(7).answer = "changed"

    def test_nonconsecutive_lookup(self):
        for missing in (0, 1, 8, True, 7.0):
            with self.assertRaises(ValueError):
                self.e1.get_turn(missing)

    def test_missing_vs_explicitly_empty_layers(self):
        missing = self.package()
        empty = self.package(e2=(), e3=(), e4=(), e5=())
        for layer in ("e2", "e3", "e4", "e5"):
            self.assertIsNone(getattr(missing, layer))
            self.assertEqual(getattr(empty, layer), ())
        self.assertNotIn("score", missing.model_dump_json())
        self.assertNotIn("NE-", missing.model_dump_json())

    def test_e2_supplied_no_action(self):
        record = AIActionEvidence(**SCOPE, turn_index=19, actions=())
        self.assertEqual(self.package(e2=(record,)).e2[0].actions, ())

    def test_e2_vocabulary(self):
        actions = ("Câu hỏi mở", "Hỏi sâu", "Làm rõ", "Chất vấn",
                   "Chuyển vấn đề", "Cung cấp hoặc gợi ý nội dung")
        self.package(e2=(AIActionEvidence(**SCOPE, turn_index=7, actions=actions),))
        with self.assertRaises(ValidationError):
            AIActionEvidence(**SCOPE, turn_index=7, actions=("CRITICAL_REVIEWER",))

    def test_e2_missing_turn(self):
        with self.assertRaisesRegex(ValidationError, "Unknown E1"):
            self.package(e2=(AIActionEvidence(**SCOPE, turn_index=8, actions=()),))

    def test_partial_packages(self):
        self.assertIsNone(self.package(e2=(self.action,)).e3)
        self.assertIsNone(self.package(e3=(self.source,)).e2)

    def test_no_synthetic_chunk_or_page(self):
        source = ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 3")
        self.assertIsNone(source.page_number)
        for item in (dict(content="Mục 3"), dict(chunk_id=CHUNK)):
            with self.assertRaises(ValidationError):
                ThesisEvidence(**SCOPE, **item)

    def test_e3_invalid_turn_or_indicator(self):
        with self.assertRaises(ValidationError):
            self.package(e3=(ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 3", turn_indices=(8,)),))
        with self.assertRaises(ValidationError):
            ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 3", indicators=("D6.1",))

    def test_conflicting_chunks(self):
        other = ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 4", page_number=4)
        with self.assertRaisesRegex(ValidationError, "Conflicting E3"):
            self.package(e3=(self.source, other))

    def test_multiple_segments_and_unicode(self):
        new = ContributionAnnotation(**SCOPE, turn_index=7, start=3, end=11, label="N5",
                                     ai_turn_indices=(7,), indicators=("D5.1",))
        package = self.package(e4=(self.note, new))
        self.assertEqual(package.e1.get_turn(7).answer[new.start:new.end], "Đề tài 🌱")

    def test_invalid_segment_references(self):
        for change in (dict(turn_index=8), dict(turn_index=19), dict(end=100), dict(ai_turn_indices=(8,))):
            with self.subTest(change=change), self.assertRaises(ValidationError):
                self.package(e4=(ContributionAnnotation(**{**self.note.model_dump(), **change}),))

    def test_e5_dangling_references(self):
        with self.assertRaisesRegex(ValidationError, "Unknown E3"):
            self.package(e5=(self.obs,))
        with self.assertRaisesRegex(ValidationError, "Unknown E1"):
            self.package(e5=(IndicatorEvidence(**SCOPE, indicator="D2.1", turn_indices=(8,)),))

    def test_unique_records(self):
        for layer, item in (("e2", self.action), ("e5", self.obs)):
            with self.assertRaises(ValidationError):
                self.package(e3=(self.source,), **{layer: (item, item)})

    def test_mixed_session_or_thesis_in_any_layer(self):
        package = self.package(e2=(self.action,), e3=(self.source,), e4=(self.note,), e5=(self.obs,))
        for key in ("session_id", "thesis_id"):
            for layer in ("e1", "e2", "e3", "e4", "e5"):
                data = package.model_dump()
                record = data[layer] if layer == "e1" else data[layer][0]
                record[key] = CHUNK
                with self.subTest(key=key, layer=layer), self.assertRaisesRegex(ValidationError, "mismatch"):
                    EvidencePackage.model_validate(data)

    def test_complete_package_json_round_trip(self):
        package = self.package(e2=(self.action,), e3=(self.source,), e4=(self.note,), e5=(self.obs,))
        self.assertEqual(EvidencePackage.model_validate_json(package.model_dump_json()), package)
        self.assertIsNone(package.e5[0].status)
        self.assertEqual(self.request.model_dump(mode="json"), BODY)
