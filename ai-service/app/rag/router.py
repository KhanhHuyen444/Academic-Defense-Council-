"""FastAPI router cho các endpoint RAG của Thái Bình (/rag/ingest, /rag/retrieve)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.rag.pipeline import IngestResponse, RetrieveResponse, ingest_document, retrieve_chunks

router = APIRouter(prefix="/rag", tags=["rag"])


class IngestRequest(BaseModel):
    thesis_id: str
    file_path: str


class RetrieveRequest(BaseModel):
    thesis_id: str
    query: str
    top_k: int = Field(default=4, ge=1, le=20)


@router.post("/ingest", response_model=IngestResponse)
def rag_ingest(payload: IngestRequest) -> IngestResponse:
    try:
        return ingest_document(thesis_id=payload.thesis_id, file_path=payload.file_path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"RAG ingest failed: {exc}") from exc


@router.post("/retrieve", response_model=RetrieveResponse)
def rag_retrieve(payload: RetrieveRequest) -> RetrieveResponse:
    try:
        return retrieve_chunks(
            thesis_id=payload.thesis_id,
            query=payload.query,
            top_k=payload.top_k,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"RAG retrieve failed: {exc}") from exc
