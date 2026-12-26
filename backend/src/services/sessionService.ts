import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { AuthUser } from '../middleware/authMiddleware.js';
import { mapCreateSession, mapEndSession, mapGetSession, mapSubmitTurn } from '../mappers/sessionMapper.js';
import { createMockProvider, resolveQuestionProvider } from '../providers/providerResolver.js';
import { requestQuestion, type Question } from '../providers/questionProvider.js';
import type { SessionEnvelope } from '../types/session.js';
import { SessionError, SessionMetadataError } from '../types/sessionError.js';
import { validateSessionState } from '../utils/sessionStateValidation.js';
import { validateCreateSession, validateEndSession, validateGetSession, validateSubmitTurn } from '../utils/sessionValidation.js';
import { isValidUuid } from '../utils/validation.js';

type Tx = Prisma.TransactionClient;
type Dependencies = {
  db?: Pick<typeof prisma, '$transaction'>;
  openingProvider?: typeof createMockProvider;
  resolve?: typeof resolveQuestionProvider;
  reportUnknown?: (sessionId: string) => void;
};

function identity(user?: AuthUser) {
  if (!user || !isValidUuid(user.id) || typeof user.email !== 'string' || !user.email.trim())
    throw new SessionError('INVALID_USER');
  if (user.role !== 'STUDENT') throw new SessionError('NOT_AUTHORIZED');
  return { id: user.id.toLowerCase(), email: user.email };
}
type Actor = ReturnType<typeof identity>;

async function student(tx: Tx, actor: Actor, lock: boolean) {
  if (lock) {
    const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM users WHERE id = ${actor.id}::uuid FOR SHARE`;
    if (!rows.length) throw new SessionError('INVALID_USER');
  }
  const user = await tx.user.findUnique({ where: { id: actor.id }, select: { role: true, email: true } });
  if (!user || user.email !== actor.email || user.role !== 'STUDENT') throw new SessionError('INVALID_USER');
}

async function documentForCreate(tx: Tx, actor: Actor, id: string, lock: boolean) {
  await student(tx, actor, lock);
  if (lock) {
    const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM documents
      WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid FOR SHARE`;
    if (!rows.length) throw new SessionError('DOCUMENT_NOT_FOUND');
  }
  const doc = await tx.document.findFirst({ where: { id, userId: actor.id }, select: { status: true } });
  if (!doc) throw new SessionError('DOCUMENT_NOT_FOUND');
  if (doc.status !== 'READY' && doc.status !== 'UPLOADED') throw new SessionError('DOCUMENT_NOT_READY');
}

// All session writers take locks in the same order: session, user, document.
async function load(tx: Tx, actor: Actor, id: string, lock: boolean) {
  if (lock) {
    const locked = await tx.$queryRaw<{id: string}[]>`SELECT id FROM defense_sessions
      WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid FOR UPDATE`;
    await student(tx, actor, true);
    if (!locked.length) throw new SessionError('SESSION_NOT_FOUND');
    const docs = await tx.$queryRaw<{id: string}[]>`SELECT d.id FROM documents d
      JOIN defense_sessions s ON s.thesis_id = d.id
      WHERE s.id = ${id}::uuid AND d.user_id = ${actor.id}::uuid FOR SHARE OF d`;
    if (!docs.length) throw new SessionError('SESSION_NOT_FOUND');
  } else await student(tx, actor, false);
  const row = await tx.defenseSession.findFirst({
    where: { id, userId: actor.id, document: { userId: actor.id } },
    include: { turns: { orderBy: { turnIndex: 'asc' } } },
  });
  if (!row) throw new SessionError('SESSION_NOT_FOUND');
  return row;
}

type Loaded = Awaited<ReturnType<typeof load>>;
function pending(row: Loaded, turnId: string) {
  if (row.status === 'COMPLETED') throw new SessionError('SESSION_COMPLETED');
  if (row.status === 'FAILED_SYSTEM') throw new SessionError('SESSION_FAILED_SYSTEM');
  const turn = row.turns.find(t => t.id === turnId);
  if (!turn) throw new SessionError('TURN_NOT_FOUND');
  if (turn.studentAnswer !== null) throw new SessionError('TURN_ALREADY_ANSWERED');
  if (turn !== row.turns.at(-1)) throw new SessionError('TURN_CONFLICT');
  const envelope = validateSessionState(row.sharedState, row, 'SUBMIT');
  if (!envelope) throw new SessionMetadataError();
  return envelope;
}

function questionRow(sessionId: string, id: string, turnIndex: number, q: Question) {
  return { id, sessionId, turnIndex, agentRole: q.agent_role, strategy: q.strategy,
    rawAiQuestion: q.raw_ai_question, evidenceChunks: q.evidence_chunks.map(chunk => ({ ...chunk })) };
}

function failure(error: unknown): SessionError {
  if (error instanceof SessionError) return error;
  if ((error instanceof Prisma.PrismaClientKnownRequestError && ['P1001','P2024'].includes(error.code)) ||
      (error instanceof Prisma.PrismaClientInitializationError && error.errorCode === 'P1001'))
    return new SessionError('SERVICE_UNAVAILABLE');
  return new SessionError('INTERNAL_ERROR');
}

