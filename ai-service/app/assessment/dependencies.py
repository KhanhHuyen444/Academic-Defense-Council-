"""Composition points. No provider, database or environment access at import."""
from typing import Protocol
from uuid import UUID

from .llm_service import AssessmentService, AnalysisResult
from .request_mapping import EvidenceInputs, evidence_issues, request_package
from .schemas import AssessmentRequest


class EvidenceSource(Protocol):
    def load(self, *, session_id: UUID, thesis_id: UUID) -> EvidenceInputs:
        """Load scoped evidence independently of any model response."""
        ...


def get_evidence_source() -> EvidenceSource | None:
    return None  # Production wiring requires a trusted source.


def get_assessment_service() -> AssessmentService | None:
    return None  # No implicit provider selection or credential access.


def enable_preview() -> bool:
    """Application-only calibration switch. Never a request field."""
    return False


def analyze_request(request: AssessmentRequest, source: EvidenceSource | None,
                    service: AssessmentService | None, *, preview: bool = False) -> AnalysisResult:
    """Internal outcomes only. Never convert a failed precondition to an academic NE."""
    if not request.transcript:
        return AnalysisResult("missing_transcript")
    if source is None:
        return AnalysisResult("missing_evidence_source")
    try:
        inputs = source.load(session_id=request.session_id, thesis_id=request.thesis_id)
    except Exception:
        return AnalysisResult("evidence_source_error")
    if not isinstance(inputs, EvidenceInputs):
        return AnalysisResult("invalid_evidence")
    try:
        package = request_package(request, inputs)
        issues = evidence_issues(package, inputs)
    except (ValueError, TypeError, AttributeError):
        return AnalysisResult("invalid_evidence")
    if issues:
        return AnalysisResult(issues[0], detail=",".join(issues))
    if service is None:
        return AnalysisResult("missing_service")
    return service.analyze(package, catalog=inputs.catalog, reviewed=inputs.reviewed,
                           preview_v1=preview is True)
