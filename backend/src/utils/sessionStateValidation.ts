import { ExperimentCondition } from '@prisma/client';
import type {
  DefenseEvidenceChunk,
  DefenseRetrievedChunk,
  DefenseStateSnapshot,
  DefenseTurnRecord,
} from '../clients/defenseApiClient.js';
import { agents, strategies, type AgentRole, type QuestionStrategy,
  type SessionEnvelope, type SessionSnapshot } from '../types/session.js';
import { SessionMetadataError } from '../types/sessionError.js';
import { mapGetSession } from '../mappers/sessionMapper.js';
import { readDomainContext } from './domainContextValidation.js';
import { isRecord } from './sessionValidation.js';
import { isValidUuid } from './validation.js';

type Issue = 'MISSING_PROVENANCE' | 'UNSUPPORTED_SCHEMA' | 'UNSUPPORTED_PROVIDER' |
  'INVALID_METADATA' | 'SNAPSHOT_MISMATCH';
type Inspection = { kind: 'VALID'; envelope: SessionEnvelope } | { kind: Issue };

const REQUIRED_AI_STATE_KEYS = [
  'session_id', 'thesis_id', 'condition', 'turn_index', 'current_topic', 'current_agent',
  'followups_on_current_topic', 'max_followups_per_topic', 'covered_topics', 'asked_topics',
  'resolved_topics', 'unresolved_issues', 'history', 'domain_context',
  'last_retrieved_chunks', 'last_retrieval_query',
] as const;

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

function nonNegative(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isStringList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const item of value) {
    if (typeof item !== 'string') return false;
  }
  return true;
}

