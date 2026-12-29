import type { DomainContextDto } from '../dto/documentDto.js';
import { readDomainContext } from '../utils/domainContextValidation.js';
import { isValidUuid } from '../utils/validation.js';

export interface IngestRequest {
  thesis_id: string;
  file_path: string;
}

export interface IngestResponse {
  thesis_id: string;
  status: 'READY';
  total_pages: number;
  total_chunks: number;
  domain_context: DomainContextDto;
}

export const RAG_CONTRACT_ERROR_CODES = [
  'INVALID_INPUT',
  'INVALID_FILE_PATH',
  'FORBIDDEN_FILE_PATH',
  'FILE_NOT_FOUND',
  'INVALID_PDF',
  'RAG_EMPTY_CHUNKS',
  'LLM_RATE_LIMIT',
  'EMBEDDING_ERROR',
  'INTERNAL_ERROR',
  'INVALID_DOMAIN_CONTEXT',
  'RAG_THESIS_MISMATCH',
  'LLM_PROVIDER_ERROR',
  'RAG_DB_ERROR',
  'LLM_UNAVAILABLE',
  'LLM_PROVIDER_MISCONFIGURED',
  'LLM_TIMEOUT',
] as const;

export type RagContractErrorCode = (typeof RAG_CONTRACT_ERROR_CODES)[number];
const VALID_RAG_ERROR_CODES = new Set<string>(RAG_CONTRACT_ERROR_CODES);

export type AIServiceErrorCode = 'CONFIGURATION_ERROR' | 'INVALID_REQUEST' | 'TIMEOUT'
  | 'NETWORK_ERROR' | 'HTTP_4XX' | 'HTTP_5XX' | 'HTTP_ERROR' | 'INVALID_JSON'
  | 'INVALID_RESPONSE' | 'THESIS_ID_MISMATCH' | 'INVALID_DOMAIN_CONTEXT';

export class AIServiceError extends Error {
  constructor(
    readonly code: AIServiceErrorCode,
    readonly httpStatus?: number,
    readonly errorCode?: RagContractErrorCode,
  ) {
    super(code);
    this.name = 'AIServiceError';
  }
}

interface ClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

export const DEFAULT_INGEST_TIMEOUT_MS = 300_000;
const MAX_NODE_TIMER_MS = 2_147_483_647;
const DEFAULT_HEALTH_TIMEOUT_MS = 3_000;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

export function resolveIngestTimeoutMs(
  explicitTimeoutMs?: number,
  envValue: string | undefined = process.env.AI_SERVICE_INGEST_TIMEOUT_MS,
): number {
  if (explicitTimeoutMs !== undefined) {
    if (!Number.isSafeInteger(explicitTimeoutMs) || explicitTimeoutMs <= 0 || explicitTimeoutMs > MAX_NODE_TIMER_MS) {
      throw new AIServiceError('CONFIGURATION_ERROR');
    }
    return explicitTimeoutMs;
  }
  if (envValue === undefined || envValue.trim() === '') {
    return DEFAULT_INGEST_TIMEOUT_MS;
  }
  const trimmed = envValue.trim();
  if (!POSITIVE_INT_RE.test(trimmed)) {
    throw new AIServiceError('CONFIGURATION_ERROR');
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_NODE_TIMER_MS) {
    throw new AIServiceError('CONFIGURATION_ERROR');
  }
  return parsed;
}

function baseEndpoint(baseUrl: string | undefined): string {
  try {
    if (!baseUrl) throw new Error();
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      throw new Error();
    }
    return url.toString().replace(/\/+$/, '');
  } catch {
    throw new AIServiceError('CONFIGURATION_ERROR');
  }
}

