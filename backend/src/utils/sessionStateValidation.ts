import { ExperimentCondition } from '@prisma/client';
import type { SessionEnvelope, SessionSnapshot } from '../types/session.js';
import { SessionMetadataError } from '../types/sessionError.js';
import { mapGetSession } from '../mappers/sessionMapper.js';
import { isRecord } from './sessionValidation.js';
import { isValidUuid } from './validation.js';

type Issue = 'MISSING_PROVENANCE' | 'UNSUPPORTED_SCHEMA' | 'UNSUPPORTED_PROVIDER' |
  'INVALID_METADATA' | 'SNAPSHOT_MISMATCH';
type Inspection = { kind: 'VALID'; envelope: SessionEnvelope } | { kind: Issue };

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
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
  if (provider.mode !== 'MOCK' || typeof provider.version !== 'string' || !provider.version) return invalid;
  if (provider.version !== 'mock-v1') return { kind: 'UNSUPPORTED_PROVIDER' };
  if (!exact(raw, ['schema_version', 'provider', 'revision', 'state']) ||
      !exact(provider, ['mode', 'version']) || !positive(revision) || !isRecord(state) ||
      !exact(state, ['session_id', 'thesis_id', 'condition', 'turn_index', 'current_turn_id'])) return invalid;
  const { session_id, thesis_id, turn_index, current_turn_id } = state;
  const condition = Object.values(ExperimentCondition).find(c => c === state.condition);
  if (!condition || !isValidUuid(session_id) || !isValidUuid(thesis_id) ||
      !positive(turn_index) || !(current_turn_id === null || isValidUuid(current_turn_id))) return invalid;
  return { kind: 'VALID', envelope: { schema_version: raw.schema_version, revision,
    provider: { mode: provider.mode, version: provider.version },
    state: { session_id, thesis_id, condition, turn_index, current_turn_id } } };
}

// The DB transcript is authoritative even for legacy rows with no trusted provider.
// Authorization and comparing a prior revision under lock remain service responsibilities.
export function inspectSessionState(raw: unknown, snapshot: SessionSnapshot): Inspection {
  const view = mapGetSession(snapshot);
  const result = inspectEnvelope(raw);
  if (result.kind !== 'VALID') return result;
  const { state } = result.envelope;
  if (state.session_id.toLowerCase() !== view.session_id.toLowerCase() ||
      state.thesis_id.toLowerCase() !== view.thesis_id.toLowerCase() ||
      state.condition !== view.condition || state.turn_index !== view.turns.length ||
      state.current_turn_id?.toLowerCase() !== view.current_turn_id?.toLowerCase() ||
      view.turns.some(turn => turn.evidence_chunks.length !== 0)) return { kind: 'SNAPSHOT_MISMATCH' };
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
