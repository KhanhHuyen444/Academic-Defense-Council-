"""Composition points. No provider, database or environment access at import."""
from dataclasses import dataclass, replace
from typing import Annotated, Literal, Protocol
from uuid import UUID

from fastapi import Depends, FastAPI, Request

from ..adapters.llm_adapter import LLMConfigurationError, get_llm_adapter
from .llm_service import AssessmentService, AnalysisResult
from .publication import PublicationSource
from .request_mapping import EvidenceInputs, evidence_issues, input_scope_issues, request_package
from .schemas import AssessmentRequest


class EvidenceSource(Protocol):
    def load(self, *, session_id: UUID, thesis_id: UUID) -> EvidenceInputs:
        """Load scoped evidence independently of any model response."""
        ...


@dataclass(frozen=True)
class EvidenceProjection:
    """Internal read model. Versions are opaque identifiers from the trusted reader."""
    inputs: EvidenceInputs
    document_version: str
    chunk_versions: tuple[tuple[UUID, str], ...]
    citations: tuple[tuple[UUID, UUID], ...]  # turn_id, chunk_id


class ProjectionReader(Protocol):
    def read(self, *, session_id: UUID, thesis_id: UUID) -> EvidenceProjection:
        """Read a consistent snapshot, including all turns and cited chunks."""
        ...


@dataclass(frozen=True)
class ProjectedEvidenceSource:
    reader: ProjectionReader

    def load(self, *, session_id: UUID, thesis_id: UUID) -> EvidenceInputs:
        snapshot = self.reader.read(session_id=session_id, thesis_id=thesis_id)
        data = snapshot.inputs
        session = data.session
        if not session or not session.transcript or not session.turn_ids:
            raise ValueError("missing_turn_identity")
        transcript = session.transcript
        if (transcript.session_id, transcript.thesis_id) != (session_id, thesis_id):
            raise ValueError("snapshot_scope_mismatch")
        ids = dict(session.turn_ids)
        indices = tuple(t.turn_index for t in transcript.turns)
        if (indices != tuple(range(1, len(indices) + 1)) or set(ids) != set(indices)
                or len(session.turn_ids) != len(indices) or len(set(ids.values())) != len(ids)
                or any(not uid.int for uid in ids.values())):
            raise ValueError("invalid_turn_identity")
        versions = dict(snapshot.chunk_versions)
        if (not snapshot.document_version.strip() or len(versions) != len(snapshot.chunk_versions)
                or set(versions) != {c.chunk_id for c in data.chunks or ()}
                or any(c.thesis_id != thesis_id or versions[c.chunk_id] != snapshot.document_version
                       for c in data.chunks or ())):
            raise ValueError("invalid_document_version")
        expected = {(ids[i], source.chunk_id) for source in data.sources or ()
                    for i in source.turn_indices}
        if (len(set(snapshot.citations)) != len(snapshot.citations)
                or expected != set(snapshot.citations)
                or (data.citation_links is not None and
                    expected != {(ids[i], chunk) for i, chunk in data.citation_links})):
            raise ValueError("invalid_turn_citations")
        by_id = {uid: index for index, uid in ids.items()}
        links = tuple((by_id[uid], chunk) for uid, chunk in snapshot.citations)
        return replace(data, citation_links=links)


def install_assessment_sources(app: FastAPI, reader: ProjectionReader,
                               publication: PublicationSource | None = None, *,
                               preview_v1: bool = False,
                               direct_pre_hitl: bool = False) -> None:
    """Bind trusted readers at startup. Never store evidence or approvals on the app."""
    app.state.assessment_evidence = ProjectedEvidenceSource(reader)
    app.state.assessment_publication = publication
    app.state.assessment_preview = preview_v1 is True
    app.state.assessment_direct_pre_hitl = direct_pre_hitl is True


def get_evidence_source(request: Request) -> EvidenceSource | None:
    return getattr(request.app.state, "assessment_evidence", None)


def get_publication_source(request: Request) -> PublicationSource | None:
    return getattr(request.app.state, "assessment_publication", None)


def allow_direct_pre_hitl(request: Request) -> bool:
    """Runtime-only switch for direct AI_PRE_HITL emission when no PublicationSource override is set."""
    if get_publication_source in request.app.dependency_overrides:
        return False
    return getattr(request.app.state, "assessment_direct_pre_hitl", False) is True


def get_assessment_service(
    source: Annotated[EvidenceSource | None, Depends(get_evidence_source)],
    direct_pre_hitl: Annotated[bool, Depends(allow_direct_pre_hitl)] = False,
) -> AssessmentService | None:
    # Do not initialize a provider for an unconfigured evidence source.
    if source is None:
        return None
    try:
        # In direct runtime mode, disable Python-side retries so Node assessmentService
        # coordinates the single bounded retry budget (max 3 attempts total).
        adapter = get_llm_adapter()
        if direct_pre_hitl and hasattr(adapter, "max_retries"):
            adapter.max_retries = 0
        return AssessmentService(adapter)
    except LLMConfigurationError:
        return None


def get_assessment_mode() -> Literal["independent", "calibration"]:
    """Internal composition point. The HTTP request cannot select a mode."""
    return "independent"


def enable_preview(request: Request) -> bool:
    """Application-only calibration switch. Never a request field."""
    return getattr(request.app.state, "assessment_preview", False) is True


def analyze_request(request: AssessmentRequest, source: EvidenceSource | None,
                    service: AssessmentService | None, *, preview: bool = False,
                    independent: bool = False) -> AnalysisResult:
    """Internal outcomes only. Never convert a failed precondition to an academic NE."""
    try:
        if type(independent) is not bool or type(preview) is not bool:
            return AnalysisResult("invalid_request")
        request = AssessmentRequest.model_validate(request.model_dump())
    except (ValueError, TypeError, AttributeError):
        return AnalysisResult("invalid_request")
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
        scope_issues = input_scope_issues(request, inputs)
        if scope_issues:
            return AnalysisResult(scope_issues[0])
        package = request_package(request, inputs)
        issues = evidence_issues(package, inputs, independent=independent)
    except (ValueError, TypeError, AttributeError):
        return AnalysisResult("invalid_evidence")
    if issues:
        return AnalysisResult(issues[0], detail=",".join(issues))
    if service is None:
        return AnalysisResult("missing_service")
    return service.analyze(package, catalog=inputs.catalog, reviewed=inputs.reviewed,
                           preview_v1=preview, independent=independent,
                           inputs=inputs if independent else None)
