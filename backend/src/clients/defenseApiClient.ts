import type { DomainContextDto } from '../dto/documentDto.js';
import { agents, strategies, type AgentRole, type InputMode, type QuestionStrategy } from '../types/session.js';
import { readDomainContext } from '../utils/domainContextValidation.js';
import { isValidUuid } from '../utils/validation.js';

export const ANSWER_ASSESSMENTS = [
  'M1_ADEQUATE',
  'M2_PARTIAL',
  'M3_VAGUE',
  'M4_EVASIVE',
  'M5_CONTRADICTORY',
] as const;
export type AnswerAssessment = (typeof ANSWER_ASSESSMENTS)[number];

export const DEFENSE_CONTRACT_ERROR_CODES = [
  'INVALID_INPUT',
  'INVALID_STATE_SNAPSHOT',
  'STATE_ID_MISMATCH',
  'TURN_CONFLICT',
  'TURN_ALREADY_ANSWERED',
  'RAG_EMPTY_CHUNKS',
  'LLM_RATE_LIMIT',
  'INTERNAL_ERROR',
  'RAG_THESIS_MISMATCH',
  'INVALID_LLM_OUTPUT',
  'CITATION_VALIDATION_FAILED',
  'LLM_PROVIDER_ERROR',
  'RAG_RETRIEVAL_UNAVAILABLE',
  'LLM_UNAVAILABLE',
  'LLM_PROVIDER_MISCONFIGURED',
  'LLM_TIMEOUT',
] as const;
export type DefenseContractErrorCode = (typeof DEFENSE_CONTRACT_ERROR_CODES)[number];

export type TechLogPhase = 'QUESTION_GENERATION' | 'ANSWER_CLASSIFICATION';
export type TechLogStatus = 'SUCCESS' | 'FAILED';

// Allowlist aligned with error_code values emitted by ai-service/app/adapters/llm_adapter.py.
export const TECH_LOG_ERROR_CODES = [
  'LLM_ERROR',
  'LLM_CONFIG_ERROR',
  'LLM_AUTH_ERROR',
  'LLM_BAD_REQUEST',
  'LLM_TRANSIENT_ERROR',
  'LLM_RATE_LIMIT',
  'LLM_TIMEOUT',
  'LLM_INVALID_RESPONSE',
  'LLM_PROVIDER_ERROR',
  'EMPTY_RESPONSE',
  'SCHEMA_VALIDATION_ERROR',
  'API_ATTEMPT_LIMIT_EXCEEDED',
  'UNKNOWN_LLM_ERROR',
] as const;

export type TechLogErrorCode = (typeof TECH_LOG_ERROR_CODES)[number];

export interface DefenseEvidenceChunk {
  chunk_id: string;
  page_number: number;
  snippet: string;
}

export interface DefenseRetrievedChunk {
  chunk_id: string;
  page_number: number;
  content: string;
  score: number;
}

export interface DefenseTurnRecord {
  turn_id: string;
  turn_index: number;
  agent_role: AgentRole;
  strategy: QuestionStrategy;
  raw_ai_question: string;
  student_answer: string | null;
  evidence_chunks: DefenseEvidenceChunk[];
}

export interface DefenseSharedState {
  session_id: string;
  thesis_id: string;
  condition: 'C';
  turn_index: number;
  current_topic: string;
  current_agent: AgentRole;
  followups_on_current_topic: number;
  max_followups_per_topic: number;
  covered_topics: string[];
  asked_topics: string[];
  resolved_topics: string[];
  unresolved_issues: string[];
  history: DefenseTurnRecord[];
  domain_context: DomainContextDto;
  last_retrieved_chunks: DefenseRetrievedChunk[];
  last_retrieval_query: string;
}

export interface DefenseStateSnapshot {
  schema_version: 1;
  current_turn_id: string;
  state: DefenseSharedState;
}

export interface DefenseTechLog {
  call_id: string;
  model_name: string;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number;
}

export interface DefenseTechLogRecord extends DefenseTechLog {
  phase: TechLogPhase;
  attempt: number;
  status: TechLogStatus;
  error_code: TechLogErrorCode | null;
  agent_role: AgentRole | null;
  strategy: QuestionStrategy | null;
}

export interface DefenseStartRequest {
  session_id: string;
  thesis_id: string;
  condition: 'C';
  max_followups_per_topic: number;
  domain_context: DomainContextDto;
}