function inspectAiStateSnapshot(raw: unknown): DefenseStateSnapshot | null {
  if (!isRecord(raw) || !exact(raw, ['schema_version', 'current_turn_id', 'state'])) return null;
  if (raw.schema_version !== 1 || !isValidUuid(raw.current_turn_id) || !isRecord(raw.state)) return null;
  const s = raw.state;
  if (!exact(s, [...REQUIRED_AI_STATE_KEYS])) return null;
  const currentAgent = agents.find(a => a === s.current_agent) as AgentRole | undefined;
  if (
    !isValidUuid(s.session_id) ||
    !isValidUuid(s.thesis_id) ||
    s.condition !== 'C' ||
    !positive(s.turn_index) ||
    typeof s.current_topic !== 'string' || !s.current_topic.trim() ||
    !currentAgent ||
    !nonNegative(s.followups_on_current_topic) ||
    !positive(s.max_followups_per_topic) || s.max_followups_per_topic > 3 ||
    s.followups_on_current_topic > s.max_followups_per_topic ||
    !isStringList(s.covered_topics) ||
    !isStringList(s.asked_topics) ||
    !isStringList(s.resolved_topics) ||
    !isStringList(s.unresolved_issues) ||
    !Array.isArray(s.history) || s.history.length !== s.turn_index ||
    !Array.isArray(s.last_retrieved_chunks) || s.last_retrieved_chunks.length === 0 ||
    typeof s.last_retrieval_query !== 'string' || !s.last_retrieval_query.trim()
  ) {
    return null;
  }

  let domainContext;
  try {
    domainContext = readDomainContext(s.domain_context, s.thesis_id);
  } catch {
    return null;
  }
  if (!domainContext) return null;

  const retrieved: DefenseRetrievedChunk[] = [];
  for (const chunk of s.last_retrieved_chunks) {
    if (
      !isRecord(chunk) || !exact(chunk, ['chunk_id', 'page_number', 'content', 'score']) ||
      !isValidUuid(chunk.chunk_id) || !positive(chunk.page_number) ||
      typeof chunk.content !== 'string' || !chunk.content.trim() ||
      typeof chunk.score !== 'number' || !Number.isFinite(chunk.score)
    ) {
      return null;
    }
    retrieved.push({
      chunk_id: chunk.chunk_id,
      page_number: chunk.page_number,
      content: chunk.content,
      score: chunk.score,
    });
  }

  const history: DefenseTurnRecord[] = [];
  const seenTurns = new Set<string>();
  for (let i = 0; i < s.history.length; i++) {
    const t = s.history[i];
    if (!isRecord(t) || !exact(t, ['turn_id', 'turn_index', 'agent_role', 'strategy', 'raw_ai_question', 'student_answer', 'evidence_chunks'])) {
      return null;
    }
    const role = agents.find(a => a === t.agent_role) as AgentRole | undefined;
    const strategy = strategies.find(st => st === t.strategy) as QuestionStrategy | undefined;
    if (
      !isValidUuid(t.turn_id) || t.turn_index !== i + 1 || !role || !strategy ||
      typeof t.raw_ai_question !== 'string' || !t.raw_ai_question.trim() ||
      (t.student_answer !== null && typeof t.student_answer !== 'string') ||
      !Array.isArray(t.evidence_chunks)
    ) {
      return null;
    }
    const tid = t.turn_id.toLowerCase();
    if (seenTurns.has(tid)) return null;
    seenTurns.add(tid);
    if (i < s.history.length - 1) {
      if (typeof t.student_answer !== 'string' || !t.student_answer.trim()) return null;
    } else if (t.student_answer !== null) {
      return null;
    }
    const evChunks: DefenseEvidenceChunk[] = [];
    for (const ev of t.evidence_chunks) {
      if (
        !isRecord(ev) || !exact(ev, ['chunk_id', 'page_number', 'snippet']) ||
        !isValidUuid(ev.chunk_id) || !positive(ev.page_number) ||
        typeof ev.snippet !== 'string' || !ev.snippet.trim()
      ) {
        return null;
      }
      evChunks.push({ chunk_id: ev.chunk_id, page_number: ev.page_number, snippet: ev.snippet });
    }
    history.push({
      turn_id: t.turn_id,
      turn_index: t.turn_index,
      agent_role: role,
      strategy,
      raw_ai_question: t.raw_ai_question,
      student_answer: t.student_answer,
      evidence_chunks: evChunks,
    });
  }

  const lastTurn = history[history.length - 1];
  if (lastTurn.turn_id.toLowerCase() !== raw.current_turn_id.toLowerCase() || lastTurn.agent_role !== currentAgent) {
    return null;
  }

  return {
    schema_version: 1,
    current_turn_id: raw.current_turn_id,
    state: {
      session_id: s.session_id,
      thesis_id: s.thesis_id,
      condition: 'C',
      turn_index: s.turn_index,
      current_topic: s.current_topic,
      current_agent: currentAgent,
      followups_on_current_topic: s.followups_on_current_topic,
      max_followups_per_topic: s.max_followups_per_topic,
      covered_topics: [...s.covered_topics],
      asked_topics: [...s.asked_topics],
      resolved_topics: [...s.resolved_topics],
      unresolved_issues: [...s.unresolved_issues],
      history,
      domain_context: domainContext,
      last_retrieved_chunks: retrieved,
      last_retrieval_query: s.last_retrieval_query,
    },
  };
}

