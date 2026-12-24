import os
import time
import uuid
from abc import ABC, abstractmethod
from typing import Any, Dict, Optional
from pydantic import BaseModel


class LLMResponse(BaseModel):
    call_id: str
    text: str
    model_name: str
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    latency_ms: int


class BaseLLMAdapter(ABC):
    @abstractmethod
    def generate(self, system_prompt: str, user_prompt: str, json_mode: bool = False) -> LLMResponse:
        raise NotImplementedError


class GeminiAdapter(BaseLLMAdapter):
    """Adapter cho Gemini Free Tier (giai đoạn Demo). Cài sẵn retry cơ bản chống lỗi 429."""

    def __init__(self, api_key: Optional[str] = None, model_name: Optional[str] = None):
        self.api_key = api_key or os.getenv("LLM_API_KEY", "")
        self.model_name = model_name or os.getenv("LLM_MODEL", "gemini-2.5-flash-lite")

    def generate(self, system_prompt: str, user_prompt: str, json_mode: bool = False) -> LLMResponse:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=self.api_key)
        config_kwargs: Dict[str, Any] = {
            "system_instruction": system_prompt,
            "temperature": 0.3,
        }
        if json_mode:
            config_kwargs["response_mime_type"] = "application/json"

        last_err: Optional[Exception] = None
        for attempt in range(3):
            start = time.perf_counter()
            try:
                resp = client.models.generate_content(
                    model=self.model_name,
                    contents=user_prompt,
                    config=types.GenerateContentConfig(**config_kwargs),
                )
                latency_ms = int((time.perf_counter() - start) * 1000)
                usage = getattr(resp, "usage_metadata", None)
                return LLMResponse(
                    call_id=str(uuid.uuid4()),
                    text=resp.text or "",
                    model_name=self.model_name,
                    input_tokens=getattr(usage, "prompt_token_count", None),
                    output_tokens=getattr(usage, "candidates_token_count", None),
                    latency_ms=latency_ms,
                )
            except Exception as exc:
                last_err = exc
                time.sleep(1.5 * (attempt + 1))

        raise RuntimeError(f"LLM call failed after retries: {last_err}")


def get_llm_adapter() -> BaseLLMAdapter:
    provider = os.getenv("LLM_PROVIDER", "gemini").lower()
    if provider == "gemini":
        return GeminiAdapter()
    raise ValueError(f"Unsupported LLM_PROVIDER: {provider}")
