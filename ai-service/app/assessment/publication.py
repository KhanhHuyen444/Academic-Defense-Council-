"""Contract mapping for a separately approved pre-HITL assessment."""
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from .feedback import validate_feedback
from .evidence import TranscriptEvidence
from .llm_service import AnalysisResult
from .schemas import AssessmentRequest, AssessmentResponse
from .validators import validate_assessment


@dataclass(frozen=True)
class PublicationApproval:
    """Trusted source projection of an approval for this exact assessment."""
    session_id: UUID
    thesis_id: UUID
    request_json: str
    feedback_json: str
    approval_reference: str


class PublicationSource(Protocol):
    def load_approval(self, *, session_id: UUID, thesis_id: UUID) -> PublicationApproval | None:
        """Read an independently approved record. No implementation is wired by default."""
        ...


def map_approved_response(request: AssessmentRequest, result: AnalysisResult,
                          approval: PublicationApproval | None) -> AssessmentResponse | None:
    # A preview or a complete feedback document alone never grants publication.
    if (result.status != "independent_preview" or result.mapping is None
            or result.mapping.mode != "independent" or result.mapping.preview is None
            or result.feedback is None or result.feedback.status != "complete"
            or not isinstance(approval, PublicationApproval)):
        return None
    session = result.mapping.preview
    feedback = result.feedback
    if (result.mapping.blockers or session.blockers
            or (approval.session_id, approval.thesis_id) != (request.session_id, request.thesis_id)
            or (session.session_id, session.thesis_id) != (request.session_id, request.thesis_id)
            or session.package.e1 != TranscriptEvidence.from_request(request)
            or feedback.session_id != request.session_id or not approval.approval_reference.strip()
            or approval.request_json != request.model_dump_json()
            or approval.feedback_json != feedback.model_dump_json()):
        return None
    validate_feedback(session, feedback)
    dimensions = {}
    for code, dimension in feedback.dimensions:
        dimensions[code] = dict(score=dimension.score, evidence_turns=dimension.evidence_turns,
                                rationale=dimension.rationale)
    response = AssessmentResponse.model_validate(dict(
        session_id=request.session_id, scorer_type="AI_PRE_HITL",
        dimensions=dimensions, overall_feedback=feedback.overall_feedback))
    validate_assessment(request, response)
    return response


def map_direct_response(request: AssessmentRequest,
                        result: AnalysisResult) -> AssessmentResponse | None:
    """Map a validated independent AI_PRE_HITL result when direct runtime publication is enabled."""
    if (result.status != "independent_preview" or result.mapping is None
            or result.mapping.mode != "independent" or result.mapping.preview is None
            or result.feedback is None or result.feedback.status != "complete"):
        return None
    session = result.mapping.preview
    feedback = result.feedback
    if (result.mapping.blockers or session.blockers
            or (session.session_id, session.thesis_id) != (request.session_id, request.thesis_id)
            or session.package.e1 != TranscriptEvidence.from_request(request)
            or feedback.session_id != request.session_id):
        return None
    validate_feedback(session, feedback)
    dimensions = {}
    for code, dimension in feedback.dimensions:
        dimensions[code] = dict(score=dimension.score, evidence_turns=dimension.evidence_turns,
                                rationale=dimension.rationale)
    response = AssessmentResponse.model_validate(dict(
        session_id=request.session_id, scorer_type="AI_PRE_HITL",
        dimensions=dimensions, overall_feedback=feedback.overall_feedback))
    validate_assessment(request, response)
    return response
