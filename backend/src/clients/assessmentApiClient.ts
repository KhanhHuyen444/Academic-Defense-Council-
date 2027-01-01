import { agents } from '../types/session.js';
import { isValidUuid } from '../utils/validation.js';
import { TECH_LOG_ERROR_CODES, type DefenseTechLogRecord } from './defenseApiClient.js';

export type AssessmentRequest = {
  session_id: string;
  thesis_id: string;
  transcript: { turn_index: number; agent_role: string; question: string; answer: string }[];
};
export type AssessmentLog = Omit<DefenseTechLogRecord, 'phase'> & { phase: 'ASSESSMENT' };
type Dimension = { score: 1 | 2 | 3 | 4 | 'NE-O' | 'NE-V'; evidence_turns: number[]; rationale: string };
const keys = ['D1','D2','D3','D4','D5'] as const;
type Dimensions = Record<typeof keys[number], Dimension>;

export class AssessmentError extends Error {
  constructor(readonly code: string, readonly logs: AssessmentLog[] = []) {
    super(code);
  }
}
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function exact(v: unknown, fields: readonly string[]): v is Record<string, unknown> {
  return object(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k));
}
function text(v: unknown): v is string {
  return typeof v === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(v);
}
function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2147483647;
}
function count(v: unknown) { return v === 0 || positive(v); }

// Optional service telemetry only. Never synthesize a model call from an HTTP request.
function readLogs(value: unknown): AssessmentLog[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.filter((v): v is AssessmentLog => {
    if (!object(v) || v.phase !== 'ASSESSMENT' || !isValidUuid(v.call_id) ||
        seen.has(v.call_id.toLowerCase()) || !positive(v.attempt) ||
        !text(v.model_name) || !v.model_name.trim() || !count(v.latency_ms) ||
        ![v.input_tokens,v.output_tokens].every(n => n === null || count(n)) ||
        v.agent_role != null || v.strategy != null ||
        !(v.status === 'SUCCESS' && v.error_code === null ||
          v.status === 'FAILED' && TECH_LOG_ERROR_CODES.some(c => c === v.error_code))) return false;
    seen.add(v.call_id.toLowerCase());
    return true;
  }).map(log => ({ ...log, agent_role: null, strategy: null }));
}

function validDimensions(v: unknown, indices: Set<number>): v is Dimensions {
  return exact(v, keys) && keys.every(k => {
    const d = v[k];
    return exact(d, ['score','evidence_turns','rationale']) &&
      [1,2,3,4,'NE-O','NE-V'].some(score => score === d.score) && text(d.rationale) &&
      Array.isArray(d.evidence_turns) && d.evidence_turns.every(i => positive(i) && indices.has(i)) &&
      new Set(d.evidence_turns).size === d.evidence_turns.length;
  });
}

export function createAssessmentApiClient(options: {
  baseUrl?: string; timeoutMs?: number; fetch?: typeof fetch;
} = {}) {
  async function evaluate(req: AssessmentRequest) {
    if (!exact(req, ['session_id','thesis_id','transcript']) ||
        !isValidUuid(req.session_id) || !isValidUuid(req.thesis_id) ||
        !Array.isArray(req.transcript) || !req.transcript.length ||
        !req.transcript.every((t,i) => exact(t,['turn_index','agent_role','question','answer']) &&
          positive(t.turn_index) && (i === 0 || t.turn_index > req.transcript[i-1].turn_index) &&
          agents.some(a => a === t.agent_role) && text(t.question) && t.question.trim() &&
          text(t.answer) && t.answer.trim())) throw new AssessmentError('INVALID_REQUEST');
    const indices = new Set(req.transcript.map(t => t.turn_index));
    const timeout = options.timeoutMs ?? 120000;
    let url: URL;
    try {
      url = new URL(options.baseUrl ?? process.env.AI_SERVICE_URL ?? '');
      if (!['http:','https:'].includes(url.protocol) || url.search || url.hash ||
          url.username || url.password || !positive(timeout)) throw new Error();
    } catch { throw new AssessmentError('CONFIGURATION_ERROR'); }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await (options.fetch ?? globalThis.fetch)(
        url.toString().replace(/\/+$/, '') + '/assessment/evaluate', {
          method: 'POST', redirect: 'manual', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(req),
        });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) throw new AssessmentError('TIMEOUT');
      const logs = readLogs(object(body) ? body.tech_logs : undefined);
      // Missing telemetry is allowed by §4.5. Only an explicit error.code === 'LLM_RATE_LIMIT'
      // with valid telemetry confirms a rate-limit rejection safe for bounded retry.
      if (response.status === 429 && (!object(body) ||
          !object(body.error) || body.error.code !== 'LLM_RATE_LIMIT' ||
          ('tech_logs' in body && (!Array.isArray(body.tech_logs) || body.tech_logs.length !== logs.length)))) {
        throw new AssessmentError('AMBIGUOUS_RATE_LIMIT', logs);
      }
      if (!response.ok) throw new AssessmentError('HTTP_' + response.status, logs);
      if (!object(body)) throw new AssessmentError('INVALID_RESPONSE');
      const { tech_logs, ...score } = body;
      if (!exact(score,['session_id','scorer_type','dimensions','overall_feedback']) ||
          !isValidUuid(score.session_id) || score.session_id.toLowerCase() !== req.session_id.toLowerCase() ||
          score.scorer_type !== 'AI_PRE_HITL' || !text(score.overall_feedback) ||
          !validDimensions(score.dimensions, indices)) throw new AssessmentError('INVALID_RESPONSE', logs);
      return { dimensions: score.dimensions, overall_feedback: score.overall_feedback, logs };
    } catch (error) {
      if (controller.signal.aborted) throw new AssessmentError('TIMEOUT');
      if (error instanceof AssessmentError) throw error;
      throw new AssessmentError('NETWORK_ERROR');
    } finally { clearTimeout(timer); }
  }

  async function checkHealth(timeoutMs = 3000): Promise<boolean> {
    let url: URL;
    try {
      url = new URL(options.baseUrl ?? process.env.AI_SERVICE_URL ?? '');
      if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash ||
          url.username || url.password || !positive(timeoutMs)) return false;
    } catch { return false; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await (options.fetch ?? globalThis.fetch)(
        url.toString().replace(/\/+$/, '') + '/health', {
          method: 'GET', redirect: 'manual', signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
      if (response.status !== 200) return false;
      const body: unknown = await response.json().catch(() => null);
      return object(body) && body.status === 'ok';
    } catch {
      return false;
    } finally { clearTimeout(timer); }
  }

  return { evaluate, checkHealth };
}