export interface DefenseStartResponse {
  session_id: string;
  turn_id: string;
  turn_index: number;
  agent_role: AgentRole;
  strategy: QuestionStrategy;
  raw_ai_question: string;
  evidence_chunks: DefenseEvidenceChunk[];
  tech_log: DefenseTechLog;
  tech_logs: DefenseTechLogRecord[];
  state_snapshot: DefenseStateSnapshot;
}

export interface DefenseRespondRequest {
  session_id: string;
  thesis_id: string;
  turn_id: string;
  student_answer: string;
  input_mode: InputMode;
  state_snapshot: DefenseStateSnapshot;
}

export interface DefenseRespondResponse {
  session_id: string;
  next_turn_id: string;
  turn_index: number;
  should_end_session: false;
  answer_assessment: AnswerAssessment;
  strategy: QuestionStrategy;
  agent_role: AgentRole;
  raw_ai_question: string;
  evidence_chunks: DefenseEvidenceChunk[];
  tech_log: DefenseTechLog;
  tech_logs: DefenseTechLogRecord[];
  state_snapshot: DefenseStateSnapshot;
}

export type DefenseApiErrorCode =
  | 'CONFIGURATION_ERROR'
  | 'INVALID_REQUEST'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'HTTP_4XX'
  | 'HTTP_5XX'
  | 'HTTP_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE'
  | 'ID_MISMATCH'
  | 'INVALID_STATE_SNAPSHOT'
  | 'INVALID_CITATION'
  | 'INVALID_TECH_LOG';

export class DefenseApiError extends Error {
  constructor(
    readonly code: DefenseApiErrorCode,
    readonly httpStatus?: number,
    readonly errorCode?: DefenseContractErrorCode,
    readonly techLogs: DefenseTechLogRecord[] = [],
  ) {
    super(code);
    this.name = 'DefenseApiError';
  }
}

interface DefenseClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

const DEFAULT_TIMEOUT_MS = 120_000;
// Must stay aligned with DEFAULT_MAX_RAG_CHUNKS and DEFAULT_MAX_CHARS_PER_CHUNK
// in ai-service/app/agents/prompts.py (prepare_rag_chunks).
const PYTHON_MAX_RAG_CHUNKS = 4;
const PYTHON_MAX_CHARS_PER_CHUNK = 700;
const VALID_AGENTS = new Set<string>(agents);
const VALID_STRATEGIES = new Set<string>(strategies);
const VALID_ASSESSMENTS = new Set<string>(ANSWER_ASSESSMENTS);
const VALID_DEFENSE_ERROR_CODES = new Set<string>(DEFENSE_CONTRACT_ERROR_CODES);
const VALID_PHASES = new Set<string>(['QUESTION_GENERATION', 'ANSWER_CLASSIFICATION']);
const VALID_STATUSES = new Set<string>(['SUCCESS', 'FAILED']);
const VALID_TECH_LOG_ERROR_CODES = new Set<string>(TECH_LOG_ERROR_CODES);
const REQUIRED_SHARED_STATE_KEYS = [
  'session_id',
  'thesis_id',
  'condition',
  'turn_index',
  'current_topic',
  'current_agent',
  'followups_on_current_topic',
  'max_followups_per_topic',
  'covered_topics',
  'asked_topics',
  'resolved_topics',
  'unresolved_issues',
  'history',
  'domain_context',
  'last_retrieved_chunks',
  'last_retrieval_query',
] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
  return isSafeInt(value) && value >= 0;
}

function isNullableNonNegativeInt(value: unknown): value is number | null {
  return value === null || isNonNegativeInt(value);
}

function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const item of value) {
    if (typeof item !== 'string') return false;
  }
  return true;
}

function isAgentRole(value: unknown): value is AgentRole {
  return typeof value === 'string' && VALID_AGENTS.has(value);
}

function isStrategy(value: unknown): value is QuestionStrategy {
  return typeof value === 'string' && VALID_STRATEGIES.has(value);
}

function isAssessment(value: unknown): value is AnswerAssessment {
  return typeof value === 'string' && VALID_ASSESSMENTS.has(value);
}

function sameUuid(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const LABELED_PII_RE = /(?:^|(?<=[\s\],;]))((?:sinh\s*viên\s*thực\s*hiện|tác\s*giả|học\s*viên|người\s*thực\s*hiện|giảng\s*viên\s*hướng\s*dẫn|gvhd|mssv|mã\s*sinh\s*viên|mã\s*số\s*sinh\s*viên)\s*:\s*)([^,;\n]+)/gim;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE = /(?<!\d)(?:\+84|0)(?:[\s.-]?\d){8,10}(?!\d)/g;

