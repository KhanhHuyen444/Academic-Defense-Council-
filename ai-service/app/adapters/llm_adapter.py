import email.utils
import logging
import os
import random
import re
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from abc import ABC, abstractmethod
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Type, TypeVar

from dotenv import load_dotenv
from pydantic import BaseModel, ValidationError

from app.models.state import AgentRole, LLMPhase, StrategyType, TechnicalLogRecord

TModel = TypeVar("TModel", bound=BaseModel)

logger = logging.getLogger("ai_service.llm")

_PLACEHOLDER_KEYS = {
    "",
    "your-personal-gemini-free-tier-key",
    "your-api-key",
    "changeme",
}

_TRANSIENT_STATUS_CODES = {429, 500, 502, 503, 504}
_AUTH_STATUS_CODES = {401, 403}


class LLMError(RuntimeError):
    """Lỗi nền tảng khi gọi LLM provider."""

    def __init__(self, message: str, *, error_code: str = "LLM_ERROR") -> None:
        super().__init__(message)
        self.error_code = error_code


class LLMConfigurationError(LLMError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="LLM_CONFIG_ERROR")


class LLMAuthenticationError(LLMError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="LLM_AUTH_ERROR")


class LLMBadRequestError(LLMError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="LLM_BAD_REQUEST")


class LLMTransientError(LLMError):
    def __init__(self, message: str, *, error_code: str = "LLM_TRANSIENT_ERROR") -> None:
        super().__init__(message, error_code=error_code)


class LLMTimeoutError(LLMTransientError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="LLM_TIMEOUT")


class LLMResponseValidationError(LLMError):
    def __init__(self, message: str) -> None:
        super().__init__(message, error_code="LLM_INVALID_RESPONSE")


class LLMResponse(BaseModel):
    call_id: str
    text: str
    model_name: str
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    latency_ms: int
    attempt: int = 1
    provider: Optional[str] = None
    total_tokens: Optional[int] = None


_versions = ContextVar("assessment_versions", default=None)


@contextmanager
def assessment_versions(prompt_version: str, rubric_version: str):
    """Include failures and retries without sharing request state across workers."""
    token = _versions.set((prompt_version, rubric_version))
    try:
        yield
    finally:
        _versions.reset(token)


class TechnicalLogger:
    """Bộ thu thập TechnicalLogRecord nội bộ cho mọi lần gọi và retry LLM."""

    def __init__(self) -> None:
        self._records: List[TechnicalLogRecord] = []

    def record(self, entry: TechnicalLogRecord) -> TechnicalLogRecord:
        versions = _versions.get()
        if versions and entry.phase == "ASSESSMENT_EVALUATION":
            entry = entry.model_copy(update={"prompt_version": versions[0],
                                             "rubric_version": versions[1]})
        self._records.append(entry)
        logger.info(
            "llm_call call_id=%s phase=%s model=%s attempt=%s status=%s latency_ms=%s "
            "input_tokens=%s output_tokens=%s total_tokens=%s provider=%s error_code=%s "
            "prompt_version=%s rubric_version=%s retry_count=%s",
            entry.call_id,
            entry.phase,
            entry.model_name,
            entry.attempt,
            entry.status,
            entry.latency_ms,
            entry.input_tokens,
            entry.output_tokens,
            entry.total_tokens,
            entry.provider,
            entry.error_code,
            entry.prompt_version,
            entry.rubric_version,
            entry.attempt - 1,
        )
        return entry

    def has_call(self, call_id: str) -> bool:
        return any(item.call_id == call_id for item in self._records)

    def annotate_versions(self, call_id: str, *, prompt_version: str, rubric_version: str) -> None:
        """Enrich the existing internal record without adding another call."""
        for idx in range(len(self._records) - 1, -1, -1):
            if self._records[idx].call_id == call_id:
                self._records[idx] = self._records[idx].model_copy(update={
                    "prompt_version": prompt_version, "rubric_version": rubric_version})
                return

    def mark_failed(
        self,
        call_id: str,
        *,
        error_code: str,
        attempt: Optional[int] = None,
    ) -> Optional[TechnicalLogRecord]:
        """Cập nhật bản ghi sẵn có của cùng một attempt sang FAILED để không ghi trùng token/latency."""
        for idx in range(len(self._records) - 1, -1, -1):
            existing = self._records[idx]
            if existing.call_id == call_id:
                updated = existing.model_copy(
                    update={
                        "status": "FAILED",
                        "error_code": error_code,
                        "attempt": attempt if attempt is not None else existing.attempt,
                    }
                )
                self._records[idx] = updated
                if updated.phase == "ASSESSMENT_EVALUATION":
                    logger.info("assessment_validation call_id=%s status=FAILED error_code=%s",
                                updated.call_id, updated.error_code)
                return updated
        return None

    @property
    def records(self) -> List[TechnicalLogRecord]:
        return list(self._records)


