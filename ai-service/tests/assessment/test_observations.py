import unittest

from pydantic import ValidationError

from app.assessment.annotations import ContributionAnnotation
from app.assessment.evidence import AIActionEvidence, EvidencePackage, ThesisEvidence, TranscriptEvidence
from app.assessment.observations import IndicatorObservation, ObservationSet, TextSpan
from app.assessment.schemas import AssessmentRequest, AssessmentResponse


SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")
CHUNK = "30000000-0000-4000-8000-000000000003"


class ObservationTests(unittest.TestCase):
    def setUp(self):
        self.request = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=i, agent_role="METHOD_AGENT", question="Vì sao?", answer=text)
            for i, text in [(80, "Đề tài 🌱"), (9, "Vâng"), (12, "")]
        ])
        self.e1 = TranscriptEvidence.from_request(self.request)
        self.note = ContributionAnnotation(**SCOPE, turn_index=80, start=0, end=2, label="N2")
        self.package = EvidencePackage(
            **SCOPE, e1=self.e1,
            e2=(AIActionEvidence(**SCOPE, turn_index=80, actions=("Hỏi sâu",)),),
            e3=(ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 1"),),
            e4=(self.note,),
        )
        self.span = TextSpan(turn_index=80, field="answer", start=0, end=2, references_e4=True)

    def item(self, **changes):
        data = dict(**SCOPE, instance_key="a", indicator="D1.1", turn_indices=(80,))
        return IndicatorObservation(**{**data, **changes})

    def group(self, *items):
        return ObservationSet(package=self.package, indicator="D1.1", instances=items)

    def test_valid_links_and_roundtrip(self):
        item = self.item(action_turns=(80,), spans=(self.span,), chunk_ids=(CHUNK,),
                         status="E5.4", rationale="Đối chiếu mục 1")
        group = self.group(item)
        self.assertEqual(ObservationSet.model_validate_json(group.model_dump_json()), group)

    def test_unknown_indicator(self):
        with self.assertRaises(ValidationError):
            self.item(indicator="D6.1")

    def test_wrong_indicator_for_group(self):
        with self.assertRaisesRegex(ValidationError, "indicator mismatch"):
            self.group(self.item(indicator="D1.2"))

    def test_wrong_session(self):
        with self.assertRaisesRegex(ValidationError, "session_id"):
            self.group(self.item(session_id=CHUNK))

    def test_wrong_thesis(self):
        with self.assertRaisesRegex(ValidationError, "thesis_id"):
            self.group(self.item(thesis_id=CHUNK))

    def test_turn_must_exist(self):
        with self.assertRaisesRegex(ValidationError, "Unknown E1"):
            self.group(self.item(turn_indices=(99,)))

    def test_missing_action(self):
        with self.assertRaisesRegex(ValidationError, "Missing E2"):
            self.group(self.item(turn_indices=(9,), action_turns=(9,)))

    def test_missing_source(self):
        with self.assertRaisesRegex(ValidationError, "Missing E3"):
            self.group(self.item(chunk_ids=(SCOPE["thesis_id"],)))

    def test_missing_annotation(self):
        span = TextSpan(turn_index=80, field="answer", start=1, end=2, references_e4=True)
        with self.assertRaisesRegex(ValidationError, "Missing E4"):
            self.group(self.item(spans=(span,)))

    def test_multiturn_instance(self):
        span = TextSpan(turn_index=9, field="question", start=0, end=2)
        group = self.group(self.item(turn_indices=(80, 9), spans=(self.span, span)))
        self.assertEqual(len(group.instances), 1)

    def test_span_and_action_must_belong_to_instance(self):
        for change in (dict(spans=(self.span,)), dict(action_turns=(80,))):
            with self.assertRaises(ValidationError):
                self.item(turn_indices=(9,), **change)

    def test_span_bounds_and_source(self):
        for start, end in ((-1, 2), (2, 2), (3, 1), (0, 9)):
            with self.assertRaises(ValidationError):
                span = TextSpan(turn_index=80, field="answer", start=start, end=end)
                self.group(self.item(spans=(span,)))
        with self.assertRaises(ValidationError):
            TextSpan(turn_index=80, field="question", start=0, end=1, references_e4=True)

    def test_empty_answer_does_not_set_status_or_create_text(self):
        item = self.item(turn_indices=(12,))
        self.assertIsNone(self.group(item).instances[0].status)
        self.assertEqual((item.spans, item.chunk_ids, item.action_turns), ((), (), ()))

    def test_e52_scope_and_unknown_status(self):
        for code in ("D1.1", "D3.4", "D5.4"):
            self.assertEqual(self.item(indicator=code, status="E5.2").status, "E5.2")
        with self.assertRaises(ValidationError):
            self.item(indicator="D1.2", status="E5.2")
        with self.assertRaises(ValidationError):
            self.item(status="E5.5")

    def test_duplicate_key_rejected_even_if_status_differs(self):
        for status in (None, "E5.4"):
            with self.assertRaisesRegex(ValidationError, "Duplicate instance_key"):
                self.group(self.item(), self.item(status=status))

    def test_reused_segment_is_reported_not_merged(self):
        group = self.group(*(self.item(instance_key=k, spans=(self.span,), chunk_ids=(CHUNK,))
                             for k in ("a", "b")))
        self.assertEqual(len(group.instances), 2)
        self.assertIn("Shared span", " ".join(group.review_notes()))

    def test_partial_overlap_is_advisory(self):
        other = ContributionAnnotation(**SCOPE, turn_index=80, start=1, end=4, label="N5")
        package = EvidencePackage(**SCOPE, e1=self.e1, e4=(self.note, other))
        group = ObservationSet(package=package, indicator="D1.1")
        self.assertIn("Overlapping", " ".join(group.review_notes()))
        self.assertEqual(package.e4, (self.note, other))

    def test_other_source_and_annotation_links_require_review_only(self):
        source = ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="Mục 1",
                                indicators=("D3.4",), turn_indices=(9,))
        note = ContributionAnnotation(**SCOPE, turn_index=80, start=0, end=2,
                                      label="N2", indicators=("D2.1",))
        package = EvidencePackage(**SCOPE, e1=self.e1, e3=(source,), e4=(note,))
        item = self.item(spans=(self.span,), chunk_ids=(CHUNK,))
        group = ObservationSet(package=package, indicator="D1.1", instances=(item,))
        self.assertEqual(len(group.review_notes()), 3)
        self.assertIsNone(group.instances[0].status)

    def test_order_advisory_uses_sequence_not_index_magnitude(self):
        for student, ai, warning in ((80, 9, True), (9, 80, False), (9, 9, False)):
            note = ContributionAnnotation(**SCOPE, turn_index=student, ai_turn_indices=(ai,),
                                          label="N3", start=0, end=1)
            package = EvidencePackage(**SCOPE, e1=self.e1, e4=(note,))
            group = ObservationSet(package=package, indicator="D1.1")
            self.assertEqual(bool(group.review_notes()), warning)

    def test_no_generated_instances_or_public_changes(self):
        original = self.request.model_dump_json()
        group = ObservationSet(package=self.package, indicator="D1.1")
        self.assertIsNone(group.instances)
        self.assertEqual(self.request.model_dump_json(), original)
        self.assertEqual(set(AssessmentResponse.model_fields),
                         {"session_id", "scorer_type", "dimensions", "overall_feedback"})

    def test_strict_references_and_immutable_observation(self):
        for indices in ((), (True,), ("80",), (80.0,)):
            with self.assertRaises(ValidationError):
                self.item(turn_indices=indices)
        with self.assertRaises(ValidationError):
            self.item().status = "E5.4"