function sanitizePiiLikePython(text: string): string {
  return text
    .replace(LABELED_PII_RE, '$1[ĐÃ ẨN ĐỊNH DANH]')
    .replace(EMAIL_RE, '[ĐÃ ẨN EMAIL]')
    .replace(PHONE_RE, '[ĐÃ ẨN SĐT]');
}

function sameEvidenceChunks(a: DefenseEvidenceChunk[], b: DefenseEvidenceChunk[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      !sameUuid(a[i].chunk_id, b[i].chunk_id) ||
      a[i].page_number !== b[i].page_number ||
      a[i].snippet !== b[i].snippet
    ) {
      return false;
    }
  }
  return true;
}

function sameTurnRecord(a: DefenseTurnRecord, b: DefenseTurnRecord, expectedAnswer?: string | null): boolean {
  const answer = expectedAnswer !== undefined ? expectedAnswer : a.student_answer;
  return (
    sameUuid(a.turn_id, b.turn_id) &&
    a.turn_index === b.turn_index &&
    a.agent_role === b.agent_role &&
    a.strategy === b.strategy &&
    a.raw_ai_question === b.raw_ai_question &&
    b.student_answer === answer &&
    sameEvidenceChunks(a.evidence_chunks, b.evidence_chunks)
  );
}

function sameDomainContext(a: DomainContextDto, b: DomainContextDto): boolean {
  if (
    !sameUuid(a.thesis_id, b.thesis_id) ||
    a.field !== b.field ||
    a.topic !== b.topic ||
    a.methodology !== b.methodology ||
    a.summary !== b.summary ||
    a.technologies.length !== b.technologies.length ||
    a.key_objectives.length !== b.key_objectives.length
  ) {
    return false;
  }
  for (let i = 0; i < a.technologies.length; i++) {
    if (a.technologies[i] !== b.technologies[i]) return false;
  }
  for (let i = 0; i < a.key_objectives.length; i++) {
    if (a.key_objectives[i] !== b.key_objectives[i]) return false;
  }
  return true;
}

function endpoint(baseUrl: string | undefined, path: '/defense/start' | '/defense/respond'): string {
  try {
    if (!baseUrl) throw new Error();
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      throw new Error();
    }
    return url.toString().replace(/\/+$/, '') + path;
  } catch {
    throw new DefenseApiError('CONFIGURATION_ERROR');
  }
}

function parseEvidenceChunks(value: unknown, errorCode: DefenseApiErrorCode = 'INVALID_CITATION'): DefenseEvidenceChunk[] {
  if (!Array.isArray(value)) throw new DefenseApiError(errorCode);
  const chunks: DefenseEvidenceChunk[] = [];
  for (const item of value) {
    if (!isObject(item) || !isValidUuid(item.chunk_id) || !isPositiveInt(item.page_number) || !isNonEmptyString(item.snippet)) {
      throw new DefenseApiError(errorCode);
    }
    chunks.push({
      chunk_id: item.chunk_id,
      page_number: item.page_number,
      snippet: item.snippet.trim(),
    });
  }
  return chunks;
}

function parseRetrievedChunks(value: unknown): DefenseRetrievedChunk[] {
  if (!Array.isArray(value) || value.length === 0) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  const chunks: DefenseRetrievedChunk[] = [];
  for (const item of value) {
    if (
      !isObject(item) ||
      !isValidUuid(item.chunk_id) ||
      !isPositiveInt(item.page_number) ||
      !isNonEmptyString(item.content) ||
      typeof item.score !== 'number' ||
      !Number.isFinite(item.score)
    ) {
      throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
    }
    chunks.push({
      chunk_id: item.chunk_id,
      page_number: item.page_number,
      content: item.content,
      score: item.score,
    });
  }
  return chunks;
}