def load_ai_service_env() -> None:
    """Nạp biến môi trường từ ai-service/.env hoặc ../.env mà không ghi đè biến sẵn có."""
    ai_service_root = Path(__file__).resolve().parents[2]
    local_env = ai_service_root / ".env"
    parent_env = ai_service_root.parent / ".env"
    if local_env.is_file():
        load_dotenv(dotenv_path=local_env, override=False)
    if parent_env.is_file():
        load_dotenv(dotenv_path=parent_env, override=False)


def _extract_status_code(exc: Exception) -> Optional[int]:
    for attr in ("code", "status_code", "status"):
        val = getattr(exc, attr, None)
        if isinstance(val, int):
            return val
    resp = getattr(exc, "response", None)
    if resp is not None:
        sc = getattr(resp, "status_code", None)
        if isinstance(sc, int):
            return sc
    msg = str(exc)
    match = re.search(r"\b(400|401|403|404|429|500|502|503|504)\b", msg)
    return int(match.group(1)) if match else None


def _extract_retry_after_seconds(exc: Exception) -> Optional[float]:
    raw = getattr(exc, "retry_after", None)
    if raw is None:
        headers = getattr(exc, "headers", None)
        if headers is None and getattr(exc, "response", None) is not None:
            headers = getattr(exc.response, "headers", None)
        if isinstance(headers, dict):
            raw = headers.get("Retry-After") or headers.get("retry-after")
    if raw is None:
        return None

    if isinstance(raw, (int, float)):
        return max(0.0, float(raw))

    text = str(raw).strip()
    if not text:
        return None
    try:
        return max(0.0, float(text))
    except ValueError:
        try:
            dt = email.utils.parsedate_to_datetime(text)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            delta = (dt - datetime.now(timezone.utc)).total_seconds()
            return max(0.0, delta)
        except Exception:
            return None


def _classify_provider_exception(exc: Exception) -> LLMError:
    if isinstance(exc, LLMError):
        return exc

    msg = str(exc)
    lower = msg.lower()
    status_code = _extract_status_code(exc)

    if isinstance(exc, (TimeoutError,)):
        return LLMTimeoutError(f"LLM request timed out: {msg}")
    if any(tok in lower for tok in ("timeout", "timed out", "deadline_exceeded")):
        return LLMTimeoutError(f"LLM request timed out: {msg}")

    if status_code in _AUTH_STATUS_CODES or any(
        tok in lower
        for tok in ("api_key_invalid", "api key not valid", "permission_denied", "unauthenticated")
    ):
        return LLMAuthenticationError("Xác thực LLM provider thất bại")

    if status_code == 400 or "invalid_argument" in lower:
        return LLMBadRequestError(f"Yêu cầu tới LLM provider không hợp lệ: {msg}")

    if status_code == 404 or "not_found" in lower:
        return LLMConfigurationError(f"Model hoặc endpoint LLM không khả dụng (404): {msg}")

    if status_code in _TRANSIENT_STATUS_CODES or any(
        tok in lower
        for tok in (
            "resource_exhausted",
            "rate limit",
            "too many requests",
            "service unavailable",
            "internal error",
            "connection reset",
            "temporarily unavailable",
            "unavailable",
        )
    ):
        code = "LLM_RATE_LIMIT" if status_code == 429 or "resource_exhausted" in lower else "LLM_TRANSIENT_ERROR"
        return LLMTransientError(f"Lỗi tạm thời từ LLM provider: {msg}", error_code=code)

    return LLMError(f"Lỗi từ LLM provider: {msg}", error_code="LLM_PROVIDER_ERROR")


