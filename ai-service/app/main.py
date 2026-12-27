import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.adapters.llm_adapter import load_ai_service_env

load_ai_service_env()

app = FastAPI(title="Virtual Academic Defense Council - AI Service", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "ai-service",
        "provider": os.getenv("LLM_PROVIDER", "gemini"),
        "model": os.getenv("LLM_MODEL", "gemini-2.5-flash-lite"),
    }