export function inspectEnvelope(raw: unknown): Inspection {
  const invalid = { kind: 'INVALID_METADATA' } as const;
  if (raw == null) return { kind: 'MISSING_PROVENANCE' };
  if (!isRecord(raw)) return invalid;
  if (!Object.hasOwn(raw, 'provider') || raw.provider == null) return { kind: 'MISSING_PROVENANCE' };
  if (!Object.hasOwn(raw, 'schema_version') || !positive(raw.schema_version)) return invalid;
  if (raw.schema_version !== 1) return { kind: 'UNSUPPORTED_SCHEMA' };
  const { provider, revision, state } = raw;
  if (!isRecord(provider)) return invalid;
  if (!Object.hasOwn(provider, 'mode') || !Object.hasOwn(provider, 'version')) return { kind: 'MISSING_PROVENANCE' };
  if ((provider.mode !== 'MOCK' && provider.mode !== 'AI') || typeof provider.version !== 'string' || !provider.version) {
    return invalid;
  }

  if (provider.mode === 'MOCK') {
    if (provider.version !== 'mock-v1') return { kind: 'UNSUPPORTED_PROVIDER' };
    if (!exact(raw, ['schema_version', 'provider', 'revision', 'state']) ||
        !exact(provider, ['mode', 'version']) || !positive(revision) || !isRecord(state) ||
        !exact(state, ['session_id', 'thesis_id', 'condition', 'turn_index', 'current_turn_id'])) return invalid;
    const { session_id, thesis_id, turn_index, current_turn_id } = state;
    const condition = Object.values(ExperimentCondition).find(c => c === state.condition);
    if (!condition || !isValidUuid(session_id) || !isValidUuid(thesis_id) ||
        !positive(turn_index) || !(current_turn_id === null || isValidUuid(current_turn_id))) return invalid;
    return { kind: 'VALID', envelope: { schema_version: raw.schema_version, revision,
      provider: { mode: 'MOCK', version: 'mock-v1' },
      state: { session_id, thesis_id, condition, turn_index, current_turn_id } } };
  }

  // AI envelope: must carry state_snapshot alongside revision & state summary, plus optional catalog snapshot.
  if (!Object.hasOwn(raw, 'state_snapshot')) return invalid;
  if (provider.version !== 'ai-defense-v1') return { kind: 'UNSUPPORTED_PROVIDER' };
  const hasCatalog = Object.hasOwn(raw, 'catalog');
  const expectedKeys = hasCatalog
    ? ['schema_version', 'provider', 'revision', 'state', 'state_snapshot', 'catalog']
    : ['schema_version', 'provider', 'revision', 'state', 'state_snapshot'];
  if (!exact(raw, expectedKeys) ||
      !exact(provider, ['mode', 'version']) || !positive(revision) || !isRecord(state) ||
      !exact(state, ['session_id', 'thesis_id', 'condition', 'turn_index', 'current_turn_id'])) return invalid;
  const { session_id, thesis_id, turn_index, current_turn_id } = state;
  const condition = Object.values(ExperimentCondition).find(c => c === state.condition);
  if (!condition || !isValidUuid(session_id) || !isValidUuid(thesis_id) ||
      !positive(turn_index) || !(current_turn_id === null || isValidUuid(current_turn_id))) return invalid;
  let catalog: { version: string; thesis_id: string; elements: string[] } | undefined;
  if (hasCatalog) {
    const c = raw.catalog;
    if (!isRecord(c) || !exact(c, ['version', 'thesis_id', 'elements']) ||
        typeof c.version !== 'string' || !c.version.trim() ||
        !isValidUuid(c.thesis_id) || c.thesis_id.toLowerCase() !== thesis_id.toLowerCase() ||
        !Array.isArray(c.elements) || c.elements.length === 0 ||
        !c.elements.every(el => typeof el === 'string' && el.trim().length > 0)) {
      return invalid;
    }
    catalog = { version: c.version, thesis_id: c.thesis_id, elements: c.elements as string[] };
  }
  const state_snapshot = inspectAiStateSnapshot(raw.state_snapshot);
  if (!state_snapshot) return invalid;
  if (
    state_snapshot.state.session_id.toLowerCase() !== session_id.toLowerCase() ||
    state_snapshot.state.thesis_id.toLowerCase() !== thesis_id.toLowerCase() ||
    state_snapshot.state.condition !== condition ||
    state_snapshot.state.turn_index !== turn_index ||
    (current_turn_id !== null && state_snapshot.current_turn_id.toLowerCase() !== current_turn_id.toLowerCase())
  ) {
    return invalid;
  }
  return {
    kind: 'VALID',
    envelope: {
      schema_version: raw.schema_version,
      revision,
      provider: { mode: 'AI', version: 'ai-defense-v1' },
      state: { session_id, thesis_id, condition, turn_index, current_turn_id },
      state_snapshot,
      ...(catalog && { catalog }),
    },
  };
}