function parseTurnRecord(value: unknown): DefenseTurnRecord {
  if (
    !isObject(value) ||
    !isValidUuid(value.turn_id) ||
    !isPositiveInt(value.turn_index) ||
    !isAgentRole(value.agent_role) ||
    !isStrategy(value.strategy) ||
    !isNonEmptyString(value.raw_ai_question) ||
    !Object.hasOwn(value, 'student_answer') ||
    (value.student_answer !== null && typeof value.student_answer !== 'string') ||
    !Object.hasOwn(value, 'evidence_chunks')
  ) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  const evidence_chunks = parseEvidenceChunks(value.evidence_chunks, 'INVALID_STATE_SNAPSHOT');
  return {
    turn_id: value.turn_id,
    turn_index: value.turn_index,
    agent_role: value.agent_role,
    strategy: value.strategy,
    raw_ai_question: value.raw_ai_question,
    student_answer: value.student_answer,
    evidence_chunks,
  };
}

function parseTechLog(value: unknown): DefenseTechLog {
  if (
    !isObject(value) ||
    !isValidUuid(value.call_id) ||
    !isNonEmptyString(value.model_name) ||
    !Object.hasOwn(value, 'input_tokens') ||
    !Object.hasOwn(value, 'output_tokens') ||
    !isNullableNonNegativeInt(value.input_tokens) ||
    !isNullableNonNegativeInt(value.output_tokens) ||
    !isNonNegativeInt(value.latency_ms)
  ) {
    throw new DefenseApiError('INVALID_TECH_LOG');
  }
  return {
    call_id: value.call_id,
    model_name: value.model_name,
    input_tokens: value.input_tokens,
    output_tokens: value.output_tokens,
    latency_ms: value.latency_ms,
  };
}

function parseSingleTechLogRecord(value: unknown): DefenseTechLogRecord | null {
  if (
    !isObject(value) ||
    !isValidUuid(value.call_id) ||
    !isNonEmptyString(value.model_name) ||
    !Object.hasOwn(value, 'input_tokens') ||
    !Object.hasOwn(value, 'output_tokens') ||
    !isNullableNonNegativeInt(value.input_tokens) ||
    !isNullableNonNegativeInt(value.output_tokens) ||
    !isNonNegativeInt(value.latency_ms) ||
    typeof value.phase !== 'string' ||
    !VALID_PHASES.has(value.phase) ||
    !isPositiveInt(value.attempt) ||
    typeof value.status !== 'string' ||
    !VALID_STATUSES.has(value.status) ||
    !Object.hasOwn(value, 'error_code') ||
    (value.error_code !== null && typeof value.error_code !== 'string') ||
    !Object.hasOwn(value, 'agent_role') ||
    (value.agent_role !== null && !isAgentRole(value.agent_role)) ||
    !Object.hasOwn(value, 'strategy') ||
    (value.strategy !== null && !isStrategy(value.strategy))
  ) {
    return null;
  }
  const errorCode: TechLogErrorCode | null =
    value.error_code === null
      ? null
      : VALID_TECH_LOG_ERROR_CODES.has(value.error_code)
        ? (value.error_code as TechLogErrorCode)
        : 'UNKNOWN_LLM_ERROR';
  return {
    call_id: value.call_id,
    model_name: value.model_name,
    input_tokens: value.input_tokens,
    output_tokens: value.output_tokens,
    latency_ms: value.latency_ms,
    phase: value.phase as TechLogPhase,
    attempt: value.attempt,
    status: value.status as TechLogStatus,
    error_code: errorCode,
    agent_role: value.agent_role,
    strategy: value.strategy,
  };
}

function parseTechLogsStrict(
  value: unknown,
  techLog: DefenseTechLog,
  requireClassification: boolean,
): DefenseTechLogRecord[] {
  if (!Array.isArray(value) || value.length === 0) throw new DefenseApiError('INVALID_TECH_LOG');
  const records: DefenseTechLogRecord[] = [];
  const seenCallIds = new Set<string>();
  let matchedQuestionLog = false;
  let hasClassifierSuccess = false;

  for (const item of value) {
    const parsed = parseSingleTechLogRecord(item);
    if (!parsed) throw new DefenseApiError('INVALID_TECH_LOG');
    const key = parsed.call_id.toLowerCase();
    if (seenCallIds.has(key)) throw new DefenseApiError('INVALID_TECH_LOG');
    seenCallIds.add(key);
    records.push(parsed);

    if (sameUuid(parsed.call_id, techLog.call_id)) {
      if (
        parsed.phase !== 'QUESTION_GENERATION' ||
        parsed.status !== 'SUCCESS' ||
        parsed.model_name !== techLog.model_name ||
        parsed.input_tokens !== techLog.input_tokens ||
        parsed.output_tokens !== techLog.output_tokens ||
        parsed.latency_ms !== techLog.latency_ms
      ) {
        throw new DefenseApiError('INVALID_TECH_LOG');
      }
      matchedQuestionLog = true;
    }
    if (parsed.phase === 'ANSWER_CLASSIFICATION' && parsed.status === 'SUCCESS') {
      hasClassifierSuccess = true;
    }
  }

  if (!matchedQuestionLog) throw new DefenseApiError('INVALID_TECH_LOG');
  if (requireClassification && !hasClassifierSuccess) throw new DefenseApiError('INVALID_TECH_LOG');
  return records;
}

