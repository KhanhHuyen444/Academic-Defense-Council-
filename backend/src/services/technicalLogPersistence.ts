import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { DefenseTechLogRecord } from '../clients/defenseApiClient.js';
import type { AssessmentLog } from '../clients/assessmentApiClient.js';

type LogRecord = DefenseTechLogRecord | AssessmentLog;

export interface TechnicalLogPersistParams {
  logs: readonly LogRecord[];
  sessionId: string | null;
  requestSessionId: string;
  answeredTurnIndex?: number;
  generatedTurnIndex: number | null;
  resultUsed: boolean | null;
}

export class TechnicalLogPersistenceError extends Error {
  constructor(
    readonly code: 'TECHNICAL_LOG_STORE_UNAVAILABLE' | 'TECHNICAL_LOG_CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'TechnicalLogPersistenceError';
  }
}

export function deduplicateTechLogs<T extends LogRecord>(logs: readonly T[]): T[] {
  const result: T[] = [];
  const seen = new Set<string>();
  for (const rec of logs) {
    const key = rec.call_id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(rec);
  }
  return result;
}

export function buildTechnicalLogRows(
  params: TechnicalLogPersistParams,
): Prisma.TechnicalLogCreateManyInput[] {
  const uniqueLogs = deduplicateTechLogs(params.logs);
  return uniqueLogs.map(rec => ({
    id: randomUUID(),
    sessionId: params.sessionId,
    requestSessionId: params.requestSessionId,
    callId: rec.call_id.toLowerCase(),
    phase: rec.phase,
    turnIndex:
      rec.phase === 'ANSWER_CLASSIFICATION'
        ? (params.answeredTurnIndex ?? null)
        : params.generatedTurnIndex,
    attempt: rec.attempt,
    agentRole: rec.agent_role,
    strategy: rec.strategy,
    modelName: rec.model_name,
    inputTokens: rec.input_tokens,
    outputTokens: rec.output_tokens,
    latencyMs: rec.latency_ms,
    callStatus: rec.status,
    errorType: rec.error_code,
    // FAILED attempts were never used to commit a session/turn.
    // SUCCESS attempts carry the caller's outcome (true / false / null for unknown commit).
    resultUsed: rec.status === 'FAILED' ? false : params.resultUsed,
  }));
}

interface ExistingTechnicalLog {
  sessionId: string | null;
  requestSessionId: string | null;
  callId: string;
  phase: string | null;
  turnIndex: number | null;
  attempt: number | null;
  agentRole: string | null;
  strategy: string | null;
  modelName: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  callStatus: string | null;
  errorType: string | null;
  resultUsed: boolean | null;
}

function sameNullableUuid(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.toLowerCase() === b.toLowerCase();
}

function isCompatibleDuplicate(
  existing: ExistingTechnicalLog,
  expected: Prisma.TechnicalLogCreateManyInput,
  allowCommittedUnknownMatch: boolean,
): boolean {
  // Immutable attempt identity & payload must always match.
  if (
    !sameNullableUuid(existing.requestSessionId, expected.requestSessionId ?? null) ||
    (existing.phase ?? null) !== (expected.phase ?? null) ||
    (existing.turnIndex ?? null) !== (expected.turnIndex ?? null) ||
    (existing.attempt ?? null) !== (expected.attempt ?? null) ||
    (existing.agentRole ?? null) !== (expected.agentRole ?? null) ||
    (existing.strategy ?? null) !== (expected.strategy ?? null) ||
    (existing.modelName ?? null) !== (expected.modelName ?? null) ||
    (existing.inputTokens ?? null) !== (expected.inputTokens ?? null) ||
    (existing.outputTokens ?? null) !== (expected.outputTokens ?? null) ||
    (existing.latencyMs ?? null) !== (expected.latencyMs ?? null) ||
    (existing.callStatus ?? null) !== (expected.callStatus ?? null) ||
    (existing.errorType ?? null) !== (expected.errorType ?? null)
  ) {
    return false;
  }

  // Session ID check:
  // On SESSION_COMMIT_UNKNOWN during create(), expected.sessionId is null (we don't know if
  // DefenseSession committed), whereas an already-committed row has sessionId === requestSessionId.
  const sessionMatches = sameNullableUuid(existing.sessionId, expected.sessionId ?? null);
  const unknownCreateCommittedMatch =
    allowCommittedUnknownMatch &&
    expected.sessionId == null &&
    sameNullableUuid(existing.sessionId, expected.requestSessionId ?? null);
  if (!sessionMatches && !unknownCreateCommittedMatch) {
    return false;
  }

  // resultUsed check:
  // On SESSION_COMMIT_UNKNOWN, a SUCCESS attempt has expected.resultUsed === null, while an
  // already-committed row has existing.resultUsed === true (which must be preserved, not overwritten).
  const expectedResultUsed = expected.resultUsed ?? null;
  const existingResultUsed = existing.resultUsed ?? null;
  if (existingResultUsed === expectedResultUsed) {
    return true;
  }
  if (
    allowCommittedUnknownMatch &&
    expected.callStatus === 'SUCCESS' &&
    expectedResultUsed === null &&
    existingResultUsed === true
  ) {
    return true;
  }
  return false;
}

