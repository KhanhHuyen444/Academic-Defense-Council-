"""Standalone contract §4.5 route. No publication path exists in the v1 preview engine."""
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import PlainTextResponse, JSONResponse
from fastapi.routing import APIRoute

from .dependencies import (
    EvidenceSource, analyze_request, enable_preview, get_assessment_service, get_evidence_source,
)
from .llm_service import AssessmentService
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
):
    # A synchronous FastAPI endpoint dispatches blocking source/adapter work to a worker.
    result = analyze_request(payload, source, service, preview=preview)
    if result.status == "missing_transcript":
        raise RequestValidationError([{"loc": ("body", "transcript"), "type": "value_error",
                                       "msg": "Missing transcript"}])
    if result.status == "preview" or not result.official_eligible:
        _log.info("Assessment withheld: %s", result.status)
        return _unavailable()
    # Even a future eligible result must have a separate, contract-validated
    # pre-HITL record. Never serialize AnalysisResult or promote a preview.
    _log.error("Official assessment publication is not configured")
    return _unavailable()
