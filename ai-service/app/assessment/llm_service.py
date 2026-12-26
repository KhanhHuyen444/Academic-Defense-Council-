"""Synchronous, injected LLM adapter. No provider configuration, retries or publication."""
import json
from dataclasses import dataclass

from pydantic import ValidationError

from ..adapters.llm_adapter import BaseLLMAdapter, LLMResponse
from .evidence import EvidencePackage
from .llm_mapping import MappingResult, map_analysis
from .llm_schemas import SemanticAnalysis
from .llm_validation import ReferenceMismatch, ReviewedSnapshot
from .prompts import LockedCatalog, PROMPT_VERSION, PromptTooLarge, RUBRIC_VERSION, build_prompts


@dataclass(frozen=True)
class CallMetadata:
    call_id: str
    model_name: str
    input_tokens: int | None
    output_tokens: int | None
    latency_ms: int


@dataclass(frozen=True)
class AnalysisResult:
    status: str
    metadata: CallMetadata | None = None
    mapping: MappingResult | None = None
    detail: str | None = None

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

    def analyze(self, package: EvidencePackage, *, catalog: LockedCatalog | None = None,
                reviewed: ReviewedSnapshot | None = None, preview_v1: bool = False) -> AnalysisResult:
        if (not isinstance(package, EvidencePackage) or type(preview_v1) is not bool
                or (catalog is not None and not isinstance(catalog, LockedCatalog))
                or (reviewed is not None and not isinstance(reviewed, ReviewedSnapshot))):
            return AnalysisResult("invalid_input")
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
            response = self.adapter.generate(system_prompt=prompts.system, user_prompt=prompts.user,
                                             json_mode=True)
        except TimeoutError:
            return AnalysisResult("adapter_timeout")
        except Exception:
            # Adapter exception messages can contain private request data.
            return AnalysisResult("adapter_error")
        if not isinstance(response, LLMResponse):
            return AnalysisResult("invalid_adapter_response")
        meta = CallMetadata(response.call_id, response.model_name, response.input_tokens,
                            response.output_tokens, response.latency_ms)
        if not response.text.strip():
            return AnalysisResult("empty_response", meta)
        try:
            data = json.loads(response.text, object_pairs_hook=_unique_object, parse_constant=_reject_constant)
        except (ValueError, RecursionError):
            return AnalysisResult("invalid_json", meta)
        try:
            report = SemanticAnalysis.model_validate(data)
        except ValidationError:
            return AnalysisResult("invalid_schema", meta)
        try:
            mapping = map_analysis(package, report, catalog=catalog, reviewed=reviewed,
                                   preview_v1=preview_v1)
        except ReferenceMismatch as exc:
            return AnalysisResult("reference_error", meta, detail=str(exc))
        except ValueError:
            return AnalysisResult("inconsistent_evidence", meta)
        if mapping.blockers:
            conflict = any("conflict" in b or "overlap" in b for b in mapping.blockers)
            return AnalysisResult("conflict" if conflict else "incomplete", meta, mapping)
        return AnalysisResult("preview", meta, mapping)
