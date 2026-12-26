import json
import unittest
from copy import deepcopy

from pydantic import ValidationError

from app.assessment.schemas import AssessmentRequest, AssessmentResponse


SESSION = "71de7efe-1f88-4ebb-a178-02b4f8cd1c77"
REQUEST = {
    "session_id": SESSION,
    "thesis_id": "0cb83a11-2b66-4461-ac61-1cdc57d996e3",
    "transcript": [
        {"turn_index": 1, "agent_role": "RESEARCH_AGENT", "question": "Mục tiêu?", "answer": "Dự báo."}
    ],
}
RESPONSE = {
    "session_id": SESSION,
    "scorer_type": "AI_PRE_HITL",
    "dimensions": {
        f"D{i}": {"score": 2, "evidence_turns": [1], "rationale": "Có nêu mục tiêu."}
        for i in range(1, 6)
    },
    "overall_feedback": "Cần giải thích thêm.",
}


class SchemaTests(unittest.TestCase):
    def reject(self, model, data):
        with self.assertRaises(ValidationError):
            model.model_validate(data)
        with self.assertRaises(ValidationError):
            model.model_validate_json(json.dumps(data))

    def test_valid_request_and_all_roles(self):
        for role in ("RESEARCH_AGENT", "METHOD_AGENT", "CRITICAL_REVIEWER"):
            turn = dict(REQUEST["transcript"][0], agent_role=role)
            parsed = AssessmentRequest.model_validate(dict(REQUEST, transcript=[turn]))
            self.assertEqual(parsed.transcript[0].agent_role, role)

    def test_empty_answer_preserved(self):
        turn = dict(REQUEST["transcript"][0], answer="")
        parsed = AssessmentRequest.model_validate(dict(REQUEST, transcript=[turn]))
        self.assertEqual(parsed.transcript[0].answer, "")

    def test_invalid_identifiers(self):
        for model, payload, key in (
            (AssessmentRequest, REQUEST, "session_id"),
            (AssessmentRequest, REQUEST, "thesis_id"),
            (AssessmentResponse, RESPONSE, "session_id"),
        ):
            for value in ("uuid", "", None, 123):
                with self.subTest(key=key, value=value):
                    self.reject(model, {**payload, key: value})

    def test_required_fields_and_unexpected_keys(self):
        for model, payload, path in (
            (AssessmentRequest, REQUEST, ()),
            (AssessmentRequest, REQUEST, ("transcript", 0)),
            (AssessmentResponse, RESPONSE, ()),
            (AssessmentResponse, RESPONSE, ("dimensions", "D1")),
        ):
            original = payload
            for key in path:
                original = original[key]
            for field in [*original, "override_reason"]:
                with self.subTest(path=path, field=field):
                    data = deepcopy(payload)
                    target = data
                    for key in path:
                        target = target[key]
                    if field in target:
                        del target[field]
                    else:
                        target[field] = "extra"
                    self.reject(model, data)

    def test_malformed_transcript(self):
        for value in (None, {}, "text", [None], [1]):
            self.reject(AssessmentRequest, dict(REQUEST, transcript=value))
        for change in ({"answer": None}, {"question": 1}, {"turn_index": True},
                       {"turn_index": 1.0}, {"turn_index": "1"}):
            turn = {**REQUEST["transcript"][0], **change}
            self.reject(AssessmentRequest, dict(REQUEST, transcript=[turn]))

    def test_duplicate_turn_index(self):
        self.reject(AssessmentRequest, dict(REQUEST, transcript=REQUEST["transcript"] * 2))

    def test_unknown_role(self):
        turn = dict(REQUEST["transcript"][0], agent_role="LECTURER")
        self.reject(AssessmentRequest, dict(REQUEST, transcript=[turn]))

    def test_numeric_scores_and_ne_codes(self):
        for score in (1, 2, 3, 4, "NE-O", "NE-V"):
            data = deepcopy(RESPONSE)
            data["dimensions"]["D1"]["score"] = score
            self.assertEqual(AssessmentResponse.model_validate(data).dimensions.D1.score, score)

    def test_reject_invalid_scores_without_coercion(self):
        for score in (0, 5, -1, 1.0, 2.5, "1", "4", True, False, "NE", "ne-o", None):
            with self.subTest(score=score):
                data = deepcopy(RESPONSE)
                data["dimensions"]["D3"]["score"] = score
                self.reject(AssessmentResponse, data)

    def test_missing_dimension(self):
        for name in RESPONSE["dimensions"]:
            data = deepcopy(RESPONSE)
            del data["dimensions"][name]
            self.reject(AssessmentResponse, data)

    def test_extra_dimension(self):
        data = deepcopy(RESPONSE)
        data["dimensions"]["D6"] = data["dimensions"]["D1"]
        self.reject(AssessmentResponse, data)

    def test_invalid_scorer(self):
        for scorer in ("LECTURER_INDEPENDENT", "FINAL_POST_HITL", "AI"):
            self.reject(AssessmentResponse, dict(RESPONSE, scorer_type=scorer))

    def test_invalid_rationale(self):
        for value in ("", " \n\t", None, 4):
            data = deepcopy(RESPONSE)
            data["dimensions"]["D2"]["rationale"] = value
            self.reject(AssessmentResponse, data)

    def test_evidence_requires_integer_array(self):
        for value in (1, None, [True], [1.0], ["1"]):
            data = deepcopy(RESPONSE)
            data["dimensions"]["D4"]["evidence_turns"] = value
            self.reject(AssessmentResponse, data)

    def test_json_round_trip_matches_contract(self):
        for model, data in ((AssessmentRequest, REQUEST), (AssessmentResponse, RESPONSE)):
            parsed = model.model_validate_json(json.dumps(data))
            self.assertEqual(json.loads(parsed.model_dump_json()), data)
