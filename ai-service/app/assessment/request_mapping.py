"""Translate contract §4.5 without inferring any evidence or completion state."""
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from .evidence import AIActionEvidence, EvidencePackage, ThesisEvidence, TranscriptEvidence
from .llm_validation import ReviewedSnapshot
from .prompts import LockedCatalog
from .schemas import AssessmentRequest


class BackendSession(BaseModel):
    """Trusted source projection from one Backend read, never from the HTTP body."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    status: Literal["ACTIVE", "COMPLETED", "FAILED_SYSTEM"]
    ended_at: datetime | None
    transcript: TranscriptEvidence


@dataclass(frozen=True)
class EvidenceInputs:
    actions: tuple[AIActionEvidence, ...] | None = None
    sources: tuple[ThesisEvidence, ...] | None = None
    catalog: LockedCatalog | None = None
    reviewed: ReviewedSnapshot | None = None
    session: BackendSession | None = None


def request_package(request: AssessmentRequest, inputs: EvidenceInputs) -> EvidencePackage:
    e1 = TranscriptEvidence.from_request(request)
    return EvidencePackage(session_id=request.session_id, thesis_id=request.thesis_id,
                           e1=e1, e2=inputs.actions, e3=inputs.sources)


def evidence_issues(package: EvidencePackage, inputs: EvidenceInputs) -> tuple[str, ...]:
    issues = []
    if not package.e1.turns:
        issues.append("missing_transcript")
    if package.e2 is None:
        issues.append("missing_e2")
    if package.e3 is None:
        issues.append("missing_e3")
    catalog = inputs.catalog
    if catalog is None:
        issues.append("missing_d1_catalog")
    elif ((catalog.session_id, catalog.thesis_id) != (package.session_id, package.thesis_id)
          or not set(catalog.chunk_ids) <= {item.chunk_id for item in package.e3 or ()}):
        issues.append("invalid_catalog_source")
    review = inputs.reviewed
    if review is None:
        issues.append("semantics_unverified")
    elif review.package != package or review.catalog != catalog:
        issues.append("review_scope_mismatch")
    elif review.transcript_complete is not True:
        issues.append("transcript_not_complete")
    # A calibration review alone cannot attest to Backend session completion.
    session = inputs.session
    if session is None:
        issues.append("missing_backend_session")
    elif not isinstance(session, BackendSession) or session.transcript != package.e1:
        issues.append("backend_transcript_mismatch")
    elif session.status != "COMPLETED" or session.ended_at is None:
        issues.append("backend_completion_unconfirmed")
    return tuple(issues)
