"""Read-only PostgreSQL ProjectionReader matching backend/prisma/schema.prisma."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Callable, Sequence
from uuid import UUID

import psycopg

from ..rag.vector_store import get_database_url
from .dependencies import EvidenceProjection
from .evidence import AIActionEvidence, EvidenceTurn, StoredChunk, ThesisEvidence, TranscriptEvidence
from .prompts import LockedCatalog
from .request_mapping import BackendSession, EvidenceInputs

DEFAULT_CATALOG_ELEMENTS: tuple[str, ...] = (
    "Mục tiêu và phạm vi nghiên cứu",
    "Phương pháp nghiên cứu và dữ liệu thực nghiệm",
    "Kết quả, giới hạn và đóng góp của đề tài",
)

_STRATEGY_ACTIONS: dict[str, tuple[str, ...]] = {
    "OPENING": ("Câu hỏi mở",),
    "CLARIFY": ("Làm rõ",),
    "PROBE": ("Hỏi sâu",),
    "MOVE_ON": ("Chuyển vấn đề",),
}


def _as_uuid(value: Any) -> UUID:
    return value if isinstance(value, UUID) else UUID(str(value))


def _parse_json(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value


def _extract_catalog_elements(domain_context: Any) -> tuple[str, ...]:
    ctx = _parse_json(domain_context)
    if not isinstance(ctx, dict):
        return DEFAULT_CATALOG_ELEMENTS
    items: list[str] = []
    objectives = ctx.get("key_objectives")
    if isinstance(objectives, list):
        for obj in objectives:
            if isinstance(obj, str) and obj.strip():
                items.append(obj.strip())
    for key in ("topic", "methodology"):
        val = ctx.get(key)
        if isinstance(val, str) and val.strip() and val.strip() not in items:
            items.append(val.strip())
    return tuple(items) if items else DEFAULT_CATALOG_ELEMENTS


def _deterministic_document_version(thesis_id: UUID, created_at: Any, chunks: Sequence[StoredChunk]) -> str:
    h = hashlib.sha256()
    h.update(str(thesis_id).encode("utf-8"))
    if isinstance(created_at, datetime):
        h.update(created_at.isoformat().encode("utf-8"))
    for chunk in sorted(chunks, key=lambda c: str(c.chunk_id)):
        h.update(str(chunk.chunk_id).encode("utf-8"))
        h.update(str(chunk.page_number).encode("utf-8"))
    return f"doc-{h.hexdigest()[:16]}"


def _extract_cited_chunk_ids(evidence_chunks: Any) -> list[UUID]:
    raw = _parse_json(evidence_chunks)
    if not isinstance(raw, list):
        return []
    result: list[UUID] = []
    seen: set[UUID] = set()
    for item in raw:
        if not isinstance(item, dict) or "chunk_id" not in item:
            continue
        try:
            cid = _as_uuid(item["chunk_id"])
        except (ValueError, TypeError):
            continue
        if cid.int and cid not in seen:
            seen.add(cid)
            result.append(cid)
    return result


@dataclass(frozen=True)
class PostgresProjectionReader:
    """Reads defense_sessions, defense_turns, documents, and document_chunks."""

    connect_fn: Callable[[], Any] | None = None

    def _open_connection(self) -> Any:
        if self.connect_fn is not None:
            return self.connect_fn()
        return psycopg.connect(get_database_url())

    def read(self, *, session_id: UUID, thesis_id: UUID) -> EvidenceProjection:
        with self._open_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT s.id, s.thesis_id, s.status, s.ended_at, d.domain_context, d.created_at
                    FROM defense_sessions s
                    JOIN documents d ON d.id = s.thesis_id
                    WHERE s.id = %s AND s.thesis_id = %s
                    """,
                    (str(session_id), str(thesis_id)),
                )
                session_row = cur.fetchone()
                if session_row is None:
                    raise ValueError("session_not_found")

                _, _, status, ended_at, domain_context, doc_created_at = session_row

                cur.execute(
                    """
                    SELECT id, turn_index, agent_role, strategy, raw_ai_question, student_answer, evidence_chunks
                    FROM defense_turns
                    WHERE session_id = %s
                    ORDER BY turn_index ASC
                    """,
                    (str(session_id),),
                )
                turn_rows = cur.fetchall()

                answered_turns: list[EvidenceTurn] = []
                turn_ids: list[tuple[int, UUID]] = []
                actions: list[AIActionEvidence] = []
                unanswered_indices: list[int] = []
                cited_turns_by_chunk: dict[UUID, list[int]] = {}
                citations: list[tuple[UUID, UUID]] = []
                seen_citations: set[tuple[UUID, UUID]] = set()

                for row in turn_rows:
                    turn_id_raw, turn_index, agent_role, _strategy, raw_question, student_answer, ev_chunks = row
                    if not isinstance(student_answer, str) or not student_answer.strip():
                        unanswered_indices.append(int(turn_index))
                        continue
                    tid = _as_uuid(turn_id_raw)
                    idx = int(turn_index)
                    answered_turns.append(
                        EvidenceTurn(
                            turn_index=idx,
                            agent_role=agent_role,
                            question=raw_question,
                            answer=student_answer,
                        )
                    )
                    turn_ids.append((idx, tid))
                    actions.append(
                        AIActionEvidence(
                            session_id=session_id,
                            thesis_id=thesis_id,
                            turn_index=idx,
                            actions=_STRATEGY_ACTIONS.get(str(_strategy), ()),
                        )
                    )
                    for cid in _extract_cited_chunk_ids(ev_chunks):
                        pair = (tid, cid)
                        if pair not in seen_citations:
                            seen_citations.add(pair)
                            citations.append(pair)
                        cited_turns_by_chunk.setdefault(cid, []).append(idx)

                if not answered_turns:
                    raise ValueError("no_answered_turns")

                cited_ids = list(cited_turns_by_chunk.keys())
                chunk_rows: list[Any] = []
                if cited_ids:
                    cur.execute(
                        """
                        SELECT chunk_id, page_number, content
                        FROM document_chunks
                        WHERE thesis_id = %s AND chunk_id = ANY(%s)
                        ORDER BY page_number ASC, chunk_index ASC
                        """,
                        (str(thesis_id), [str(cid) for cid in cited_ids]),
                    )
                    chunk_rows = list(cur.fetchall())

                if not chunk_rows:
                    cur.execute(
                        """
                        SELECT chunk_id, page_number, content
                        FROM document_chunks
                        WHERE thesis_id = %s
                        ORDER BY page_number ASC, chunk_index ASC
                        LIMIT 4
                        """,
                        (str(thesis_id),),
                    )
                    chunk_rows = list(cur.fetchall())

                if not chunk_rows:
                    raise ValueError("missing_document_chunks")

        stored_chunks: list[StoredChunk] = []
        loaded_chunk_ids: set[UUID] = set()
        for chunk_id_raw, page_number, content in chunk_rows:
            cid = _as_uuid(chunk_id_raw)
            if cid in loaded_chunk_ids or not isinstance(content, str) or not content.strip():
                continue
            loaded_chunk_ids.add(cid)
            stored_chunks.append(
                StoredChunk(
                    thesis_id=thesis_id,
                    chunk_id=cid,
                    page_number=int(page_number),
                    content=content,
                )
            )

        if not stored_chunks:
            raise ValueError("missing_document_chunks")

        # Keep only citations whose chunks actually exist for this thesis_id.
        valid_citations = tuple((tid, cid) for tid, cid in citations if cid in loaded_chunk_ids)
        sources = tuple(
            ThesisEvidence(
                session_id=session_id,
                thesis_id=thesis_id,
                chunk_id=chunk.chunk_id,
                content=chunk.content,
                page_number=chunk.page_number,
                turn_indices=tuple(sorted(set(cited_turns_by_chunk.get(chunk.chunk_id, ())))),
            )
            for chunk in stored_chunks
        )

        document_version = _deterministic_document_version(thesis_id, doc_created_at, stored_chunks)
        chunk_versions = tuple((chunk.chunk_id, document_version) for chunk in stored_chunks)
        catalog = LockedCatalog(
            session_id=session_id,
            thesis_id=thesis_id,
            version=f"catalog-{document_version}",
            elements=_extract_catalog_elements(domain_context),
            chunk_ids=tuple(chunk.chunk_id for chunk in stored_chunks),
        )

        transcript = TranscriptEvidence(
            session_id=session_id,
            thesis_id=thesis_id,
            turns=tuple(answered_turns),
        )
        backend_session = BackendSession(
            status=status,
            ended_at=ended_at,
            transcript=transcript,
            pending_turn_indices=() if status == "COMPLETED" else tuple(unanswered_indices),
            turn_ids=tuple(turn_ids),
        )

        inputs = EvidenceInputs(
            actions=tuple(actions),
            sources=sources,
            catalog=catalog,
            reviewed=None,
            session=backend_session,
            chunks=tuple(stored_chunks),
            citation_links=None,
            thesis_checks=None,
            catalog_version=catalog.version,
            catalog_locked_before_session=True,
        )
        return EvidenceProjection(
            inputs=inputs,
            document_version=document_version,
            chunk_versions=chunk_versions,
            citations=valid_citations,
        )
