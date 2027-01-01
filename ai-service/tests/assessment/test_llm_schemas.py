"""Synthetic wire data only. No model call or scoring."""
import json
import unittest
from copy import deepcopy
from uuid import UUID

from pydantic import ValidationError

from app.assessment.indicators import INDICATORS
from app.assessment.llm_schemas import CONDITIONS, SemanticAnalysis


class SemanticTests(unittest.TestCase):
    def setUp(self):
        answer = dict(turn_index=7, field="answer", start=0, end=12)
        question = dict(turn_index=7, field="question", start=1, end=6)
        new = dict(answer, start=5)
        self.obs = dict(indicator="D5.1", instance_key="limit", turn_indices=[7, 9],
                        spans=[answer, question], action_turns=[7], chunk_ids=[str(UUID(int=3))],
                        opportunity="present", opportunity_reason="Question on sampling",
                        status="E5.4", rationale="Student gave a specific limit")
        self.note = dict(segment=answer, label="N5", indicators=["D5.1"], ai_spans=[question],
                         new_part=new, reason="New sample detail")
        self.fact = dict(indicator="D5.1", condition="1.specific", judgment="met",
                         instance_keys=["limit"], reason="Describes sample scope")
        self.review = dict(indicator="D5.1", instance_key="limit", segment=answer,
                           role="Identifies sampling limit", focal=True, ai_named_focus=True,
                           ai_spans=[question], student_addition=new, reason="Adds specific scope")
        self.candidate = dict(statement=answer, attributed_content="Sample description",
                              chunk_ids=None, reason="Check against the thesis")
        self.data = dict(session_id=str(UUID(int=1)), thesis_id=str(UUID(int=2)),
                         analysis_status="complete", gaps=[], observations=[self.obs],
                         annotations=[self.note], findings=[self.fact], reviews=[self.review],
                         verification_candidates=[self.candidate])

    def parse(self):
        return SemanticAnalysis.model_validate(self.data)

    def invalid(self):
        for path in ("dict", "json"):
            with self.subTest(path=path), self.assertRaises(ValidationError):
                if path == "dict":
                    self.parse()
                else:
                    SemanticAnalysis.model_validate_json(json.dumps(self.data))

    def partial(self, *gaps):
        self.data.update(analysis_status="partial", gaps=list(gaps))

    def test_full_report(self):
        r = self.parse()
        self.assertEqual(r.observations[0].turn_indices, [7, 9])
        self.assertEqual(r.annotations[0].new_part.start, 5)

    def test_json(self):
        self.assertEqual(SemanticAnalysis.model_validate_json(json.dumps(self.data)), self.parse())

    def test_dictionary_uuids(self):
        r = self.parse()
        self.assertEqual((r.session_id, r.thesis_id), (UUID(int=1), UUID(int=2)))
        self.assertEqual(r.observations[0].chunk_ids, [UUID(int=3)])
        self.data["session_id"] = UUID(int=1)
        self.assertEqual(self.parse(), r)

    def test_invalid_uuid(self):
        for value in ("invalid", 123, True, None):
            self.data["session_id"] = value
            self.invalid()

    def test_bad_chunk(self):
        self.candidate["chunk_ids"] = ["bad"]
        self.invalid()

    def test_missing_session(self):
        del self.data["session_id"]
        self.invalid()

    def test_missing_thesis(self):
        del self.data["thesis_id"]
        self.invalid()

    def test_unknown_indicator(self):
        self.obs["indicator"] = "D5.5"
        self.invalid()

    def test_unknown_annotation(self):
        self.note["label"] = "N6"
        self.invalid()

    def test_e5_and_ne_are_distinct(self):
        for status in ("E5.5", "NE-O", "NE-V", "timeout", 4):
            self.obs["status"] = status
            self.invalid()

    def test_reversed_span(self):
        self.note["segment"] = dict(self.note["segment"], start=12)
        self.invalid()

    def test_negative_offset(self):
        self.obs["spans"][0]["start"] = -1
        self.invalid()

    def test_no_scalar_array_coercion(self):
        self.obs["turn_indices"] = "7"
        self.invalid()

    def test_boolean_turn(self):
        self.obs["turn_indices"] = [7, True]
        self.invalid()

    def test_float_offset(self):
        self.candidate["statement"]["end"] = 12.0
        self.invalid()

    def test_numeric_string_turn(self):
        self.obs["action_turns"] = ["7"]
        self.invalid()

    def test_nested_extras(self):
        self.note["segment"]["score"] = 4
        self.invalid()

    def test_blank_reasons(self):
        for obj, key in ((self.obs, "rationale"), (self.obs, "opportunity_reason"),
                         (self.note, "reason"), (self.fact, "reason"),
                         (self.review, "reason"), (self.candidate, "reason")):
            original = obj[key]
            obj[key] = "  \n"
            self.invalid()
            obj[key] = original

    def test_missing_e2(self):
        self.partial("missing_e2")
        self.obs["action_turns"] = None
        self.data.update(annotations=None, reviews=None)
        self.assertIsNone(self.parse().observations[0].action_turns)

    def test_missing_e3_and_catalog(self):
        self.partial("missing_e3", "missing_d1_catalog")
        self.obs["chunk_ids"] = None
        self.assertEqual(self.parse().observations[0].status, "E5.4")
        self.assertIsNone(self.parse().observations[0].chunk_ids)

    def test_empty_vs_missing_annotations(self):
        self.partial()
        self.data["annotations"] = None
        self.assertIsNone(self.parse().annotations)
        self.data["annotations"] = []
        self.assertEqual(self.parse().annotations, [])
        del self.data["annotations"]
        self.invalid()

    def test_unknown_is_not_a_default(self):
        self.partial("unknown_condition")
        self.obs.update(opportunity="unknown", status=None)
        self.note.update(label=None, new_part=None)
        self.fact["judgment"] = "unknown"
        self.review.update(focal=None, ai_named_focus=None, student_addition=None)
        r = self.parse()
        self.assertIsNone(r.observations[0].status)
        self.assertIsNone(r.annotations[0].label)
        self.assertIsNone(r.reviews[0].focal)

    def test_conflict_retained(self):
        self.partial("conflict")
        self.obs.update(opportunity="conflict", status=None)
        self.fact["judgment"] = "conflict"
        self.assertEqual(self.parse().findings[0].judgment, "conflict")
        self.obs["status"] = "E5.1"
        self.invalid()

    def test_absent_opportunity(self):
        self.obs.update(opportunity="absent", status="E5.1")
        self.assertEqual(self.parse().observations[0].status, "E5.1")
        self.obs["status"] = "E5.3"
        self.invalid()

    def test_e52_scope(self):
        self.obs["status"] = "E5.2"
        self.invalid()
        for code in ("D1.1", "D3.4", "D5.4"):
            self.obs["indicator"] = code
            self.assertEqual(self.parse().observations[0].status, "E5.2")

    def test_all_registered_finding_pairs(self):
        for code, term in CONDITIONS:
            self.fact.update(indicator=code, condition=term, judgment="not_met")
            self.assertEqual(self.parse().findings[0].condition, term)

    def test_unknown_derived_and_misplaced_terms(self):
        for term in ("invented", "independent", "missed_extension", "1.all_clear"):
            self.fact["condition"] = term
            self.invalid()

    def test_review_no_verified_link(self):
        self.assertTrue(self.parse().reviews[0].ai_named_focus)
        self.review["ai_link_verified"] = True
        self.invalid()

    def test_review_requires_ai_citation(self):
        self.review["ai_spans"] = []
        self.invalid()

    def test_n4_n5_require_ai_content(self):
        for label in ("N4", "N5"):
            self.note.update(label=label, ai_spans=None, new_part=None)
            self.invalid()

    def test_n5_bounds(self):
        self.note["new_part"]["end"] = 20
        self.invalid()
        self.note["new_part"] = None
        self.invalid()

    def test_repetition_cannot_claim_new_content(self):
        self.note["label"] = "N4"
        self.invalid()
        self.note["new_part"] = None
        self.assertEqual(self.parse().annotations[0].label, "N4")

    def test_repeated_citations(self):
        self.obs["turn_indices"] = [7, 7]
        self.invalid()
        self.obs["turn_indices"] = [7]
        self.fact["instance_keys"] = ["limit", "limit"]
        self.invalid()

    def test_complete_rejects_unresolved_finding(self):
        self.fact["judgment"] = "unknown"
        self.invalid()

    def test_scope_checks_are_deferred(self):
        self.fact["instance_keys"] = ["not-in-package"]
        self.assertEqual(self.parse().findings[0].instance_keys, ["not-in-package"])

    def test_candidate_only(self):
        self.assertIsNone(self.parse().verification_candidates[0].chunk_ids)
        self.candidate["statement"] = self.note["ai_spans"][0]
        self.invalid()

    def test_cannot_verify_thesis(self):
        for key, value in (("scope_verified", True), ("outcome", "not_found"), ("proposed_flag", "F-NF")):
            self.candidate[key] = value
            self.invalid()
            del self.candidate[key]

    def test_dimension_score_and_cap(self):
        for key in ("score", "anchor_score", "ceiling", "preview_score"):
            self.fact[key] = 4
            self.invalid()
            del self.fact[key]

    def test_session_score(self):
        self.data["preview_mean"] = 4
        self.invalid()

    def test_application_metadata(self):
        for key in ("approval", "official_eligible", "rubric_version", "preview_v1", "call_id"):
            self.data[key] = True
            self.invalid()
            del self.data[key]

    def test_no_lecturer_or_hitl(self):
        for key in ("lecturer_score", "final_post_hitl", "scorer_type", "dimensions"):
            self.data[key] = {}
            self.invalid()
            del self.data[key]

    def test_duplicate_instance(self):
        self.data["observations"].append(deepcopy(self.obs))
        self.invalid()

    def test_outside_declared_instance(self):
        self.obs["turn_indices"] = [9]
        self.invalid()

    def test_complete_with_gaps(self):
        self.data["gaps"] = ["missing_e3"]
        self.invalid()

    def test_invalid_json_is_validation_error(self):
        with self.assertRaises(ValidationError):
            SemanticAnalysis.model_validate_json('{"observations":')

    def test_serialization_roundtrip(self):
        r = self.parse()
        self.assertEqual(SemanticAnalysis.model_validate_json(r.model_dump_json()), r)
        self.assertEqual(SemanticAnalysis.model_validate(r.model_dump()), r)

    def test_schema_generation(self):
        schema = SemanticAnalysis.model_json_schema()
        json.dumps(schema)
        for obj in (schema, *schema["$defs"].values()):
            self.assertFalse(obj["additionalProperties"])
        self.assertEqual(set(schema["required"]), set(schema["properties"]))
        self.assertEqual(schema["properties"]["session_id"]["format"], "uuid")
        props = schema["$defs"]["ObservationProposal"]["properties"]
        self.assertEqual(set(props["indicator"]["enum"]), set(INDICATORS))
        self.assertEqual(props["turn_indices"]["items"]["type"], "integer")
        terms = schema["$defs"]["FindingProposal"]["properties"]["condition"]["enum"]
        self.assertEqual(set(terms), {t for _, t in CONDITIONS})