class BaseLLMAdapter(ABC):
    def __init__(self, technical_logger: Optional[TechnicalLogger] = None) -> None:
        self.technical_logger = technical_logger or TechnicalLogger()

    @abstractmethod
    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        json_mode: bool = False,
        response_schema: Optional[Type[BaseModel]] = None,
        *,
        phase: LLMPhase = "QUESTION_GENERATION",
        agent_role: Optional[AgentRole] = None,
        strategy: Optional[StrategyType] = None,
    ) -> LLMResponse:
        raise NotImplementedError

    def generate_structured(
        self,
        system_prompt: str,
        user_prompt: str,
        schema: Type[TModel],
        *,
        phase: LLMPhase = "QUESTION_GENERATION",
        agent_role: Optional[AgentRole] = None,
        strategy: Optional[StrategyType] = None,
    ) -> tuple[TModel, LLMResponse]:
        response = self.generate(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            json_mode=True,
            response_schema=schema,
            phase=phase,
            agent_role=agent_role,
            strategy=strategy,
        )
        raw_text = (response.text or "").strip()
        if not raw_text:
            updated = self.technical_logger.mark_failed(
                response.call_id,
                error_code="EMPTY_RESPONSE",
                attempt=response.attempt,
            )
            if updated is None:
                self.technical_logger.record(
                    TechnicalLogRecord(
                        call_id=response.call_id,
                        model_name=response.model_name,
                        input_tokens=response.input_tokens,
                        output_tokens=response.output_tokens,
                        latency_ms=response.latency_ms,
                        phase=phase,
                        attempt=response.attempt,
                        status="FAILED",
                        error_code="EMPTY_RESPONSE",
                        agent_role=agent_role,
                        strategy=strategy,
                    )
                )
            raise LLMResponseValidationError("LLM trả về nội dung rỗng")

        try:
            parsed = schema.model_validate_json(raw_text)
        except ValidationError as exc:
            updated = self.technical_logger.mark_failed(
                response.call_id,
                error_code="SCHEMA_VALIDATION_ERROR",
                attempt=response.attempt,
            )
            if updated is None:
                self.technical_logger.record(
                    TechnicalLogRecord(
                        call_id=response.call_id,
                        model_name=response.model_name,
                        input_tokens=response.input_tokens,
                        output_tokens=response.output_tokens,
                        latency_ms=response.latency_ms,
                        phase=phase,
                        attempt=response.attempt,
                        status="FAILED",
                        error_code="SCHEMA_VALIDATION_ERROR",
                        agent_role=agent_role,
                        strategy=strategy,
                    )
                )
            raise LLMResponseValidationError(f"JSON từ LLM không đúng schema: {exc}") from exc

        return parsed, response


