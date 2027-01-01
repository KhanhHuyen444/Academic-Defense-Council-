"""Translate contract §4.5 without inferring any evidence or completion state."""
from dataclasses import dataclass
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict

from .evidence import AIActionEvidence, EvidencePackage, StoredChunk, ThesisEvidence, TranscriptEvidence
from .flags import ThesisCheck
from .llm_validation import ReviewedSnapshot
from .llm_schemas import SemanticAnalysis
from .prompts import LockedCatalog
from .schemas import AssessmentRequest


class BackendSession(BaseModel):
    """Trusted source projection from one Backend read, never from the HTTP body."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)
    status: Literal["ACTIVE", "COMPLETED", "FAILED_SYSTEM"]
    ended_at: datetime | None
    transcript: TranscriptEvidence | None
    # None means the source has not reported pending state. A source with
    # unresolved turns need not fabricate string answers to build a transcript.
    pending_turn_indices: tuple[int, ...] | None = None
    turn_ids: tuple[tuple[int, UUID], ...] | None = None


@dataclass(frozen=True)
class EvidenceInputs:
    actions: tuple[AIActionEvidence, ...] | None = None
    sources: tuple[ThesisEvidence, ...] | None = None
    catalog: LockedCatalog | None = None
    reviewed: ReviewedSnapshot | None = None
    session: BackendSession | None = None
    chunks: tuple[StoredChunk, ...] | None = None
    citation_links: tuple[tuple[int, UUID], ...] | None = None
    # Separately supplied source checks, never derived from model proposals.
    thesis_checks: tuple[ThesisCheck, ...] | None = None
    catalog_version: str | None = None
    catalog_locked_before_session: bool | None = None


def request_package(request: AssessmentRequest, inputs: EvidenceInputs) -> EvidencePackage:
    e1 = TranscriptEvidence.from_request(request)
    return EvidencePackage(session_id=request.session_id, thesis_id=request.thesis_id,
                           e1=e1, e2=inputs.actions, e3=inputs.sources)


def input_scope_issues(request: AssessmentRequest, inputs: EvidenceInputs) -> tuple[str, ...]:
    """Check source references before constructing the combined evidence package."""
    indices = {turn.turn_index for turn in request.transcript}
    for action in inputs.actions or ():
        if not isinstance(action, AIActionEvidence):
            return ("invalid_e2",)
        if (action.session_id, action.thesis_id) != (request.session_id, request.thesis_id):
            return ("e2_scope_mismatch",)
        if action.turn_index not in indices:
            return ("e2_turn_mismatch",)
    for source in inputs.sources or ():
        if not isinstance(source, ThesisEvidence):
            return ("invalid_e3",)
        if (source.session_id, source.thesis_id) != (request.session_id, request.thesis_id):
            return ("chunk_thesis_mismatch",)
        if not set(source.turn_indices) <= indices:
            return ("citation_turn_mismatch",)
    return ()


def evidence_issues(package: EvidencePackage, inputs: EvidenceInputs, *,
                    independent: bool = False) -> tuple[str, ...]:
    issues = []
    if not package.e1.turns:
        issues.append("missing_transcript")
    if package.e2 is None:
        issues.append("missing_e2")
    elif {action.turn_index for action in package.e2} != {t.turn_index for t in package.e1.turns}:
        issues.append("incomplete_e2")
    if package.e3 is None:
        issues.append("missing_e3")
    catalog = inputs.catalog
    if catalog is None:
        issues.append("missing_d1_catalog")
    elif ((catalog.session_id, catalog.thesis_id) != (package.session_id, package.thesis_id)
          or not set(catalog.chunk_ids) <= {item.chunk_id for item in package.e3 or ()}):
        issues.append("invalid_catalog_source")
    if independent and catalog is not None:
        if inputs.catalog_version is None or inputs.catalog_locked_before_session is not True:
            issues.append("catalog_lock_unverified")
        elif inputs.catalog_version != catalog.version:
            issues.append("catalog_version_mismatch")
    review = inputs.reviewed
    if independent and review is not None:
        issues.append("unexpected_review_snapshot")
    elif independent:
        pass
    elif review is None:
        issues.append("semantics_unverified")
    elif not isinstance(review, ReviewedSnapshot):
        issues.append("invalid_review_snapshot")
    elif review.package != package or review.catalog != catalog:
        issues.append("review_scope_mismatch")
    elif review.transcript_complete is not True:
        issues.append("transcript_not_complete")
    else:
        try:
            reviewed_report = SemanticAnalysis.model_validate_json(review.semantic_json)
        except (ValueError, TypeError):
            issues.append("invalid_review_snapshot")
        else:
            if (reviewed_report.session_id, reviewed_report.thesis_id) != (
                    package.session_id, package.thesis_id):
                issues.append("review_scope_mismatch")
    # A calibration review alone cannot attest to Backend session completion.
    session = inputs.session
    if session is None:
        issues.append("missing_backend_session")
    elif not isinstance(session, BackendSession):
        issues.append("invalid_backend_session")
    elif session.status != "COMPLETED" or not isinstance(session.ended_at, datetime):
        issues.append("backend_completion_unconfirmed")
    else:
        transcript = session.transcript
        if session.pending_turn_indices is None:
            issues.append("pending_state_unconfirmed")
        elif session.pending_turn_indices:
            issues.append("pending_turn")
        if transcript is None:
            issues.append("missing_backend_transcript")
        elif transcript.session_id != package.session_id:
            issues.append("session_mismatch")
        elif transcript.thesis_id != package.thesis_id:
            issues.append("thesis_mismatch")
        else:
            original = transcript.turns
            requested = package.e1.turns
            source_indices = tuple(t.turn_index for t in original)
            request_indices = tuple(t.turn_index for t in requested)
            if set(source_indices) != set(request_indices):
                issues.append("transcript_turns_mismatch")
            elif source_indices != request_indices:
                issues.append("transcript_order_mismatch")
            elif original != requested:
                issues.append("transcript_content_mismatch")
            if session.turn_ids is not None:
                indices = [index for index, _ in session.turn_ids]
                ids = [turn_id for _, turn_id in session.turn_ids]
                if (len(indices) != len(set(indices)) or len(ids) != len(set(ids))
                        or set(indices) != set(source_indices) or any(i.int == 0 for i in ids)):
                    issues.append("invalid_turn_ids")
    if any(not turn.question.strip() for turn in package.e1.turns):
        issues.append("invalid_question")
    # An empty answer does not establish whether a turn was answered.
    if any(not turn.answer.strip() for turn in package.e1.turns):
        issues.append("transcript_answer_unresolved")

    if package.e3:
        if inputs.chunks is None:
            issues.append("chunk_provenance_unverified")
        else:
            chunks = {}
            for chunk in inputs.chunks:
                if (not isinstance(chunk, StoredChunk) or chunk.chunk_id.int == 0
                        or chunk.thesis_id.int == 0 or chunk.chunk_id in chunks):
                    issues.append("invalid_chunk_records")
                    break
                chunks[chunk.chunk_id] = chunk
            links = set(inputs.citation_links or ())
            indices = {t.turn_index for t in package.e1.turns}
            if any(index not in indices or chunk_id not in chunks for index, chunk_id in links):
                issues.append("invalid_citation_links")
            for source in package.e3:
                record = chunks.get(source.chunk_id)
                if record is None or record.thesis_id != package.thesis_id:
                    issues.append("chunk_thesis_mismatch")
                elif (source.page_number is None or source.page_number != record.page_number
                      or source.content != record.content):
                    issues.append("chunk_content_mismatch")
                if source.turn_indices and inputs.citation_links is None:
                    issues.append("citation_provenance_unverified")
                elif any((index, source.chunk_id) not in links for index in source.turn_indices):
                    issues.append("citation_link_mismatch")
    if not independent and isinstance(review, ReviewedSnapshot) and review.turn_order != tuple(t.turn_index for t in package.e1.turns):
        issues.append("review_order_mismatch")
    return tuple(issues)
