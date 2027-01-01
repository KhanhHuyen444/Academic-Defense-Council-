import unittest
from dataclasses import replace
from fractions import Fraction
from uuid import UUID

from app.assessment.anchors import Finding
from app.assessment.annotations import ContributionAnnotation, IndicatorEvidence
from app.assessment.assistance_caps import ContributionReview
from app.assessment.evidence import AIActionEvidence, EvidencePackage, ThesisEvidence, TranscriptEvidence
from app.assessment.gates import CatalogState, GateEvidence, TranscriptState, evaluate_gate
from app.assessment.observations import IndicatorObservation, ObservationSet, TextSpan
from app.assessment.schemas import AssessmentRequest, AssessmentResponse
from app.assessment.scoring import score_dimension

SCOPE = dict(session_id="10000000-0000-4000-8000-000000000001",
             thesis_id="20000000-0000-4000-8000-000000000002")
O, V, W, R = "E5.1", "E5.2", "E5.3", "E5.4"
CHUNK = UUID(int=3)


class ScoringTests(unittest.TestCase):
    """Synthetic fixtures, including partial checks of pp. 149–150, not complete transcripts."""

    def setup_case(self, d="D2", states=(R, R, R), *, transcript=TranscriptState.COMPLETE,
                   catalog=CatalogState.LOCKED, conflict=False, shared=False, overlap=False,
                   label="N1", source=True):
        self.d = d
        self.req = AssessmentRequest(**SCOPE, transcript=[
            dict(turn_index=i, agent_role="METHOD_AGENT", question="?", answer="example")
            for i in range(1, 5)])
        notes = tuple(ContributionAnnotation(**SCOPE, turn_index=i, start=0, end=4, label=label,
                                             ai_turn_indices=() if label == "N1" else (i,))
                      for i in range(1, 5))
        if overlap:
            notes += (notes[0].model_copy(update={"start": 1}),)
        actions = tuple(AIActionEvidence(**SCOPE, turn_index=i, actions=(
            "Câu hỏi mở", "Chất vấn", "Làm rõ", "Cung cấp hoặc gợi ý nội dung"))
                        for i in range(1, 5))
        self.pkg = EvidencePackage(**SCOPE, e1=TranscriptEvidence.from_request(self.req),
                                   e2=actions, e4=notes,
                                   e3=(ThesisEvidence(**SCOPE, chunk_id=CHUNK, content="example"),),
                                   e5=(IndicatorEvidence(**SCOPE, indicator=d+".3", status=W),)
                                   if conflict else None)
        self.groups, self.reviews = [], []
        for n, state in enumerate(states, 1):
            code = f"{d}.{n}"
            items = []
            for j, status in enumerate(state if isinstance(state, tuple) else (state,), 1):
                i = 1 if shared else j
                span = TextSpan(turn_index=i, start=0, end=4, field="answer", references_e4=True)
                items.append(IndicatorObservation(**SCOPE, indicator=code, instance_key=str(j),
                             turn_indices=(i,), action_turns=(i,), status=status, spans=(span,),
                             chunk_ids=(CHUNK,) if source else ()))
                if status in (R, W):
                    self.reviews.append(ContributionReview(**SCOPE, indicator=code, instance_key=str(j),
                                        annotation=notes[i-1], focal=True, ai_link_verified=True,
                                        new_part_only=True, ai_named_focus=label in ("N3", "N5")))
            self.groups.append(GateEvidence.from_group(ObservationSet(
                package=self.pkg, indicator=code, instances=tuple(items))))
        options = {}
        if d == "D1":
            options = dict(catalog=catalog, catalog_version="fixture" if catalog == CatalogState.LOCKED else None)
        self.gate = evaluate_gate(self.pkg, d, tuple(self.groups), transcript=transcript,
                                  preview_v1=True, **options)

    def score(self, *terms, **options):
        facts = []
        for term in terms:
            key = term.lstrip("!")
            group = self.groups[int(key[0])-1]
            facts.append(Finding(**SCOPE, indicator=group.summary.indicator, condition=key,
                                 instance_keys=tuple(i.instance_key for i in group.observations.instances),
                                 met=not term.startswith("!"), reason="fixture: " + key))
        return score_dimension(self.pkg, self.gate, self.groups, facts, self.reviews,
                               preview_v1=options.get("preview", True))

    def test_d1_locked(self):
        self.setup_case("D1", (R, O, R))
        self.assertEqual(self.score("1.all_match", "3.all_core").preview_score, 4)

    def test_d1_unlocked(self):
        self.setup_case("D1", (R, O, R), catalog=CatalogState.UNLOCKED)
        self.assertTrue(self.gate.evaluable)
        self.assertIsNone(self.score().preview_score)

    def test_d1_missing_e3(self):
        self.setup_case("D1", (R, O, R), source=False)
        self.assertTrue(any("missing_E3" in s for s in self.score().issues))

    def test_d2_page_149_structure(self):
        self.setup_case(states=((R, R), (R, R), R))
        r = self.score("1.all_clear", "2.all_linked", "3.logical_consistent")
        self.assertEqual((r.anchor_score, r.preview_score), (4, 4))
        self.assertEqual(r.citations[0], ("1.all_clear", "fixture: 1.all_clear", (1, 2)))
        self.assertIn((4, ("1.all_clear", "2.all_linked", "3.logical_consistent", "independent")),
                      r.matched_branches)

    def test_no_claim_conflict(self):
        self.setup_case()
        r = self.score("1.no_claim")
        self.assertIn("1.no_claim:contradicts_responsive_instance", r.issues)
        self.assertIsNone(r.preview_score)

    def test_d3_page_149_half(self):
        self.setup_case("D3", ((R, W), R, R, W))
        r = self.score("1.partial_specific", "4.correctable_still_supports",
                       "!1.all_specific", "!4.no_contradiction")
        self.assertEqual(dict(r.ratios)["D3.1"], Fraction(1, 2))
        self.assertEqual(r.preview_score, 2)

    def test_d3_unverified_neutral(self):
        self.setup_case("D3", (R, R, R, V))
        self.assertEqual(self.score("1.all_specific", "2.direct", "3.proportionate").preview_score, 4)

    def test_d4_page_150_no_challenge(self):
        self.setup_case("D4", (R, R, O))
        self.assertEqual(self.score("1.all_parts", "2.clarifies_or_admits_unknown").preview_score, 4)

    def test_d4_page_150_challenge(self):
        self.setup_case("D4", (R, O, W))
        r = self.score("1.ordinary_focused", "3.concedes_or_reasserts_without_answer",
                       "!3.no_unreasoned_concession", "!3.direct_reasoned_response")
        self.assertEqual(r.preview_score, 2)
        self.setup_case("D4", (R, O, R))
        self.assertEqual(self.score("1.all_parts", "3.direct_reasoned_response").preview_score, 4)

    def test_d5_page_150_new_detail(self):
        self.setup_case("D5", (R, R, O, O), label="N5")
        r = self.score("1.specific", "2.explains_impact", "1.new_specific_after_ai")
        self.assertEqual((r.anchor_score, r.assistance.ceiling, r.preview_score), (3, 3, 3))

    def test_d5_opportunity_not_inferred(self):
        self.setup_case("D5", (R, R, R, V))
        self.assertIsNone(self.score("1.specific_matches_thesis", "2.reasoned_impact").anchor_score)
        observed = self.score("1.specific_matches_thesis", "2.reasoned_impact", "3.proposes_alternative")
        self.assertEqual(observed.preview_score, 4)

    def test_d5_missing_extension_does_not_trigger_penalty(self):
        self.setup_case("D5", (R, R, W, O))
        result = self.score("1.specific_matches_thesis", "2.reasoned_impact",
                            "1.specific", "2.explains_impact", "!3.proposes_alternative")
        self.assertIn("D5:opportunity_review_required", result.issues)
        self.assertIsNone(result.preview_score)

    def test_specific_prompt_needs_e4(self):
        self.setup_case()
        result = self.score("1.all_clear", "2.all_linked", "2.link_after_prompt", "3.no_central_conflict")
        self.assertIn("2.link_after_prompt:unsupported_prompt_attribution", result.issues)
        self.assertIsNone(result.preview_score)

    def test_prompted_d2(self):
        self.setup_case(label="N3")
        result = self.score("1.all_clear", "2.all_linked", "2.link_after_prompt", "3.no_central_conflict")
        self.assertEqual((result.anchor_score, result.assistance.ceiling, result.preview_score), (3, 3, 3))

    def test_weak_instance_contradicts_all(self):
        self.setup_case(states=((R, W), R, R))
        result = self.score("1.all_clear", "2.all_linked", "3.logical_consistent")
        self.assertIn("1.all_clear:inconsistent_all_instances", result.issues)
        self.assertIsNone(result.preview_score)

    def test_wrong_finding_reference(self):
        self.setup_case()
        fact = Finding(**SCOPE, indicator="D2.1", condition="1.all_clear", met=True,
                       instance_keys=("missing",), reason="fixture")
        with self.assertRaises(ValueError):
            score_dimension(self.pkg, self.gate, self.groups, (fact,), self.reviews, preview_v1=True)

    def test_multiple_matching_levels_held(self):
        self.setup_case("D4", (W, W, W))
        result = self.score("2.always_verbatim", "1.ordinary_focused",
                            "3.concedes_or_reasserts_without_answer")
        self.assertIn("ambiguous_anchors", result.issues)
        self.assertIsNone(result.preview_score)

    def test_d5_unverified_neutral(self):
        self.setup_case("D5", (R, R, O, V))
        self.assertEqual(self.score("1.specific_matches_thesis", "2.reasoned_impact").preview_score, 4)

    def test_level_one_requires_semantic_findings(self):
        self.setup_case(states=(W, W, W))
        self.assertIsNone(self.score().anchor_score)
        r = self.score("1.no_claim", "!1.claim", "!3.minor_reversal_or_conflict",
                       "!2.mainly_prompted", "!1.all_clear", "!1.most_clear")
        self.assertEqual(r.preview_score, 1)

    def test_missing_semantics(self):
        self.setup_case()
        self.assertTrue(self.gate.evaluable)
        self.assertIsNone(self.score().anchor_score)

    def test_gate_ne(self):
        self.setup_case("D3", (O,))
        self.assertEqual(self.score().proposed_ne, "NE-O")
        self.assertIsNone(self.score().anchor_score)
        self.setup_case("D1", (V, O, O), catalog=CatalogState.CANNOT_ESTABLISH)
        self.assertEqual(self.score().proposed_ne, "NE-V")
        self.assertIsNone(self.score().preview_score)

    def test_partial_transcript(self):
        self.setup_case(transcript=TranscriptState.PARTIAL)
        self.assertIsNone(self.gate.evaluable)
        self.assertIsNone(self.score().preview_score)

    def test_wrong_gate(self):
        self.setup_case()
        gate = self.gate
        for field in ("session_id", "thesis_id", "indicators"):
            self.gate = replace(gate, **{field: () if field == "indicators" else UUID(int=9)})
            with self.assertRaises(ValueError):
                self.score()

    def test_tampered_summary(self):
        self.setup_case()
        entry = self.groups[-1]
        self.groups[-1] = replace(entry, summary=replace(entry.summary, derived_status=W))
        with self.assertRaises(ValueError):
            self.score()

    def test_non_gate_pending(self):
        for status in (None, (R, None)):
            self.setup_case(states=(R, R, status))
            self.assertTrue(self.gate.evaluable)
            self.assertIn("D2.3:pending", self.score().issues)

    def test_non_gate_conflict(self):
        self.setup_case(conflict=True)
        self.assertIn("D2.3:e5_conflict", self.score().issues)

    def test_non_gate_missing(self):
        self.setup_case(states=(R, R))
        self.assertIn("D2.3:missing_summary", self.score().issues)

    def test_non_gate_shared(self):
        self.setup_case(states=(R, R, (R, R)), shared=True)
        self.assertTrue(any("Shared span" in s for s in self.score().issues))

    def test_overlap(self):
        self.setup_case(overlap=True)
        self.assertTrue(any("Overlapping" in s for s in self.score().issues))
        self.assertIsNone(self.score().anchor_score)

    def test_threshold_disabled(self):
        self.setup_case("D4", ((R, W, R), O, O))
        r = self.score("1.most_focused_minor_omissions", "1.no_evasion_or_repetition", "!1.all_parts")
        self.assertEqual(dict(r.ratios)["D4.1"], Fraction(2, 3))
        self.assertIsNone(r.anchor_score)
        self.assertIn("1.most_focused_minor_omissions:calibration_required", r.issues)

    def test_invalid_condition_or_link(self):
        self.setup_case()
        with self.assertRaises(ValueError):
            self.score("1.arbitrary")
        self.reviews[0] = self.reviews[0].model_copy(update={"instance_key": "unknown"})
        with self.assertRaises(ValueError):
            self.score()

    def test_default_and_immutability(self):
        self.setup_case()
        before = (self.pkg.model_dump_json(), repr(self.gate), self.req.model_dump_json())
        r = score_dimension(self.pkg, self.gate, self.groups)
        self.assertFalse(r.preview_enabled)
        self.assertIsNone(r.anchor_score)
        r = self.score("1.all_clear", "2.all_linked", "3.logical_consistent")
        self.assertFalse(r.official_eligible)
        self.assertEqual(r.approval, "pending_gvhd")
        self.assertEqual(before, (self.pkg.model_dump_json(), repr(self.gate), self.req.model_dump_json()))
        self.assertEqual(set(AssessmentResponse.model_fields),
                         {"session_id", "scorer_type", "dimensions", "overall_feedback"})