function endpoint(baseUrl: string | undefined): string {
  return baseEndpoint(baseUrl) + '/rag/ingest';
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readRagErrorCode(value: unknown): RagContractErrorCode | undefined {
  if (!object(value) || !object(value.error)) return undefined;
  const code = value.error.code;
  if (typeof code !== 'string' || !VALID_RAG_ERROR_CODES.has(code)) return undefined;
  return code as RagContractErrorCode;
}

function parseResponse(value: unknown, thesisId: string): IngestResponse {
  if (!object(value) || !isValidUuid(value.thesis_id) || value.status !== 'READY' ||
      !positiveInteger(value.total_pages) || value.total_pages > 2_147_483_647 ||
      !positiveInteger(value.total_chunks)) {
    throw new AIServiceError('INVALID_RESPONSE');
  }
  if (value.thesis_id.toLowerCase() !== thesisId.toLowerCase()) {
    throw new AIServiceError('THESIS_ID_MISMATCH');
  }
  if (object(value.domain_context) && isValidUuid(value.domain_context.thesis_id) &&
      value.domain_context.thesis_id.toLowerCase() !== thesisId.toLowerCase()) {
    throw new AIServiceError('THESIS_ID_MISMATCH');
  }
  let context: DomainContextDto | null;
  try {
    context = readDomainContext(value.domain_context, thesisId);
  } catch {
    throw new AIServiceError('INVALID_DOMAIN_CONTEXT');
  }
  if (!context) throw new AIServiceError('INVALID_DOMAIN_CONTEXT');
  return {
    thesis_id: value.thesis_id, status: 'READY', total_pages: value.total_pages,
    total_chunks: value.total_chunks, domain_context: context,
  };
}

export function createAIServiceClient(options: ClientOptions = {}) {
  async function ingestDocument(thesisId: string, filePath: string): Promise<IngestResponse> {
    if (!isValidUuid(thesisId) || typeof filePath !== 'string' || !filePath.trim()) {
      throw new AIServiceError('INVALID_REQUEST');
    }
    const url = endpoint(options.baseUrl ?? process.env.AI_SERVICE_URL);
    const timeoutMs = resolveIngestTimeoutMs(options.timeoutMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const request: IngestRequest = { thesis_id: thesisId, file_path: filePath };
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request), signal: controller.signal, redirect: 'manual',
      });
      if (!response.ok) {
        const code = response.status >= 500 ? 'HTTP_5XX' : response.status >= 400 ? 'HTTP_4XX' : 'HTTP_ERROR';
        let errorCode: RagContractErrorCode | undefined;
        try {
          errorCode = readRagErrorCode(await response.json());
        } catch {
          if (controller.signal.aborted) throw new AIServiceError('TIMEOUT');
          // Malformed or non-JSON error body: fall back cleanly to HTTP_4XX/HTTP_5XX.
        }
        throw new AIServiceError(code, response.status, errorCode);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw new AIServiceError('TIMEOUT');
        if (error instanceof SyntaxError) throw new AIServiceError('INVALID_JSON');
        throw new AIServiceError('NETWORK_ERROR');
      }
      return parseResponse(payload, thesisId);
    } catch (error) {
      if (controller.signal.aborted) throw new AIServiceError('TIMEOUT');
      if (error instanceof AIServiceError) throw error;
      throw new AIServiceError('NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }
  async function checkHealth(timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS): Promise<boolean> {
    let url: string;
    try {
      url = baseEndpoint(options.baseUrl ?? process.env.AI_SERVICE_URL) + '/health';
    } catch {
      return false;
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      return false;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        redirect: 'manual',
      });
      if (!response.ok) return false;
      const payload: unknown = await response.json();
      return object(payload) && payload.status === 'ok';
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  const validateIngestConfig = () => {
    resolveIngestTimeoutMs(options.timeoutMs);
  };
  (ingestDocument as typeof ingestDocument & { validateConfig?: () => void }).validateConfig = validateIngestConfig;

  return { ingestDocument, checkHealth, validateIngestConfig };
}

export const { ingestDocument, checkHealth } = createAIServiceClient();
