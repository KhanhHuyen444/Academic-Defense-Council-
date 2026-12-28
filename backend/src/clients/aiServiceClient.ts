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

export type AIServiceErrorCode = 'CONFIGURATION_ERROR' | 'INVALID_REQUEST' | 'TIMEOUT'
  | 'NETWORK_ERROR' | 'HTTP_4XX' | 'HTTP_5XX' | 'HTTP_ERROR' | 'INVALID_JSON'
  | 'INVALID_RESPONSE' | 'THESIS_ID_MISMATCH' | 'INVALID_DOMAIN_CONTEXT';

export class AIServiceError extends Error {
  constructor(readonly code: AIServiceErrorCode, readonly httpStatus?: number) {
    super(code);
    this.name = 'AIServiceError';
  }
}

interface ClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

const DEFAULT_TIMEOUT_MS = 120_000;

function endpoint(baseUrl: string | undefined): string {
  try {
    if (!baseUrl) throw new Error();
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      throw new Error();
    }
    return url.toString().replace(/\/+$/, '') + '/rag/ingest';
  } catch {
    throw new AIServiceError('CONFIGURATION_ERROR');
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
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
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      throw new AIServiceError('CONFIGURATION_ERROR');
    }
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
        throw new AIServiceError(code, response.status);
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
  return { ingestDocument };
}

export const { ingestDocument } = createAIServiceClient();