function parseErrorTechLogs(value: unknown): DefenseTechLogRecord[] {
  if (!Array.isArray(value)) return [];
  const records: DefenseTechLogRecord[] = [];
  const seenCallIds = new Set<string>();
  for (const item of value) {
    const parsed = parseSingleTechLogRecord(item);
    if (!parsed) continue;
    const key = parsed.call_id.toLowerCase();
    if (seenCallIds.has(key)) continue;
    seenCallIds.add(key);
    records.push(parsed);
  }
  return records;
}

function readDefenseErrorBody(value: unknown): {
  errorCode?: DefenseContractErrorCode;
  techLogs: DefenseTechLogRecord[];
} {
  if (!isObject(value)) return { techLogs: [] };
  let errorCode: DefenseContractErrorCode | undefined;
  if (isObject(value.error) && typeof value.error.code === 'string' && VALID_DEFENSE_ERROR_CODES.has(value.error.code)) {
    errorCode = value.error.code as DefenseContractErrorCode;
  }
  const techLogs = parseErrorTechLogs(value.tech_logs);
  return { errorCode, techLogs };
}

interface SnapshotExpectations {
  expectedSessionId: string;
  expectedThesisId: string;
  expectedCurrentTurnId: string;
  expectedTurnIndex?: number;
  expectedAgentRole?: AgentRole;
  expectedStrategy?: QuestionStrategy;
  expectedQuestion?: string;
}

function parseStateSnapshot(value: unknown, expect: SnapshotExpectations): DefenseStateSnapshot {
  if (!isObject(value) || value.schema_version !== 1 || !isValidUuid(value.current_turn_id) || !isObject(value.state)) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  if (!sameUuid(value.current_turn_id, expect.expectedCurrentTurnId)) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }

  const rawState = value.state;
  for (const key of REQUIRED_SHARED_STATE_KEYS) {
    if (!Object.hasOwn(rawState, key)) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }

  if (
    !isValidUuid(rawState.session_id) ||
    !isValidUuid(rawState.thesis_id) ||
    rawState.condition !== 'C' ||
    !isPositiveInt(rawState.turn_index) ||
    !isNonEmptyString(rawState.current_topic) ||
    !isAgentRole(rawState.current_agent) ||
    !isNonNegativeInt(rawState.followups_on_current_topic) ||
    !isPositiveInt(rawState.max_followups_per_topic) ||
    rawState.max_followups_per_topic > 3 ||
    rawState.followups_on_current_topic > rawState.max_followups_per_topic ||
    !isStringArray(rawState.covered_topics) ||
    !isStringArray(rawState.asked_topics) ||
    !isStringArray(rawState.resolved_topics) ||
    !isStringArray(rawState.unresolved_issues) ||
    !Array.isArray(rawState.history) ||
    rawState.history.length === 0 ||
    !isNonEmptyString(rawState.last_retrieval_query)
  ) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }

  if (!sameUuid(rawState.session_id, expect.expectedSessionId) || !sameUuid(rawState.thesis_id, expect.expectedThesisId)) {
    throw new DefenseApiError('ID_MISMATCH');
  }

  let domainContext: DomainContextDto | null;
  try {
    domainContext = readDomainContext(rawState.domain_context, expect.expectedThesisId);
  } catch {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  if (!domainContext) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');

  const retrievedChunks = parseRetrievedChunks(rawState.last_retrieved_chunks);
  const history: DefenseTurnRecord[] = [];
  const seenTurnIds = new Set<string>();
  for (let i = 0; i < rawState.history.length; i++) {
    const turn = parseTurnRecord(rawState.history[i]);
    if (turn.turn_index !== i + 1) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
    const tidKey = turn.turn_id.toLowerCase();
    if (seenTurnIds.has(tidKey)) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
    seenTurnIds.add(tidKey);
    if (i < rawState.history.length - 1) {
      if (!isNonEmptyString(turn.student_answer)) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
    } else if (turn.student_answer !== null) {
      throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
    }
    history.push(turn);
  }

  if (rawState.turn_index !== history.length) throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  if (expect.expectedTurnIndex !== undefined && rawState.turn_index !== expect.expectedTurnIndex) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }

  const latestTurn = history[history.length - 1];
  if (!sameUuid(latestTurn.turn_id, value.current_turn_id) || latestTurn.agent_role !== rawState.current_agent) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  if (expect.expectedAgentRole !== undefined && latestTurn.agent_role !== expect.expectedAgentRole) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  if (expect.expectedStrategy !== undefined && latestTurn.strategy !== expect.expectedStrategy) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  if (expect.expectedQuestion !== undefined && latestTurn.raw_ai_question !== expect.expectedQuestion) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }

  return {
    schema_version: 1,
    current_turn_id: value.current_turn_id,
    state: {
      session_id: rawState.session_id,
      thesis_id: rawState.thesis_id,
      condition: 'C',
      turn_index: rawState.turn_index,
      current_topic: rawState.current_topic,
      current_agent: rawState.current_agent,
      followups_on_current_topic: rawState.followups_on_current_topic,
      max_followups_per_topic: rawState.max_followups_per_topic,
      covered_topics: [...rawState.covered_topics],
      asked_topics: [...rawState.asked_topics],
      resolved_topics: [...rawState.resolved_topics],
      unresolved_issues: [...rawState.unresolved_issues],
      history,
      domain_context: domainContext,
      last_retrieved_chunks: retrievedChunks,
      last_retrieval_query: rawState.last_retrieval_query,
    },
  };
}

