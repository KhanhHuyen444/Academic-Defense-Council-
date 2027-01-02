import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '@prisma/client';
import {
  ANSWER_ASSESSMENTS,
  type AnswerAssessment,
  type DefenseTechLog,
  type DefenseTechLogRecord,
} from '../clients/defenseApiClient.js';
import type { DomainContextDto } from '../dto/documentDto.js';
import { prisma } from '../lib/prisma.js';
import type { AuthUser } from '../middleware/authMiddleware.js';
import { mapCreateSession, mapEndSession, mapGetSession, mapListSessions, mapSubmitTurn } from '../mappers/sessionMapper.js';
import { createOpeningProvider, resolveQuestionProvider } from '../providers/providerResolver.js';
import { requestQuestion, type Question } from '../providers/questionProvider.js';
import type { ProviderProvenance, SessionCatalogSnapshot, SessionEnvelope } from '../types/session.js';
import { SessionError, SessionMetadataError } from '../types/sessionError.js';
import { readDomainContext } from '../utils/domainContextValidation.js';
import { validateSessionState } from '../utils/sessionStateValidation.js';
import { validateCreateSession, validateEndSession, validateGetSession, validateSubmitTurn } from '../utils/sessionValidation.js';
import { isValidUuid } from '../utils/validation.js';
import { assessment, check, text } from '../utils/reviewValidation.js';
import {
  persistTechnicalLogsInTx,
  persistTechnicalLogsStandalone,
} from './technicalLogPersistence.js';

type Tx = Prisma.TransactionClient;

const DEFAULT_CATALOG_ELEMENTS = [
  'Mục tiêu và phạm vi nghiên cứu',
  'Phương pháp nghiên cứu và dữ liệu thực nghiệm',
  'Kết quả, giới hạn và đóng góp của đề tài',
];

function buildInitialCatalogSnapshot(thesisId: string, domainContext?: DomainContextDto): SessionCatalogSnapshot {
  const items: string[] = [];
  if (domainContext) {
    for (const obj of domainContext.key_objectives ?? []) {
      const trimmed = typeof obj === 'string' ? obj.trim() : '';
      if (trimmed && !items.includes(trimmed)) items.push(trimmed);
    }
    for (const field of [domainContext.topic, domainContext.methodology]) {
      const trimmed = typeof field === 'string' ? field.trim() : '';
      if (trimmed && !items.includes(trimmed)) items.push(trimmed);
    }
  }
  const elements = items.length > 0 ? items : [...DEFAULT_CATALOG_ELEMENTS];
  const hash = createHash('sha256');
  hash.update(thesisId.toLowerCase());
  for (const el of elements) hash.update('\n' + el);
  return {
    version: `catalog-${hash.digest('hex').slice(0, 16)}`,
    thesis_id: thesisId.toLowerCase(),
    elements,
  };
}

export interface TurnTelemetryEvent {
  sessionId: string;
  phase: 'opening' | 'next';
  answeredTurnId?: string;
  answeredTurnIndex?: number;
  answer_assessment?: AnswerAssessment;
  classification_logs: DefenseTechLogRecord[];
  generatedTurnId: string;
  generatedTurnIndex: number;
  generation_log?: DefenseTechLog;
  generation_logs: DefenseTechLogRecord[];
  tech_logs: DefenseTechLogRecord[];
}

