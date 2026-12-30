import { ExperimentCondition, SessionStatus, type DefenseTurn as TurnRow } from '@prisma/client';
import type { CreateSessionResponse, DefenseTurn, EndSessionResponse, EvidenceChunk,
  GetSessionResponse, ListSessionsResponse, SessionSummary, SubmitTurnResponse } from '../dto/sessionDto.js';
import { agents, strategies, type SessionListRow, type SessionRow, type SessionSnapshot } from '../types/session.js';
import { SessionMetadataError } from '../types/sessionError.js';
import { isAnswer, isInputMode, isRecord } from '../utils/sessionValidation.js';
import { isValidUuid } from '../utils/validation.js';

function requireData(valid: unknown): asserts valid {
  if (!valid) throw new SessionMetadataError();
}

function timestamp(value: Date): string {
  requireData(value instanceof Date && Number.isFinite(value.getTime()));
  return value.toISOString();
}

function summary(row: SessionRow): SessionSummary {
  requireData(row && isValidUuid(row.id) && isValidUuid(row.thesisId) &&
    Object.values(ExperimentCondition).includes(row.condition) && Object.values(SessionStatus).includes(row.status));
  const started_at = timestamp(row.startedAt);
  const ended_at = row.endedAt === null ? null : timestamp(row.endedAt);
  requireData((row.status === 'ACTIVE') === (ended_at === null));
  requireData(row.endedAt === null || row.endedAt >= row.startedAt);
  return { session_id: row.id, thesis_id: row.thesisId, condition: row.condition,
    status: row.status, started_at, ended_at };
}

function chunk(value: unknown): EvidenceChunk {
  requireData(isRecord(value) && ['chunk_id', 'page_number', 'snippet'].every(key => Object.hasOwn(value, key)));
  const { chunk_id, page_number, snippet } = value;
  requireData(isValidUuid(chunk_id) && typeof page_number === 'number' &&
    Number.isSafeInteger(page_number) && page_number > 0 && typeof snippet === 'string');
  const result: EvidenceChunk = { chunk_id, page_number, snippet };
  if (Object.hasOwn(value, 'score')) {
    requireData(typeof value.score === 'number' && Number.isFinite(value.score));
    result.score = value.score;
  }
  return result;
}

export function mapDefenseTurn(row: TurnRow): DefenseTurn {
  requireData(row && isValidUuid(row.id) && isValidUuid(row.sessionId) &&
    Number.isSafeInteger(row.turnIndex) && row.turnIndex > 0 &&
    typeof row.rawAiQuestion === 'string' && Array.isArray(row.evidenceChunks) && isInputMode(row.inputMode));
  const agent_role = agents.find(role => role === row.agentRole);
  const strategy = strategies.find(item => item === row.strategy);
  requireData(agent_role && strategy);
  const question = { turn_id: row.id, turn_index: row.turnIndex, agent_role, strategy,
    raw_ai_question: row.rawAiQuestion, evidence_chunks: Array.from(row.evidenceChunks, chunk),
    created_at: timestamp(row.createdAt) };
  if (row.studentAnswer === null) return question;
  requireData(isAnswer(row.studentAnswer));
  return { ...question, student_answer: row.studentAnswer, input_mode: row.inputMode };
}

// Input must already be ordered. Sorting here would conceal inconsistent snapshots.
export function mapGetSession(row: SessionSnapshot): GetSessionResponse {
  const base = summary(row);
  requireData(Array.isArray(row.turns) && row.turns.length > 0);
  const ids = new Set<string>();
  const turns = Array.from(row.turns, (source: TurnRow, index) => {
    const turn = mapDefenseTurn(source);
    const id = turn.turn_id.toLowerCase();
    requireData(source.sessionId.toLowerCase() === row.id.toLowerCase() &&
      !ids.has(id) && turn.turn_index === index + 1);
    ids.add(id);
    if (index < row.turns.length - 1) requireData(turn.student_answer !== undefined);
    return turn;
  });
  const last = turns[turns.length - 1];
  if (row.status === 'ACTIVE') requireData(last.student_answer === undefined);
  return { ...base, current_turn_id: row.status === 'ACTIVE' ? last.turn_id : null, turns };
}

export function mapCreateSession(row: SessionRow, current: TurnRow): CreateSessionResponse {
  const base = summary(row);
  const turn = mapDefenseTurn(current);
  requireData(base.status === 'ACTIVE' && base.condition === 'C' &&
    current.sessionId.toLowerCase() === row.id.toLowerCase() && turn.turn_index === 1 &&
    turn.strategy === 'OPENING' && turn.student_answer === undefined);
  return { ...base, current_turn: turn };
}

export function mapSubmitTurn(row: SessionRow, answered: TurnRow, next: TurnRow): SubmitTurnResponse {
  const { session_id, status } = summary(row);
  const a = mapDefenseTurn(answered);
  const n = mapDefenseTurn(next);
  requireData(status === 'ACTIVE' && answered.sessionId.toLowerCase() === session_id.toLowerCase() &&
    next.sessionId.toLowerCase() === session_id.toLowerCase() && a.student_answer !== undefined &&
    n.student_answer === undefined && n.turn_index === a.turn_index + 1 &&
    n.turn_id.toLowerCase() !== a.turn_id.toLowerCase());
  return { session_id, status, answered_turn: a, next_turn: n };
}

export function mapEndSession(row: SessionRow): EndSessionResponse {
  const result = summary(row);
  requireData(result.status === 'COMPLETED');
  return result;
}

export function mapListSessions(rows: readonly SessionListRow[]): ListSessionsResponse {
  requireData(Array.isArray(rows));
  return {
    sessions: rows.map(row => {
      const base = summary(row);
      requireData(
        row.document &&
          typeof row.document.title === 'string' &&
          row._count &&
          typeof row._count.turns === 'number' &&
          Number.isSafeInteger(row._count.turns) &&
          row._count.turns >= 0,
      );
      return {
        ...base,
        thesis_title: row.document.title,
        turn_count: row._count.turns,
      };
    }),
  };
}
