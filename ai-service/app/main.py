import os
from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware

from app.adapters.llm_adapter import load_ai_service_env
from app.agents.router import (
    DefenseAPIError,
    defense_api_exception_response,
    format_defense_validation_error,
    router as defense_router,
)
from app.rag.router import (
    RAGAPIError,
    format_rag_validation_error,
    rag_api_exception_response,
    router as rag_router,
)
from app.assessment.dependencies import install_assessment_sources
from app.assessment.postgres_reader import PostgresProjectionReader
from app.assessment.router import router as assessment_router

load_ai_service_env()

app = FastAPI(title="Virtual Academic Defense Council - AI Service", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(DefenseAPIError)
async def handle_defense_api_error(_request: Request, exc: DefenseAPIError):
    return defense_api_exception_response(exc)


@app.exception_handler(RAGAPIError)
async def handle_rag_api_error(_request: Request, exc: RAGAPIError):
    return rag_api_exception_response(exc)


@app.exception_handler(RequestValidationError)
async def handle_request_validation_error(request: Request, exc: RequestValidationError):
    if request.url.path.startswith("/defense"):
        return format_defense_validation_error(request, exc.errors())
    if request.url.path.startswith("/rag"):
        return format_rag_validation_error(request, exc.errors())
    return await request_validation_exception_handler(request, exc)


app.include_router(rag_router)
app.include_router(defense_router)
app.include_router(assessment_router)

if os.getenv("DATABASE_URL", "").strip():
    install_assessment_sources(
        app,
        PostgresProjectionReader(),
        preview_v1=True,
        direct_pre_hitl=True,
    )


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "ai-service",
        "provider": os.getenv("LLM_PROVIDER", "gemini"),
        "model": os.getenv("LLM_MODEL", "gemini-2.5-flash-lite"),
    }