type Dependencies = {
  db?: Pick<typeof prisma, '$transaction'>;
  openingProvider?: () => ReturnType<typeof createOpeningProvider>;
  resolve?: (rawEnvelope: unknown) => ReturnType<typeof resolveQuestionProvider>;
  reportUnknown?: (sessionId: string) => void;
  onTurnTelemetry?: (event: TurnTelemetryEvent) => void;
  onTechLogPersistError?: (requestSessionId: string) => void;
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

async function documentForCreate(
  tx: Tx,
  actor: Actor,
  id: string,
  lock: boolean,
  mode: ProviderProvenance['mode'],
): Promise<DomainContextDto | undefined> {
  await student(tx, actor, lock);
  if (lock) {
    const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM documents
      WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid FOR SHARE`;
    if (!rows.length) throw new SessionError('DOCUMENT_NOT_FOUND');
  }
  const doc = await tx.document.findFirst({
    where: { id, userId: actor.id },
    select: { status: true, domainContext: true },
  });
  if (!doc) throw new SessionError('DOCUMENT_NOT_FOUND');
  if (mode === 'AI') {
    if (doc.status !== 'READY') throw new SessionError('DOCUMENT_NOT_READY');
    let context: DomainContextDto | null;
    try {
      context = readDomainContext(doc.domainContext, id);
    } catch {
      throw new SessionMetadataError();
    }
    if (!context) throw new SessionError('DOCUMENT_NOT_READY');
    return context;
  }
  if (doc.status !== 'READY' && doc.status !== 'UPLOADED') throw new SessionError('DOCUMENT_NOT_READY');
  return undefined;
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
  db = prisma,
  openingProvider = () => createOpeningProvider(),
  resolve = rawEnvelope => resolveQuestionProvider(rawEnvelope),
  reportUnknown = id => console.error('Session commit requires reconciliation', id),
  onTurnTelemetry,
  onTechLogPersistError = requestSessionId =>
    console.error('Technical log standalone persistence failed', requestSessionId),
}: Dependencies = {}) {
  function emitTelemetry(event: TurnTelemetryEvent) {
    if (!onTurnTelemetry) return;
    try { onTurnTelemetry(event); } catch { /* Telemetry must not alter session outcome. */ }
  }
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
    const provider = openingProvider();
    const mode = provider.provenance.mode;
    const domainContext = await read(tx => documentForCreate(tx, actor, thesisId, false, mode));
    const id = randomUUID();
    const context = {
      session_id: id,
      thesis_id: thesisId,
      condition: 'C' as const,
      ...(mode === 'AI' ? { max_followups_per_topic: 3, domain_context: domainContext } : {}),
    };
    let question: Question;
    try {
      question = await requestQuestion(provider, { phase: 'opening', context });
    } catch (error) {
      if (mode === 'AI' && error instanceof SessionError && error.techLogs?.length) {
        await persistTechnicalLogsStandalone(db, {
          logs: error.techLogs,
          sessionId: null,
          requestSessionId: id,
          generatedTurnIndex: 1,
          resultUsed: false,
        }, onTechLogPersistError);
      }
      throw error;
    }
    const turnId = mode === 'AI' ? question.turn_id! : randomUUID();
    if (mode === 'AI' && !question.state_snapshot) throw new SessionError('QUESTION_PROVIDER_ERROR');
    const sharedState: SessionEnvelope = provider.provenance.mode === 'AI'
      ? {
          schema_version: 1,
          provider: { ...provider.provenance },
          revision: 1,
          state: { session_id: id, thesis_id: thesisId, condition: 'C', turn_index: 1, current_turn_id: turnId },
          state_snapshot: question.state_snapshot!,
          catalog: buildInitialCatalogSnapshot(thesisId, domainContext),
        }
      : {
          schema_version: 1,
          provider: { ...provider.provenance },
          revision: 1,
          state: { session_id: id, thesis_id: thesisId, condition: 'C', turn_index: 1, current_turn_id: turnId },
        };
    const allLogs = mode === 'AI' ? [...(question.tech_logs ?? [])] : [];
    try {
      return await write(id, async tx => {
        const lockedContext = await documentForCreate(tx, actor, thesisId, true, mode);
        if (mode === 'AI' && !isDeepStrictEqual(lockedContext, domainContext)) {
          throw new SessionError('DOCUMENT_NOT_READY');
        }
        const row = await tx.defenseSession.create({ data: { id, thesisId, userId: actor.id,
          status: 'ACTIVE', condition: 'C', sharedState: sharedState as unknown as Prisma.InputJsonValue } });
        const turn = await tx.defenseTurn.create({ data: questionRow(id, turnId, 1, question) });
        validateSessionState(row.sharedState, { ...row, turns: [turn] }, 'CREATE');
        if (mode === 'AI') {
          await persistTechnicalLogsInTx(tx, {
            logs: allLogs,
            sessionId: id,
            requestSessionId: id,
            generatedTurnIndex: 1,
            resultUsed: true,
          });
          emitTelemetry({
            sessionId: id,
            phase: 'opening',
            classification_logs: [],
            generatedTurnId: turnId,
            generatedTurnIndex: 1,
            generation_log: question.tech_log,
            generation_logs: allLogs.filter(log => log.phase === 'QUESTION_GENERATION'),
            tech_logs: allLogs,
          });
        }
        return { result: mapCreateSession(row, turn), changed: true };
      });
    } catch (error) {
      if (mode === 'AI' && allLogs.length > 0) {
        const unknownCommit = error instanceof SessionError && error.code === 'SESSION_COMMIT_UNKNOWN';
        await persistTechnicalLogsStandalone(db, {
          logs: allLogs,
          sessionId: null,
          requestSessionId: id,
          generatedTurnIndex: 1,
          resultUsed: unknownCommit ? null : false,
        }, onTechLogPersistError);
      }
      throw error;
    }
  }

  async function submit(sessionId: unknown, input: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: rawId, body } = validateSubmitTurn(sessionId, input);
    const id = rawId.toLowerCase();
    const turnId = body.turn_id.toLowerCase();
    const before = await read(tx => load(tx, actor, id, false));
    const envelope = pending(before, turnId);
    const provider = resolve(envelope);
    const isAi = envelope.provider.mode === 'AI';
    const answeredTurnIndex = envelope.state.turn_index;
    const generatedTurnIndex = answeredTurnIndex + 1;
    let question: Question;
    try {
      question = await requestQuestion(provider, {
        phase: 'next',
        context: {
          ...envelope.state,
          current_turn_id: turnId,
          ...(isAi && 'state_snapshot' in envelope
            ? {
                student_answer: body.student_answer,
                input_mode: body.input_mode,
                state_snapshot: envelope.state_snapshot,
              }
            : {}),
        },
      });
    } catch (error) {
      if (isAi && error instanceof SessionError && error.techLogs?.length) {
        await persistTechnicalLogsStandalone(db, {
          logs: error.techLogs,
          sessionId: id,
          requestSessionId: id,
          answeredTurnIndex,
          generatedTurnIndex,
          resultUsed: false,
        }, onTechLogPersistError);
      }
      throw error;
    }
    const nextId = isAi ? question.turn_id! : randomUUID();
    if (isAi && !question.state_snapshot) {
      throw new SessionError('QUESTION_PROVIDER_ERROR');
    }
    if (
      isAi &&
      (!question.answer_assessment ||
        !(ANSWER_ASSESSMENTS as readonly string[]).includes(question.answer_assessment))
    ) {
      throw new SessionError('QUESTION_PROVIDER_ERROR');
    }
    const allLogs = isAi ? [...(question.tech_logs ?? [])] : [];
    try {
      return await write(id, async tx => {
        const row = await load(tx, actor, id, true);
        const state = pending(row, turnId);
        if (!isDeepStrictEqual(row, before)) throw new SessionError('TURN_CONFLICT');
        const index = state.state.turn_index;
        const updated = await tx.defenseTurn.updateMany({
          where: { id: turnId, sessionId: id, turnIndex: index, studentAnswer: null },
          data: {
            studentAnswer: body.student_answer,
            inputMode: body.input_mode,
            ...(state.provider.mode === 'AI' ? { answerAssessment: question.answer_assessment } : {}),
          },
        });
        if (updated.count !== 1) throw new SessionError('TURN_CONFLICT');
        await tx.defenseTurn.create({ data: questionRow(row.id, nextId, index + 1, question) });
        const nextSharedState: SessionEnvelope = state.provider.mode === 'AI'
          ? {
              schema_version: 1,
              provider: { ...state.provider },
              revision: state.revision + 1,
              state: { ...state.state, turn_index: index + 1, current_turn_id: nextId },
              state_snapshot: question.state_snapshot!,
              ...('catalog' in state && state.catalog && { catalog: state.catalog }),
            }
          : {
              schema_version: 1,
              provider: { ...state.provider },
              revision: state.revision + 1,
              state: { ...state.state, turn_index: index + 1, current_turn_id: nextId },
            };
        const saved = await tx.defenseSession.update({
          where: { id },
          data: { sharedState: nextSharedState as unknown as Prisma.InputJsonValue },
          include: { turns: { orderBy: { turnIndex: 'asc' } } },
        });
        validateSessionState(saved.sharedState, saved, 'SUBMIT');
        if (state.provider.mode === 'AI') {
          await persistTechnicalLogsInTx(tx, {
            logs: allLogs,
            sessionId: id,
            requestSessionId: id,
            answeredTurnIndex: index,
            generatedTurnIndex: index + 1,
            resultUsed: true,
          });
          emitTelemetry({
            sessionId: id,
            phase: 'next',
            answeredTurnId: turnId,
            answeredTurnIndex: index,
            answer_assessment: question.answer_assessment,
            classification_logs: allLogs.filter(log => log.phase === 'ANSWER_CLASSIFICATION'),
            generatedTurnId: nextId,
            generatedTurnIndex: index + 1,
            generation_log: question.tech_log,
            generation_logs: allLogs.filter(log => log.phase === 'QUESTION_GENERATION'),
            tech_logs: allLogs,
          });
        }
        return { result: mapSubmitTurn(saved, saved.turns[index - 1], saved.turns[index]), changed: true };
      });
    } catch (error) {
      if (isAi && allLogs.length > 0) {
        const unknownCommit = error instanceof SessionError && error.code === 'SESSION_COMMIT_UNKNOWN';
        await persistTechnicalLogsStandalone(db, {
          logs: allLogs,
          sessionId: id,
          requestSessionId: id,
          answeredTurnIndex,
          generatedTurnIndex,
          resultUsed: unknownCommit ? null : false,
        }, onTechLogPersistError);
      }
      throw error;
    }
  }

  async function get(sessionId: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: rawId } = validateGetSession(sessionId);
    const id = rawId.toLowerCase();
    return read(async tx => {
      const row = await load(tx, actor, id, false);
      validateSessionState(row.sharedState, row, 'GET');
      return mapGetSession(row);
    });
  }

  async function end(sessionId: unknown, body: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: rawId } = validateEndSession(sessionId, body);
    const id = rawId.toLowerCase();
    return write(id, async tx => {
      const row = await load(tx, actor, id, true);
      if (row.status === 'FAILED_SYSTEM') throw new SessionError('SESSION_FAILED_SYSTEM');
      const envelope = validateSessionState(row.sharedState, row, 'END');
      if (row.status === 'COMPLETED') return { result: mapEndSession(row), changed: false };
      const endedSharedState: SessionEnvelope | undefined = envelope
        ? (envelope.provider.mode === 'AI' && 'state_snapshot' in envelope
            ? {
                schema_version: 1,
                provider: { ...envelope.provider },
                revision: envelope.revision + 1,
                state: { ...envelope.state, current_turn_id: null },
                state_snapshot: envelope.state_snapshot,
                ...(envelope.catalog && { catalog: envelope.catalog }),
              }
            : {
                schema_version: 1,
                provider: { mode: 'MOCK', version: 'mock-v1' },
                revision: envelope.revision + 1,
                state: { ...envelope.state, current_turn_id: null },
              })
        : undefined;
      const saved = await tx.defenseSession.update({ where: { id }, data: {
        status: 'COMPLETED', endedAt: new Date(),
        ...(endedSharedState && { sharedState: endedSharedState as unknown as Prisma.InputJsonValue }),
      } });
      validateSessionState(saved.sharedState, { ...saved, turns: row.turns }, 'END');
      // Durable outbox. Workers can only see this job after the End commit.
      if (endedSharedState?.provider.mode === 'AI' &&
          row.turns.some(t => t.studentAnswer !== null && t.studentAnswer.trim().length > 0) &&
          !await tx.assessment.findUnique({
            where: { sessionId_scorerType: { sessionId: id, scorerType: 'AI_PRE_HITL' } },
            select: { id: true },
          })) {
        await tx.aiAssessmentJob.createMany({ data: [{ sessionId: id }], skipDuplicates: true });
      }
      return { result: mapEndSession(saved), changed: true };
    });
  }

  async function list(user?: AuthUser) {
    const actor = identity(user);
    return read(async tx => {
      await student(tx, actor, false);
      const rows = await tx.defenseSession.findMany({
        where: { userId: actor.id, document: { userId: actor.id } },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          thesisId: true,
          condition: true,
          status: true,
          startedAt: true,
          endedAt: true,
          document: { select: { title: true } },
          _count: { select: { turns: true } },
        },
      });
      return mapListSessions(rows);
    });
  }

  async function result(sessionId: unknown, user?: AuthUser) {
    const actor = identity(user);
    const { sessionId: rawId } = validateGetSession(sessionId);
    const id = rawId.toLowerCase();
    return read(async tx => {
      await student(tx, actor, false);
      const row = await tx.defenseSession.findFirst({
        where: { id, status: 'COMPLETED', userId: actor.id, document: { userId: actor.id } },
        select: {
          id: true, thesisId: true, condition: true, status: true, startedAt: true, endedAt: true,
          hitlApproved: true, independentLocked: true,
          document: { select: { title: true } }, user: { select: { fullName: true } },
          hitlReview: { select: { reviewStatus: true, approvedAt: true, lecturerId: true,
            lecturer: { select: { fullName: true } } } },
        },
      });
      check(row, 'SESSION_NOT_FOUND');
      const review = row.hitlReview;
      check(row.hitlApproved === (review?.reviewStatus === 'APPROVED') &&
        row.hitlApproved === !!review?.approvedAt);
      check(row.hitlApproved, 'RESULT_NOT_PUBLISHED');
      check(row.independentLocked && review?.approvedAt && isValidUuid(review.lecturerId) &&
        text(review.lecturer.fullName) && review.lecturer.fullName.trim() &&
        text(row.document.title) && text(row.user.fullName));
      const final = await tx.assessment.findUnique({
        where: { sessionId_scorerType: { sessionId: id, scorerType: 'FINAL_POST_HITL' } },
        select: { sessionId: true, scorerType: true, isLocked: true, raterId: true,
          dimensionsJson: true, overallFeedback: true },
      });
      check(final?.isLocked && final.raterId === review.lecturerId);
      const turns = await tx.defenseTurn.findMany({
        where: { sessionId: id }, select: { turnIndex: true, studentAnswer: true }, orderBy: { turnIndex: 'asc' },
      });
      check(turns.length && turns.every((turn, index) => turn.turnIndex === index + 1));
      const answeredTurns = new Set(
        turns
          .filter(t => t.studentAnswer !== null && t.studentAnswer.trim().length > 0)
          .map(t => t.turnIndex),
      );
      const published = assessment({
        session_id: final.sessionId, scorer_type: final.scorerType,
        dimensions: final.dimensionsJson, overall_feedback: final.overallFeedback,
      }, id, 'FINAL_POST_HITL', answeredTurns, true);
      const { started_at, ended_at } = mapEndSession(row);
      return {
        session_id: id, thesis_title: row.document.title, student_name: row.user.fullName,
        started_at, ended_at, turn_count: turns.length, review_status: 'APPROVED',
        ai_visible: false, ai_pre_hitl: null,
        published: { assessment: published, lecturer_name: review.lecturer.fullName,
          approved_at: review.approvedAt.toISOString() },
      };
    });
  }

  return { create, submit, get, end, list, result };
}