async function writeAndVerifyTechnicalLogs(
  tx: Prisma.TransactionClient,
  rows: Prisma.TechnicalLogCreateManyInput[],
  allowCommittedUnknownMatch: boolean,
): Promise<number> {
  if (
    typeof tx.technicalLog?.createMany !== 'function' ||
    typeof tx.technicalLog?.findMany !== 'function'
  ) {
    throw new TechnicalLogPersistenceError(
      'TECHNICAL_LOG_STORE_UNAVAILABLE',
      'TechnicalLog persistence delegate is unavailable',
    );
  }

  const created = await tx.technicalLog.createMany({
    data: rows,
    skipDuplicates: true,
  });

  if (created.count < rows.length) {
    const existingRows = await tx.technicalLog.findMany({
      where: { callId: { in: rows.map(r => r.callId) } },
      select: {
        sessionId: true,
        requestSessionId: true,
        callId: true,
        phase: true,
        turnIndex: true,
        attempt: true,
        agentRole: true,
        strategy: true,
        modelName: true,
        inputTokens: true,
        outputTokens: true,
        latencyMs: true,
        callStatus: true,
        errorType: true,
        resultUsed: true,
      },
    });
    const byCallId = new Map<string, ExistingTechnicalLog>();
    for (const row of existingRows) {
      byCallId.set(row.callId.toLowerCase(), row);
    }
    for (const row of rows) {
      const existing = byCallId.get(row.callId.toLowerCase());
      if (!existing || !isCompatibleDuplicate(existing, row, allowCommittedUnknownMatch)) {
        throw new TechnicalLogPersistenceError(
          'TECHNICAL_LOG_CONFLICT',
          'Duplicate technical log call_id conflicts with existing record',
        );
      }
    }
  }

  return created.count;
}

export async function persistTechnicalLogsInTx(
  tx: Prisma.TransactionClient,
  params: TechnicalLogPersistParams,
): Promise<number> {
  const rows = buildTechnicalLogRows(params);
  if (rows.length === 0) return 0;
  return writeAndVerifyTechnicalLogs(tx, rows, false);
}

export async function persistTechnicalLogsStandalone(
  db: Pick<PrismaClient, '$transaction'>,
  params: TechnicalLogPersistParams,
  onPersistError?: (requestSessionId: string) => void,
): Promise<void> {
  const rows = buildTechnicalLogRows(params);
  if (rows.length === 0) return;
  try {
    await db.$transaction(async tx => {
      await writeAndVerifyTechnicalLogs(tx, rows, params.resultUsed === null);
    }, { isolationLevel: 'ReadCommitted' });
  } catch {
    if (onPersistError) {
      try { onPersistError(params.requestSessionId); } catch { /* Diagnostics must not alter outcome. */ }
    }
  }
}