// The DB transcript is authoritative even for legacy rows with no trusted provider.
// Authorization and comparing a prior revision under lock remain service responsibilities.
export function inspectSessionState(raw: unknown, snapshot: SessionSnapshot): Inspection {
  const view = mapGetSession(snapshot);
  const result = inspectEnvelope(raw);
  if (result.kind !== 'VALID') return result;
  const { state, provider } = result.envelope;
  if (state.session_id.toLowerCase() !== view.session_id.toLowerCase() ||
      state.thesis_id.toLowerCase() !== view.thesis_id.toLowerCase() ||
      state.condition !== view.condition || state.turn_index !== view.turns.length ||
      state.current_turn_id?.toLowerCase() !== view.current_turn_id?.toLowerCase()) {
    return { kind: 'SNAPSHOT_MISMATCH' };
  }
  if (provider.mode === 'MOCK') {
    if (view.turns.some(turn => turn.evidence_chunks.length !== 0)) return { kind: 'SNAPSHOT_MISMATCH' };
    return result;
  }
  if (!('state_snapshot' in result.envelope)) return { kind: 'SNAPSHOT_MISMATCH' };
  const history = result.envelope.state_snapshot.state.history;
  if (history.length !== view.turns.length) return { kind: 'SNAPSHOT_MISMATCH' };
  for (let i = 0; i < view.turns.length; i++) {
    const hTurn = history[i];
    const dbTurn = view.turns[i];
    const dbAnswer = dbTurn.student_answer ?? null;
    if (
      hTurn.turn_id.toLowerCase() !== dbTurn.turn_id.toLowerCase() ||
      hTurn.turn_index !== dbTurn.turn_index ||
      hTurn.agent_role !== dbTurn.agent_role ||
      hTurn.strategy !== dbTurn.strategy ||
      hTurn.raw_ai_question !== dbTurn.raw_ai_question ||
      hTurn.student_answer !== dbAnswer ||
      hTurn.evidence_chunks.length !== dbTurn.evidence_chunks.length
    ) {
      return { kind: 'SNAPSHOT_MISMATCH' };
    }
    for (let j = 0; j < hTurn.evidence_chunks.length; j++) {
      const hEv = hTurn.evidence_chunks[j];
      const dbEv = dbTurn.evidence_chunks[j];
      if (
        hEv.chunk_id.toLowerCase() !== dbEv.chunk_id.toLowerCase() ||
        hEv.page_number !== dbEv.page_number ||
        hEv.snippet !== dbEv.snippet
      ) {
        return { kind: 'SNAPSHOT_MISMATCH' };
      }
    }
  }
  return result;
}

export function validateSessionState(raw: unknown, snapshot: SessionSnapshot,
  operation: 'GET' | 'END' | 'SUBMIT' | 'CREATE'): SessionEnvelope | undefined {
  const result = inspectSessionState(raw, snapshot);
  if (result.kind === 'VALID') {
    if (operation === 'CREATE' && (result.envelope.revision !== 1 || snapshot.status !== 'ACTIVE' ||
        snapshot.condition !== 'C' || snapshot.turns.length !== 1 || snapshot.turns[0].strategy !== 'OPENING')) {
      throw new SessionMetadataError();
    }
    return result.envelope;
  }
  const legacy = result.kind === 'MISSING_PROVENANCE' || result.kind === 'UNSUPPORTED_SCHEMA' ||
    result.kind === 'UNSUPPORTED_PROVIDER';
  if (legacy && (operation === 'GET' || operation === 'END')) return undefined;
  throw new SessionMetadataError();
}