function prepareEffectiveSentChunks(
  retrievedChunks: DefenseRetrievedChunk[],
): Map<string, { page_number: number; effective_content: string }> {
  // Mirrors prepare_rag_chunks() in ai-service/app/agents/prompts.py:
  // top 4 by descending score -> sanitize PII -> trim -> slice 700 Unicode code points -> rstrip.
  const selected = [...retrievedChunks]
    .sort((a, b) => b.score - a.score)
    .slice(0, PYTHON_MAX_RAG_CHUNKS);
  const byId = new Map<string, { page_number: number; effective_content: string }>();
  for (const chunk of selected) {
    const cleaned = sanitizePiiLikePython(chunk.content).trim();
    const chars = Array.from(cleaned);
    const effective = chars.length > PYTHON_MAX_CHARS_PER_CHUNK
      ? chars.slice(0, PYTHON_MAX_CHARS_PER_CHUNK).join('').trimEnd()
      : cleaned;
    byId.set(chunk.chunk_id.toLowerCase(), {
      page_number: chunk.page_number,
      effective_content: effective,
    });
  }
  return byId;
}

function validateCitationsAgainstRetrieved(
  evidenceChunks: DefenseEvidenceChunk[],
  retrievedChunks: DefenseRetrievedChunk[],
  latestHistoryEvidence?: DefenseEvidenceChunk[],
): void {
  if (latestHistoryEvidence && !sameEvidenceChunks(evidenceChunks, latestHistoryEvidence)) {
    throw new DefenseApiError('INVALID_CITATION');
  }
  const sentById = prepareEffectiveSentChunks(retrievedChunks);
  if (sentById.size > 0 && evidenceChunks.length === 0) {
    throw new DefenseApiError('INVALID_CITATION');
  }
  for (const ev of evidenceChunks) {
    const source = sentById.get(ev.chunk_id.toLowerCase());
    if (!source || source.page_number !== ev.page_number) {
      throw new DefenseApiError('INVALID_CITATION');
    }
    const normSnippet = normalizeWhitespace(ev.snippet);
    const normEffective = normalizeWhitespace(source.effective_content);
    if (!normSnippet || !normEffective.includes(normSnippet)) {
      throw new DefenseApiError('INVALID_CITATION');
    }
  }
}

function validateStartRequest(request: DefenseStartRequest): void {
  if (
    !isObject(request) ||
    !isValidUuid(request.session_id) ||
    !isValidUuid(request.thesis_id) ||
    request.condition !== 'C' ||
    !isPositiveInt(request.max_followups_per_topic) ||
    request.max_followups_per_topic > 3
  ) {
    throw new DefenseApiError('INVALID_REQUEST');
  }
  try {
    const ctx = readDomainContext(request.domain_context, request.thesis_id);
    if (!ctx) throw new Error();
  } catch {
    throw new DefenseApiError('INVALID_REQUEST');
  }
}