export function createSessionService({
  db = prisma, openingProvider = createMockProvider, resolve = resolveQuestionProvider,
  reportUnknown = id => console.error('Session commit requires reconciliation', id),
}: Dependencies = {}) {
  async function read<T>(fn: (tx: Tx) => Promise<T>) {
    try {
      return await db.$transaction(fn, { isolationLevel: 'RepeatableRead' });
    } catch (error) { throw failure(error); }
  }

  async function write<T>(id: string, fn: (tx: Tx) => Promise<{ result: T; changed: boolean }>) {
    // Only a successful callback can reach COMMIT. A lost acknowledgement is not rollback.
    let committing = false;
    try {
      return await db.$transaction(async tx => {
        const { result, changed } = await fn(tx);
        committing = changed;
        return result;
      }, { isolationLevel: 'ReadCommitted' });
    } catch (error) {
      const rejected = error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002','P2003','P2004','P2011','P2034'].includes(error.code);
      if (committing && !rejected) {
        try { reportUnknown(id); } catch { /* Diagnostics must not change the outcome. */ }
        throw new SessionError('SESSION_COMMIT_UNKNOWN');
      }
      throw failure(error);
    }
  }

  async function create(body: unknown, user?: AuthUser) {
    const actor = identity(user);
    const thesisId = validateCreateSession(body).thesis_id.toLowerCase();
    await read(tx => documentForCreate(tx, actor, thesisId, false));
    const id = randomUUID();
    const turnId = randomUUID();
    const provider = openingProvider();
    const context = { session_id: id, thesis_id: thesisId, condition: 'C' } as const;
    const question = await requestQuestion(provider, { phase: 'opening', context });
    const state: SessionEnvelope = { schema_version: 1, provider: provider.provenance, revision: 1,
      state: { ...context, turn_index: 1, current_turn_id: turnId } };
    return write(id, async tx => {
      await documentForCreate(tx, actor, thesisId, true);
      const row = await tx.defenseSession.create({ data: { id, thesisId, userId: actor.id,
        status: 'ACTIVE', condition: 'C', sharedState: { ...state, provider: { ...state.provider } } } });
      const turn = await tx.defenseTurn.create({ data: questionRow(id, turnId, 1, question) });
      validateSessionState(row.sharedState, { ...row, turns: [turn] }, 'CREATE');
      return { result: mapCreateSession(row, turn), changed: true };
    });
  }

  async function submit(sessionId: unknown, input: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: id, body } = validateSubmitTurn(sessionId, input);
    const turnId = body.turn_id.toLowerCase();
    const before = await read(tx => load(tx, actor, id, false));
    const envelope = pending(before, turnId);
    const question = await requestQuestion(resolve(envelope), {
      phase: 'next', context: { ...envelope.state, current_turn_id: turnId },
    });
    const nextId = randomUUID();
    return write(id, async tx => {
      const row = await load(tx, actor, id, true);
      const state = pending(row, turnId);
      if (!isDeepStrictEqual(row, before)) throw new SessionError('TURN_CONFLICT');
      const index = state.state.turn_index;
      const updated = await tx.defenseTurn.updateMany({
        where: { id: turnId, sessionId: id, turnIndex: index, studentAnswer: null },
        data: { studentAnswer: body.student_answer, inputMode: body.input_mode },
      });
      if (updated.count !== 1) throw new SessionError('TURN_CONFLICT');
      await tx.defenseTurn.create({ data: questionRow(row.id, nextId, index + 1, question) });
      const saved = await tx.defenseSession.update({ where: { id }, data: { sharedState: {
        ...state, provider: { ...state.provider }, revision: state.revision + 1,
        state: { ...state.state, turn_index: index + 1, current_turn_id: nextId },
      } }, include: { turns: { orderBy: { turnIndex: 'asc' } } } });
      validateSessionState(saved.sharedState, saved, 'SUBMIT');
      return { result: mapSubmitTurn(saved, saved.turns[index - 1], saved.turns[index]), changed: true };
    });
  }

  async function get(sessionId: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: id } = validateGetSession(sessionId);
    return read(async tx => {
      const row = await load(tx, actor, id, false);
      validateSessionState(row.sharedState, row, 'GET');
      return mapGetSession(row);
    });
  }

  async function end(sessionId: unknown, body: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: id } = validateEndSession(sessionId, body);
    return write(id, async tx => {
      const row = await load(tx, actor, id, true);
      if (row.status === 'FAILED_SYSTEM') throw new SessionError('SESSION_FAILED_SYSTEM');
      const envelope = validateSessionState(row.sharedState, row, 'END');
      if (row.status === 'COMPLETED') return { result: mapEndSession(row), changed: false };
      const saved = await tx.defenseSession.update({ where: { id }, data: {
        status: 'COMPLETED', endedAt: new Date(),
        ...(envelope && { sharedState: { ...envelope, provider: { ...envelope.provider },
          revision: envelope.revision + 1, state: { ...envelope.state, current_turn_id: null } } }),
      } });
      validateSessionState(saved.sharedState, { ...saved, turns: row.turns }, 'END');
      return { result: mapEndSession(saved), changed: true };
    });
  }

  return { create, submit, get, end };
}
