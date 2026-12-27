"""Emit JSON strings from the real AI model. No AI server, LLM or database."""
import json
import platform
import sys
from pathlib import Path

import fastapi
import httpx
import pydantic
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "ai-service"))
from app.models.state import DomainContext, SharedState

data = dict(thesis_id="00000000-0000-4000-8000-000000000001", field="", topic="")
context = DomainContext(**data)
state = SharedState(session_id="00000000-0000-4000-8000-000000000002", thesis_id=data["thesis_id"])
api = fastapi.FastAPI()


@api.get("/fixture", response_model=DomainContext)
def fixture():
    return data


with TestClient(api) as client:
    response = client.get("/fixture")
    response.raise_for_status()

print(json.dumps({
    "versions": [platform.python_version(), pydantic.__version__, fastapi.__version__, httpx.__version__],
    "provided": sorted(context.model_fields_set),
    "dump": context.model_dump(),
    "default": context.model_dump_json(),
    "fastapi": response.text,
    "unset": context.model_dump_json(exclude_unset=True),
    "defaults": context.model_dump_json(exclude_defaults=True),
    "nullable": state.model_dump_json(),
    "excluded": state.model_dump_json(exclude_none=True),
    "invalid": DomainContext(**{**data, "thesis_id": "invalid"}).model_dump_json(),
}))