function validateRespondRequest(request: DefenseRespondRequest): void {
  if (
    !isObject(request) ||
    !isValidUuid(request.session_id) ||
    !isValidUuid(request.thesis_id) ||
    !isValidUuid(request.turn_id) ||
    !isNonEmptyString(request.student_answer) ||
    (request.input_mode !== 'CHAT' && request.input_mode !== 'VOICE')
  ) {
    throw new DefenseApiError('INVALID_REQUEST');
  }
  try {
    parseStateSnapshot(request.state_snapshot, {
      expectedSessionId: request.session_id,
      expectedThesisId: request.thesis_id,
      expectedCurrentTurnId: request.turn_id,
    });
  } catch {
    throw new DefenseApiError('INVALID_REQUEST');
  }
}

function parseStartResponse(value: unknown, req: DefenseStartRequest): DefenseStartResponse {
  if (
    !isObject(value) ||
    !isValidUuid(value.session_id) ||
    !isValidUuid(value.turn_id) ||
    value.turn_index !== 1 ||
    !isAgentRole(value.agent_role) ||
    value.strategy !== 'OPENING' ||
    !isNonEmptyString(value.raw_ai_question)
  ) {
    throw new DefenseApiError('INVALID_RESPONSE');
  }
  if (!sameUuid(value.session_id, req.session_id)) {
    throw new DefenseApiError('ID_MISMATCH');
  }

  const evidence_chunks = parseEvidenceChunks(value.evidence_chunks);
  const state_snapshot = parseStateSnapshot(value.state_snapshot, {
    expectedSessionId: req.session_id,
    expectedThesisId: req.thesis_id,
    expectedCurrentTurnId: value.turn_id,
    expectedTurnIndex: 1,
    expectedAgentRole: value.agent_role,
    expectedStrategy: value.strategy,
    expectedQuestion: value.raw_ai_question,
  });
  if (
    state_snapshot.state.max_followups_per_topic !== req.max_followups_per_topic ||
    !sameDomainContext(state_snapshot.state.domain_context, req.domain_context)
  ) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  const latestTurn = state_snapshot.state.history[state_snapshot.state.history.length - 1];
  validateCitationsAgainstRetrieved(
    evidence_chunks,
    state_snapshot.state.last_retrieved_chunks,
    latestTurn.evidence_chunks,
  );

  const tech_log = parseTechLog(value.tech_log);
  const tech_logs = parseTechLogsStrict(value.tech_logs, tech_log, false);

  return {
    session_id: value.session_id,
    turn_id: value.turn_id,
    turn_index: 1,
    agent_role: value.agent_role,
    strategy: value.strategy,
    raw_ai_question: value.raw_ai_question,
    evidence_chunks,
    tech_log,
    tech_logs,
    state_snapshot,
  };
}

