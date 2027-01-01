import type { Prisma, PrismaClient } from '@prisma/client';
import { AssessmentError, createAssessmentApiClient, type AssessmentLog } from '../clients/assessmentApiClient.js';
import { prisma } from '../lib/prisma.js';
import { validateSessionState } from '../utils/sessionStateValidation.js';
import { persistTechnicalLogsInTx, persistTechnicalLogsStandalone } from './technicalLogPersistence.js';

const leaseMs = 150_000; // HTTP timeout is 120s. Expiry does not imply the provider stopped.
function ready(now: Date): Prisma.AiAssessmentJobWhereInput {
  return { OR: [{ status: 'PENDING' }, { status: 'FAILED', nextRetryAt: { lte: now } }] };
}

export function createAssessmentService({
  db = prisma,
  client,
  now = () => new Date(),
  checkReadiness,
}: {
  db?: Pick<PrismaClient, 'aiAssessmentJob' | '$transaction'>;
  client?: Pick<ReturnType<typeof createAssessmentApiClient>, 'evaluate'> &
    Partial<Pick<ReturnType<typeof createAssessmentApiClient>, 'checkHealth'>>;
  now?: () => Date;
  checkReadiness?: () => Promise<boolean>;
} = {}) {
  const defaultClient = !client;
  const api = client ?? createAssessmentApiClient();
  const isReady = checkReadiness ?? (defaultClient && api.checkHealth ? () => api.checkHealth!() : undefined);

  async function run(sessionId: string) {
    if (isReady && !(await isReady())) return;
    const start = now();
    const [claim] = await db.aiAssessmentJob.updateManyAndReturn({
      where: { sessionId, ...ready(start) },
      data: { status: 'RUNNING', attempt: { increment: 1 }, nextRetryAt: null,
        leaseExpiresAt: new Date(start.getTime() + leaseMs), lastErrorCode: null },
      select: { attempt: true },
    });
    if (!claim) return;
    const { attempt } = claim;
    const current = (): Prisma.AiAssessmentJobWhereInput => ({
      sessionId, status: 'RUNNING', attempt, leaseExpiresAt: { gt: now() },
    });
    const telemetry = (logs: AssessmentLog[], resultUsed: boolean | null) => ({
      logs, sessionId, requestSessionId: sessionId, generatedTurnIndex: null, resultUsed,
    });
    let logs: AssessmentLog[] = [];
    let committing = false;
    try {
      const row = await db.$transaction(tx => tx.defenseSession.findUnique({
        where: { id: sessionId },
        include: { document: { select: { userId: true } }, turns: { orderBy: { turnIndex: 'asc' } },
          assessments: { where: { scorerType: 'AI_PRE_HITL' }, select: { id: true } } },
      }), { isolationLevel: 'RepeatableRead' });
      if (!row || row.status !== 'COMPLETED' || row.userId !== row.document.userId ||
          row.assessments.length || row.hitlApproved ||
          validateSessionState(row.sharedState, row, 'END')?.provider.mode !== 'AI') {
        throw new AssessmentError('INELIGIBLE_SESSION');
      }
      const transcript = row.turns.flatMap(t => t.studentAnswer === null || t.studentAnswer.trim() === '' ? [] : [{
        turn_index: t.turnIndex, agent_role: t.agentRole, question: t.rawAiQuestion, answer: t.studentAnswer,
      }]);
      if (!transcript.length) throw new AssessmentError('NO_ANSWERS');
      if (!await db.aiAssessmentJob.findFirst({ where: current(), select: { sessionId: true } })) return;
      const result = await api.evaluate({ session_id: row.id, thesis_id: row.thesisId, transcript });
      logs = result.logs;
      await db.$transaction(async tx => {
        // The conditional update locks the job. No SUCCEEDED state is visible until all inserts commit.
        const won = await tx.aiAssessmentJob.updateMany({
          where: current(), data: { status: 'SUCCEEDED', leaseExpiresAt: null },
        });
        if (won.count === 1) {
          await tx.assessment.create({ data: {
            sessionId, scorerType: 'AI_PRE_HITL', isLocked: true,
            dimensionsJson: result.dimensions, overallFeedback: result.overall_feedback,
            modelVersion: logs.filter(l => l.status === 'SUCCESS').at(-1)?.model_name,
          } });
        }
        await persistTechnicalLogsInTx(tx, telemetry(logs, won.count === 1));
        committing = true;
      });
    } catch (error) {
      const code = error instanceof AssessmentError ? error.code : 'ASSESSMENT_PROCESSING_ERROR';
      if (error instanceof AssessmentError) logs = error.logs;
      // Only explicit rate-limit rejection is retried. Timeout, network loss, expired
      // leases and unknown commits need reconciliation before scheduling nextRetryAt.
      const retry = code === 'HTTP_429' && attempt < 3 &&
        logs.every(l => l.status === 'FAILED' && l.error_code === 'LLM_RATE_LIMIT');
      await persistTechnicalLogsStandalone(db, telemetry(logs, committing ? null : false),
        id => console.error('Assessment log persistence failed', id));
      await db.aiAssessmentJob.updateMany({
        where: current(), data: { status: 'FAILED', leaseExpiresAt: null, lastErrorCode: code,
          nextRetryAt: retry ? new Date(now().getTime() + attempt * 60000) : null },
      });
    }
  }

  async function recover() {
    const time = now();
    await db.aiAssessmentJob.updateMany({
      where: { status: 'RUNNING', leaseExpiresAt: { lte: time } },
      data: { status: 'FAILED', lastErrorCode: 'LEASE_EXPIRED', leaseExpiresAt: null, nextRetryAt: null },
    });
    const batch = await db.aiAssessmentJob.findMany({
      where: ready(time), orderBy: [{ updatedAt: 'asc' }, { sessionId: 'asc' }],
      select: { sessionId: true }, take: 4,
    });
    if (!batch.length) return;
    if (isReady && !(await isReady())) return;
    await Promise.all(batch.map(({ sessionId }) => run(sessionId)));
  }
  return { run, recover };
}

export function startAssessmentWorker() {
  const service = createAssessmentService();
  async function poll() {
    try { await service.recover(); }
    catch { console.error('Assessment worker recovery failed'); }
    finally { setTimeout(poll, 5000).unref(); }
  }
  void poll();
}
