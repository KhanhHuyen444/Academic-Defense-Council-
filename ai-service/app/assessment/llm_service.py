"""Synchronous, injected LLM adapter. No provider configuration, retries or publication."""
import json
from dataclasses import dataclass, replace

from pydantic import ValidationError

from ..adapters.llm_adapter import BaseLLMAdapter, LLMError, LLMResponse, assessment_versions
from ..models.state import LLMPhase
from .evidence import EvidencePackage
from .feedback import InternalFeedback, build_feedback, validate_feedback
from .llm_mapping import MappingResult, map_analysis
from .llm_schemas import SemanticAnalysis
from .llm_validation import ReferenceMismatch, ReviewedSnapshot
from .prompts import LockedCatalog, PROMPT_VERSION, PromptTooLarge, RUBRIC_VERSION, build_prompts
from .request_mapping import EvidenceInputs, evidence_issues


@dataclass(frozen=True)
class CallMetadata:
    call_id: str
    model_name: str
    input_tokens: int | None
    output_tokens: int | None
    latency_ms: int
    phase: LLMPhase
    attempt: int
    provider: str | None = None
    total_tokens: int | None = None
    prompt_version: str = PROMPT_VERSION
    rubric_version: str = RUBRIC_VERSION
    status: str = "SUCCESS"
    error_code: str | None = None

    @property
    def retry_count(self) -> int:
        return self.attempt - 1


@dataclass(frozen=True)
class AnalysisResult:
    status: str
    metadata: CallMetadata | None = None
    mapping: MappingResult | None = None
    detail: str | None = None
    error_code: str | None = None
    feedback: InternalFeedback | None = None

    @property
    def prompt_version(self):
        return PROMPT_VERSION

    @property
    def rubric_version(self):
        return RUBRIC_VERSION

    @property
    def official_eligible(self):
        return False


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(_):
    raise ValueError("Non-JSON constant")


class AssessmentService:
    def __init__(self, adapter: BaseLLMAdapter, *, max_chars: int | None = None):
        self.adapter = adapter
        self.max_chars = max_chars

    def _invalid_response(self, status: str, code: str, meta: CallMetadata) -> AnalysisResult:
        # The adapter already recorded the call. Update its record in place.
        self.adapter.technical_logger.mark_failed(meta.call_id, error_code=code,
                                                   attempt=meta.attempt)
        return AnalysisResult(status, replace(meta, status="FAILED", error_code=code), error_code=code)

    def analyze(self, package: EvidencePackage, *, catalog: LockedCatalog | None = None,
                reviewed: ReviewedSnapshot | None = None, preview_v1: bool = False,
                independent: bool = False, inputs: EvidenceInputs | None = None) -> AnalysisResult:
        if (not isinstance(package, EvidencePackage) or type(preview_v1) is not bool
                or type(independent) is not bool
                or (catalog is not None and not isinstance(catalog, LockedCatalog))
                or (reviewed is not None and not isinstance(reviewed, ReviewedSnapshot))):
            return AnalysisResult("invalid_input")
        if independent:
            if (not isinstance(inputs, EvidenceInputs) or reviewed is not None
                    or package.e4 is not None or package.e5 is not None
                    or catalog != inputs.catalog or package.e2 != inputs.actions
                    or package.e3 != inputs.sources):
                return AnalysisResult("invalid_independent_input")
            issues = evidence_issues(package, inputs, independent=True)
            if issues:
                return AnalysisResult(issues[0], detail=",".join(issues))
        try:
            EvidencePackage.model_validate(package.model_dump())
            if catalog is not None:
                LockedCatalog.model_validate(catalog.model_dump())
            prompts = build_prompts(package, catalog, max_chars=self.max_chars)
        except PromptTooLarge:
            return AnalysisResult("prompt_too_large")
        except (ValueError, TypeError):
            return AnalysisResult("invalid_input")
        if not package.e1.turns:
            return AnalysisResult("missing_transcript")

        try:
            with assessment_versions(PROMPT_VERSION, RUBRIC_VERSION):
                response = self.adapter.generate(
                    system_prompt=prompts.system, user_prompt=prompts.user,
                    json_mode=True, response_schema=SemanticAnalysis,
                    phase="ASSESSMENT_EVALUATION",
                )
        except TimeoutError:
            return AnalysisResult("adapter_timeout")
        except LLMError as exc:
            status = {
                "LLM_TIMEOUT": "adapter_timeout",
                "LLM_RATE_LIMIT": "adapter_rate_limit",
                "LLM_AUTH_ERROR": "adapter_auth_error",
                "LLM_CONFIG_ERROR": "adapter_configuration_error",
                "LLM_TRANSIENT_ERROR": "adapter_unavailable",
                "LLM_INVALID_RESPONSE": "adapter_invalid_response",
            }.get(exc.error_code, "adapter_error")
            return AnalysisResult(status, error_code=exc.error_code)
        except Exception:
            # Adapter exception messages can contain private request data.
            return AnalysisResult("adapter_error")
        if not isinstance(response, LLMResponse):
            return AnalysisResult("invalid_adapter_response")
        self.adapter.technical_logger.annotate_versions(response.call_id, prompt_version=PROMPT_VERSION,
                                                       rubric_version=RUBRIC_VERSION)
        meta = CallMetadata(response.call_id, response.model_name, response.input_tokens,
                            response.output_tokens, response.latency_ms,
                            "ASSESSMENT_EVALUATION", response.attempt,
                            provider=response.provider, total_tokens=response.total_tokens)
        if not response.text.strip():
            return self._invalid_response("empty_response", "EMPTY_RESPONSE", meta)
        try:
            data = json.loads(response.text, object_pairs_hook=_unique_object, parse_constant=_reject_constant)
        except (ValueError, RecursionError):
            return self._invalid_response("invalid_json", "INVALID_JSON", meta)
        try:
            report = SemanticAnalysis.model_validate(data)
        except ValidationError:
            return self._invalid_response("invalid_schema", "SCHEMA_VALIDATION_ERROR", meta)
        try:
            mapping = map_analysis(package, report, catalog=catalog, reviewed=reviewed,
                                   preview_v1=preview_v1, independent=independent,
                                   thesis_checks=inputs.thesis_checks if independent else None)
        except ReferenceMismatch as exc:
            return AnalysisResult("reference_error", meta, detail=str(exc))
        except ValueError:
            return AnalysisResult("inconsistent_evidence", meta)
        feedback = None
        if mapping.preview is not None:
            try:
                feedback = build_feedback(mapping.preview)
                validate_feedback(mapping.preview, feedback)
            except (ValueError, TypeError):
                return AnalysisResult("invalid_feedback", meta, mapping, error_code="INVALID_FEEDBACK")
        if mapping.blockers:
            conflict = any("conflict" in b or "overlap" in b for b in mapping.blockers)
            return AnalysisResult("conflict" if conflict else "incomplete", meta, mapping, feedback=feedback)
        if feedback is not None and feedback.status == "partial":
            return AnalysisResult("incomplete", meta, mapping, feedback=feedback)
        return AnalysisResult("independent_preview" if independent else "preview", meta, mapping,
                              feedback=feedback)