function parseRespondResponse(value: unknown, req: DefenseRespondRequest): DefenseRespondResponse {
  if (
    !isObject(value) ||
    !isValidUuid(value.session_id) ||
    !isValidUuid(value.next_turn_id) ||
    !isPositiveInt(value.turn_index) ||
    value.should_end_session !== false ||
    !isAssessment(value.answer_assessment) ||
    !isStrategy(value.strategy) ||
    !isAgentRole(value.agent_role) ||
    !isNonEmptyString(value.raw_ai_question)
  ) {
    throw new DefenseApiError('INVALID_RESPONSE');
  }
  if (!sameUuid(value.session_id, req.session_id) || sameUuid(value.next_turn_id, req.turn_id)) {
    throw new DefenseApiError('ID_MISMATCH');
  }

  const expectedTurnIndex = req.state_snapshot.state.turn_index + 1;
  if (value.turn_index !== expectedTurnIndex) {
    throw new DefenseApiError('INVALID_RESPONSE');
  }

  const evidence_chunks = parseEvidenceChunks(value.evidence_chunks);
  const state_snapshot = parseStateSnapshot(value.state_snapshot, {
    expectedSessionId: req.session_id,
    expectedThesisId: req.thesis_id,
    expectedCurrentTurnId: value.next_turn_id,
    expectedTurnIndex,
    expectedAgentRole: value.agent_role,
    expectedStrategy: value.strategy,
    expectedQuestion: value.raw_ai_question,
  });
  const prevState = req.state_snapshot.state;
  const nextState = state_snapshot.state;
  if (
    nextState.max_followups_per_topic !== prevState.max_followups_per_topic ||
    !sameDomainContext(nextState.domain_context, prevState.domain_context) ||
    nextState.history.length !== prevState.history.length + 1
  ) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  for (let i = 0; i < prevState.history.length - 1; i++) {
    if (!sameTurnRecord(prevState.history[i], nextState.history[i])) {
      throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
    }
  }
  const prevPendingIdx = prevState.history.length - 1;
  if (!sameTurnRecord(prevState.history[prevPendingIdx], nextState.history[prevPendingIdx], req.student_answer)) {
    throw new DefenseApiError('INVALID_STATE_SNAPSHOT');
  }
  const latestTurn = nextState.history[nextState.history.length - 1];
  validateCitationsAgainstRetrieved(
    evidence_chunks,
    nextState.last_retrieved_chunks,
    latestTurn.evidence_chunks,
  );

  const tech_log = parseTechLog(value.tech_log);
  const tech_logs = parseTechLogsStrict(value.tech_logs, tech_log, true);

  return {
    session_id: value.session_id,
    next_turn_id: value.next_turn_id,
    turn_index: value.turn_index,
    should_end_session: false,
    answer_assessment: value.answer_assessment,
    strategy: value.strategy,
    agent_role: value.agent_role,
    raw_ai_question: value.raw_ai_question,
    evidence_chunks,
    tech_log,
    tech_logs,
    state_snapshot,
  };
}

export function createDefenseApiClient(options: DefenseClientOptions = {}) {
  async function postJson(path: '/defense/start' | '/defense/respond', body: unknown): Promise<unknown> {
    const url = endpoint(options.baseUrl ?? process.env.AI_SERVICE_URL, path);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      throw new DefenseApiError('CONFIGURATION_ERROR');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'manual',
      });

      if (!response.ok) {
        const code: DefenseApiErrorCode =
          response.status >= 500 ? 'HTTP_5XX' : response.status >= 400 ? 'HTTP_4XX' : 'HTTP_ERROR';
        let errorCode: DefenseContractErrorCode | undefined;
        let techLogs: DefenseTechLogRecord[] = [];
        try {
          const parsedError = readDefenseErrorBody(await response.json());
          errorCode = parsedError.errorCode;
          techLogs = parsedError.techLogs;
        } catch {
          if (controller.signal.aborted) throw new DefenseApiError('TIMEOUT');
          // Malformed or non-JSON error body: keep HTTP_4XX/HTTP_5XX fallback without leaking body.
        }
        throw new DefenseApiError(code, response.status, errorCode, techLogs);
      }

      try {
        return await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw new DefenseApiError('TIMEOUT');
        if (error instanceof SyntaxError) throw new DefenseApiError('INVALID_JSON');
        throw new DefenseApiError('NETWORK_ERROR');
      }
    } catch (error) {
      if (controller.signal.aborted) throw new DefenseApiError('TIMEOUT');
      if (error instanceof DefenseApiError) throw error;
      throw new DefenseApiError('NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }

  async function startDefense(request: DefenseStartRequest): Promise<DefenseStartResponse> {
    validateStartRequest(request);
    const payload = await postJson('/defense/start', request);
    try {
      return parseStartResponse(payload, request);
    } catch (error) {
      if (error instanceof DefenseApiError && error.techLogs.length === 0 && isObject(payload)) {
        const preserved = parseErrorTechLogs(payload.tech_logs);
        if (preserved.length > 0) {
          throw new DefenseApiError(error.code, error.httpStatus, error.errorCode, preserved);
        }
      }
      throw error;
    }
  }

  async function respondDefense(request: DefenseRespondRequest): Promise<DefenseRespondResponse> {
    validateRespondRequest(request);
    const payload = await postJson('/defense/respond', request);
    try {
      return parseRespondResponse(payload, request);
    } catch (error) {
      if (error instanceof DefenseApiError && error.techLogs.length === 0 && isObject(payload)) {
        const preserved = parseErrorTechLogs(payload.tech_logs);
        if (preserved.length > 0) {
          throw new DefenseApiError(error.code, error.httpStatus, error.errorCode, preserved);
        }
      }
      throw error;
    }
  }

  return { startDefense, respondDefense };
}

export const { startDefense, respondDefense } = createDefenseApiClient();