class GeminiAdapter(BaseLLMAdapter):
    """Adapter cho Gemini SDK: đọc env, hỗ trợ JSON structured output, timeout và retry có backoff."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        model_name: Optional[str] = None,
        *,
        timeout_seconds: float = 20.0,
        max_retries: int = 2,
        max_total_attempts: Optional[int] = None,
        base_backoff_seconds: float = 1.0,
        jitter_seconds: float = 0.4,
        max_backoff_seconds: float = 12.0,
        client_factory: Optional[Callable[[str], Any]] = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        rng: Optional[random.Random] = None,
        technical_logger: Optional[TechnicalLogger] = None,
    ) -> None:
        super().__init__(technical_logger=technical_logger)
        load_ai_service_env()

        resolved_key = api_key if api_key is not None else os.getenv("LLM_API_KEY", "")
        resolved_model = model_name if model_name is not None else os.getenv("LLM_MODEL", "")

        self.api_key = resolved_key.strip()
        self.model_name = resolved_model.strip()

        if self.api_key in _PLACEHOLDER_KEYS:
            raise LLMConfigurationError("Thiếu LLM_API_KEY hợp lệ trong cấu hình môi trường")
        if not self.model_name:
            raise LLMConfigurationError("Thiếu LLM_MODEL trong cấu hình môi trường")

        self.timeout_seconds = timeout_seconds
        self.max_retries = max_retries
        self.max_total_attempts = max_total_attempts
        self._total_attempts_used = 0
        self.base_backoff_seconds = base_backoff_seconds
        self.jitter_seconds = jitter_seconds
        self.max_backoff_seconds = max_backoff_seconds
        self._client_factory = client_factory
        self._sleep = sleep_fn
        self._rng = rng or random.Random()

    def _build_client(self) -> Any:
        if self._client_factory is not None:
            return self._client_factory(self.api_key)
        from google import genai
        from google.genai import types

        timeout_ms = max(1000, int(self.timeout_seconds * 1000))
        return genai.Client(
            api_key=self.api_key,
            http_options=types.HttpOptions(timeout=timeout_ms),
        )

    def _compute_delay(self, attempt_index: int, exc: Exception) -> float:
        retry_after = _extract_retry_after_seconds(exc)
        if retry_after is not None:
            return min(retry_after, self.max_backoff_seconds)
        exp_delay = min(self.max_backoff_seconds, self.base_backoff_seconds * (2**attempt_index))
        jitter = self._rng.uniform(0.0, self.jitter_seconds) if self.jitter_seconds > 0 else 0.0
        return exp_delay + jitter

    def _execute_with_retry(
        self,
        system_prompt: str,
        user_prompt: str,
        json_mode: bool = False,
        response_schema: Optional[Type[BaseModel]] = None,
        *,
        phase: LLMPhase = "QUESTION_GENERATION",
        agent_role: Optional[AgentRole] = None,
        strategy: Optional[StrategyType] = None,
        log_on_success: bool = True,
    ) -> LLMResponse:
        from google.genai import types

        client = self._build_client()
        config_kwargs: Dict[str, Any] = {
            "system_instruction": system_prompt,
            "temperature": 0.25 if json_mode else 0.3,
        }
        if json_mode:
            config_kwargs["response_mime_type"] = "application/json"
            if response_schema is not None:
                config_kwargs["response_schema"] = response_schema

        config = types.GenerateContentConfig(**config_kwargs)
        total_attempts = 1 + max(0, self.max_retries)
        last_err: Optional[LLMError] = None

        for attempt_idx in range(total_attempts):
            if (
                self.max_total_attempts is not None
                and self._total_attempts_used >= self.max_total_attempts
            ):
                raise LLMError(
                    f"Đã đạt giới hạn cứng {self.max_total_attempts} lượt gọi API (kể cả retry)",
                    error_code="API_ATTEMPT_LIMIT_EXCEEDED",
                )
            self._total_attempts_used += 1
            call_id = str(uuid.uuid4())
            start = time.perf_counter()
            try:
                resp = client.models.generate_content(
                    model=self.model_name,
                    contents=user_prompt,
                    config=config,
                )
                latency_ms = int((time.perf_counter() - start) * 1000)
                text = getattr(resp, "text", None)
                usage = getattr(resp, "usage_metadata", None)
                input_tokens = getattr(usage, "prompt_token_count", None)
                output_tokens = getattr(usage, "candidates_token_count", None)
                total_tokens = getattr(usage, "total_token_count", None)
                if not isinstance(text, str) or not text.strip():
                    self.technical_logger.record(
                        TechnicalLogRecord(
                            call_id=call_id,
                            model_name=self.model_name,
                            provider="gemini",
                            total_tokens=total_tokens,
                            input_tokens=input_tokens,
                            output_tokens=output_tokens,
                            latency_ms=latency_ms,
                            phase=phase,
                            attempt=attempt_idx + 1,
                            status="FAILED",
                            error_code="EMPTY_RESPONSE",
                            agent_role=agent_role,
                            strategy=strategy,
                        )
                    )
                    raise LLMResponseValidationError("LLM trả về response rỗng")

                if log_on_success:
                    self.technical_logger.record(
                        TechnicalLogRecord(
                            call_id=call_id,
                            model_name=self.model_name,
                            provider="gemini",
                            total_tokens=total_tokens,
                            input_tokens=input_tokens,
                            output_tokens=output_tokens,
                            latency_ms=latency_ms,
                            phase=phase,
                            attempt=attempt_idx + 1,
                            status="SUCCESS",
                            agent_role=agent_role,
                            strategy=strategy,
                        )
                    )
                return LLMResponse(
                    call_id=call_id,
                    text=text,
                    model_name=self.model_name,
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    latency_ms=latency_ms,
                    attempt=attempt_idx + 1,
                    provider="gemini",
                    total_tokens=total_tokens,
                )
            except Exception as exc:
                latency_ms = int((time.perf_counter() - start) * 1000)
                classified = _classify_provider_exception(exc)
                last_err = classified

                # Không ghi log trùng nếu EMPTY_RESPONSE đã ghi phía trên
                if not isinstance(exc, LLMResponseValidationError):
                    self.technical_logger.record(
                        TechnicalLogRecord(
                            call_id=call_id,
                            model_name=self.model_name,
                            provider="gemini",
                            input_tokens=None,
                            output_tokens=None,
                            latency_ms=latency_ms,
                            phase=phase,
                            attempt=attempt_idx + 1,
                            status="FAILED",
                            error_code=classified.error_code,
                            agent_role=agent_role,
                            strategy=strategy,
                        )
                    )

                if not isinstance(classified, LLMTransientError):
                    raise classified

                if attempt_idx + 1 >= total_attempts:
                    raise classified

                delay = self._compute_delay(attempt_idx, exc)
                self._sleep(delay)

        assert last_err is not None
        raise last_err

    def generate(
        self,
        system_prompt: str,
        user_prompt: str,
        json_mode: bool = False,
        response_schema: Optional[Type[BaseModel]] = None,
        *,
        phase: LLMPhase = "QUESTION_GENERATION",
        agent_role: Optional[AgentRole] = None,
        strategy: Optional[StrategyType] = None,
    ) -> LLMResponse:
        return self._execute_with_retry(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            json_mode=json_mode,
            response_schema=response_schema,
            phase=phase,
            agent_role=agent_role,
            strategy=strategy,
            log_on_success=True,
        )

    def generate_structured(
        self,
        system_prompt: str,
        user_prompt: str,
        schema: Type[TModel],
        *,
        phase: LLMPhase = "QUESTION_GENERATION",
        agent_role: Optional[AgentRole] = None,
        strategy: Optional[StrategyType] = None,
    ) -> tuple[TModel, LLMResponse]:
        response = self._execute_with_retry(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            json_mode=True,
            response_schema=schema,
            phase=phase,
            agent_role=agent_role,
            strategy=strategy,
            log_on_success=False,
        )
        raw_text = (response.text or "").strip()
        try:
            parsed = schema.model_validate_json(raw_text)
        except ValidationError as exc:
            self.technical_logger.record(
                TechnicalLogRecord(
                    call_id=response.call_id,
                    model_name=response.model_name,
                    input_tokens=response.input_tokens,
                    output_tokens=response.output_tokens,
                    latency_ms=response.latency_ms,
                    phase=phase,
                    attempt=response.attempt,
                    status="FAILED",
                    error_code="SCHEMA_VALIDATION_ERROR",
                    agent_role=agent_role,
                    strategy=strategy,
                )
            )
            raise LLMResponseValidationError(f"JSON từ LLM không đúng schema: {exc}") from exc

        self.technical_logger.record(
            TechnicalLogRecord(
                call_id=response.call_id,
                model_name=response.model_name,
                input_tokens=response.input_tokens,
                output_tokens=response.output_tokens,
                latency_ms=response.latency_ms,
                phase=phase,
                attempt=response.attempt,
                status="SUCCESS",
                agent_role=agent_role,
                strategy=strategy,
            )
        )
        return parsed, response


def get_llm_adapter(
    technical_logger: Optional[TechnicalLogger] = None,
    *,
    max_total_attempts: Optional[int] = None,
) -> BaseLLMAdapter:
    load_ai_service_env()
    provider = os.getenv("LLM_PROVIDER", "").strip().lower()
    if provider == "gemini":
        return GeminiAdapter(
            technical_logger=technical_logger,
            max_total_attempts=max_total_attempts,
        )
    if not provider:
        raise LLMConfigurationError("Thiếu LLM_PROVIDER trong cấu hình môi trường")
    raise LLMConfigurationError(f"Unsupported LLM_PROVIDER: {provider}")
