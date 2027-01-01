"""Standalone contract §4.5 route. No publication path exists in the v1 preview engine."""
import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import PlainTextResponse, JSONResponse
from fastapi.routing import APIRoute

from .dependencies import (
    EvidenceSource, allow_direct_pre_hitl, analyze_request, enable_preview, get_assessment_mode,
    get_assessment_service, get_evidence_source, get_publication_source,
)
from .llm_service import AssessmentService
from .publication import PublicationSource, map_approved_response, map_direct_response
from .schemas import AssessmentRequest, AssessmentResponse

_log = logging.getLogger(__name__)


def _unavailable():
    # Preserve the standard server-error fallback until the team agrees an error contract.
    return PlainTextResponse("Internal Server Error", status_code=500)


class _SafeAssessmentRoute(APIRoute):
    """Keep rejected payloads, exception strings and debug tracebacks off the wire."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def safe(request: Request):
            try:
                response = await handler(request)
            except RequestValidationError:
                # FastAPI normally includes the input and sometimes user-controlled locs.
                response = JSONResponse(status_code=422, content={"detail": [
                    {"loc": ["body"], "msg": "Invalid assessment request", "type": "value_error"}
                ]})
            except Exception:
                _log.error("Assessment request failed")
                response = _unavailable()
            response.headers["Cache-Control"] = "no-store"
            return response

        return safe


router = APIRouter(prefix="/assessment", route_class=_SafeAssessmentRoute)


@router.post("/evaluate", response_model=AssessmentResponse)
def evaluate(
    payload: AssessmentRequest,
    source: Annotated[EvidenceSource | None, Depends(get_evidence_source)],
    service: Annotated[AssessmentService | None, Depends(get_assessment_service)],
    preview: Annotated[bool, Depends(enable_preview)],
    mode: Annotated[Literal["independent", "calibration"], Depends(get_assessment_mode)],
    publication: Annotated[PublicationSource | None, Depends(get_publication_source)],
    direct_pre_hitl: Annotated[bool, Depends(allow_direct_pre_hitl)],
):
    # A synchronous FastAPI endpoint dispatches blocking source/adapter work to a worker.
    result = analyze_request(payload, source, service, preview=preview, independent=mode == "independent")
    if result.status == "missing_transcript":
        raise RequestValidationError([{"loc": ("body", "transcript"), "type": "value_error",
                                       "msg": "Missing transcript"}])
    if result.status == "adapter_rate_limit" or result.error_code == "LLM_RATE_LIMIT":
        _log.info("Assessment rate limited: LLM_RATE_LIMIT")
        return JSONResponse(
            status_code=429,
            content={"error": {"code": "LLM_RATE_LIMIT", "message": "Rate limit exceeded."}},
        )
    if (result.status == "independent_preview"
            and result.feedback is not None and result.feedback.status == "complete"):
        if publication is None:
            if direct_pre_hitl:
                try:
                    response = map_direct_response(payload, result)
                except Exception:
                    _log.error("Assessment withheld: direct_mapping_error")
                    return _unavailable()
                if response is not None:
                    return response
                _log.info("Assessment withheld: direct_mapping_rejected")
                return _unavailable()
            _log.info("Assessment withheld: missing_publication_source")
            return _unavailable()
        try:
            approval = publication.load_approval(session_id=payload.session_id, thesis_id=payload.thesis_id)
        except Exception:
            _log.error("Assessment withheld: publication_source_error")
            return _unavailable()
        response = map_approved_response(payload, result, approval)
        if response is not None:
            return response
        _log.info("Assessment withheld: missing_or_invalid_approval")
        return _unavailable()
    # Internal results remain ineligible. A separate approved record is required.
    _log.info("Assessment withheld: %s", result.status)
    return _unavailable()
