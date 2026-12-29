import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { DefenseTechLogRecord } from '../clients/defenseApiClient.js';

export interface TechnicalLogPersistParams {
  logs: readonly DefenseTechLogRecord[];
  sessionId: string | null;
  requestSessionId: string;
  answeredTurnIndex?: number;
  generatedTurnIndex: number;
  resultUsed: boolean | null;
}

export function deduplicateTechLogs(logs: readonly DefenseTechLogRecord[]): DefenseTechLogRecord[] {
  const result: DefenseTechLogRecord[] = [];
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
    resultUsed: params.resultUsed,
  }));
}

export async function persistTechnicalLogsInTx(
  tx: Prisma.TransactionClient,
  params: TechnicalLogPersistParams,
): Promise<number> {
  const rows = buildTechnicalLogRows(params);
  if (rows.length === 0) return 0;
  if (typeof tx.technicalLog?.createMany !== 'function') return 0;
  const created = await tx.technicalLog.createMany({
    data: rows,
    skipDuplicates: true,
  });
  return created.count;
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
      if (typeof tx.technicalLog?.createMany !== 'function') return;
      await tx.technicalLog.createMany({
        data: rows,
        skipDuplicates: true,
      });
    }, { isolationLevel: 'ReadCommitted' });
  } catch {
    if (onPersistError) {
      try { onPersistError(params.requestSessionId); } catch { /* ignore */ }
    }
  }
}
