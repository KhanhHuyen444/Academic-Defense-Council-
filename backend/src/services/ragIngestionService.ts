import { stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import type { Prisma } from '@prisma/client';
import { AIServiceError, checkHealth as checkAiHealth, ingestDocument, type RagContractErrorCode } from '../clients/aiServiceClient.js';
import { uploadRoot } from '../config/uploadConfig.js';
import { prisma } from '../lib/prisma.js';
import { isValidUuid, validatePdfSignature } from '../utils/validation.js';

type IngestionDb = Pick<Prisma.TransactionClient, 'document'>;
type FailureCode = 'INVALID_DOCUMENT' | 'FILE_UNAVAILABLE' | 'DATABASE_CLAIM_FAILED'
  | 'DATABASE_COMPLETE_FAILED' | 'DATABASE_FAILED_UPDATE' | 'DATABASE_RECOVERY_FAILED'
  | 'AI_SERVICE_UNHEALTHY' | 'RECOVERY_BATCH_STOPPED'
  | 'PROCESSING_FAILED' | AIServiceError['code'];
type IngestionOutcome = 'READY' | 'SKIPPED' | 'FAILED_LOCAL' | 'FAILED_TRANSIENT';

const DEFAULT_HEALTH_ATTEMPTS = 3;
const DEFAULT_HEALTH_DELAY_MS = 5_000;

export interface IngestionIncident {
  documentId: string;
  code: FailureCode;
  durationMs?: number;
  httpStatus?: number;
  errorCode?: RagContractErrorCode;
  downstreamOutcomeUnknown?: boolean;
}

export interface IngestionSuccessEvent {
  documentId: string;
  status: 'READY';
  durationMs: number;
}

interface IngestionOptions {
  db?: IngestionDb;
  ingest?: typeof ingestDocument;
  checkHealth?: () => Promise<boolean>;
  healthCheckAttempts?: number;
  healthCheckDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  storageRoot?: string;
  report?: (event: IngestionIncident) => void;
  onSuccess?: (event: IngestionSuccessEvent) => void;
}

function isTransientRecoveryStopError(error: AIServiceError): boolean {
  return (
    error.code === 'NETWORK_ERROR' ||
    error.code === 'TIMEOUT' ||
    error.code === 'HTTP_5XX' ||
    (error.code === 'HTTP_4XX' && error.httpStatus === 429)
  );
}

export function createRagIngestionService({
  db = prisma,
  ingest = ingestDocument,
  checkHealth = checkAiHealth,
  healthCheckAttempts = DEFAULT_HEALTH_ATTEMPTS,
  healthCheckDelayMs = DEFAULT_HEALTH_DELAY_MS,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  storageRoot = uploadRoot,
  report = event => console.error('RAG ingestion', event),
  onSuccess = event => console.info('RAG ingestion completed', event),
}: IngestionOptions = {}) {
  function record(
    documentId: string,
    code: FailureCode,
    details?: {
      durationMs?: number;
      httpStatus?: number;
      errorCode?: RagContractErrorCode;
      downstreamOutcomeUnknown?: boolean;
    },
  ) {
    const event: IngestionIncident = {
      documentId,
      code,
      ...(details?.durationMs !== undefined ? { durationMs: details.durationMs } : {}),
      ...(details?.httpStatus !== undefined ? { httpStatus: details.httpStatus } : {}),
      ...(details?.errorCode !== undefined ? { errorCode: details.errorCode } : {}),
      ...(details?.downstreamOutcomeUnknown ? { downstreamOutcomeUnknown: true } : {}),
    };
    try { report(event); } catch { /* Reporting must not interrupt processing. */ }
  }

  function recordSuccess(documentId: string, durationMs: number) {
    try { onSuccess({ documentId, status: 'READY', durationMs }); } catch { /* Logging must not interrupt processing. */ }
  }

  function assertIngestConfig() {
    const validator = (ingest as { validateConfig?: () => void }).validateConfig;
    if (typeof validator === 'function') {
      validator();
    }
  }

  async function runDocumentIngestion(documentId: string): Promise<IngestionOutcome> {
    assertIngestConfig();
    if (!isValidUuid(documentId)) {
      record(documentId, 'INVALID_DOCUMENT');
      return 'SKIPPED';
    }
    let claimed: boolean;
    try {
      const result = await db.document.updateMany({
        where: { id: documentId, status: 'UPLOADED' }, data: { status: 'PROCESSING' },
      });
      claimed = result.count === 1;
    } catch {
      record(documentId, 'DATABASE_CLAIM_FAILED');
      return 'SKIPPED';
    }
    if (!claimed) return 'SKIPPED';

    let failure: FailureCode = 'PROCESSING_FAILED';
    let transientFailure = false;
    let ingestStartedAt: number | undefined;
    try {
      const document = await db.document.findUnique({
        where: { id: documentId }, select: { filePath: true },
      });
      const relativePath = `documents/${documentId.toLowerCase()}.pdf`;
      if (!document || document.filePath !== relativePath) {
        failure = 'INVALID_DOCUMENT';
        throw new Error();
      }
      failure = 'FILE_UNAVAILABLE';
      const localPath = join(storageRoot, relativePath);
      if (!(await stat(localPath)).isFile()) throw new Error();
      await validatePdfSignature(localPath);
      // Optional mount point as seen by AI Service, for separate containers or hosts.
      const aiRoot = process.env.AI_SERVICE_UPLOAD_ROOT;
      if (aiRoot && !posix.isAbsolute(aiRoot) && !win32.isAbsolute(aiRoot)) throw new Error();
      const aiPath = aiRoot
        ? (aiRoot.startsWith('/') ? posix.join(aiRoot, relativePath) : win32.join(aiRoot, relativePath))
        : localPath;
      failure = 'PROCESSING_FAILED';
      ingestStartedAt = Date.now();
      const result = await ingest(documentId, aiPath);
      const durationMs = Math.max(0, Date.now() - ingestStartedAt);
      failure = 'DATABASE_COMPLETE_FAILED';
      const updated = await db.document.updateMany({
        where: { id: documentId, status: 'PROCESSING' },
        data: {
          status: 'READY', totalPages: result.total_pages,
          domainContext: { ...result.domain_context },
        },
      });
      if (updated.count === 1) {
        recordSuccess(documentId, durationMs);
        return 'READY';
      }

      // Completion update affected != 1 row: always report incident and re-check status
      // so a row still stuck in PROCESSING moves to FAILED without overwriting READY/FAILED.
      record(documentId, 'DATABASE_COMPLETE_FAILED', { durationMs });
      let currentStatus: string | undefined;
      let lookupFailed = false;
      try {
        const current = await db.document.findUnique({
          where: { id: documentId }, select: { status: true },
        });
        if (!current || current.status === 'READY' || current.status === 'FAILED') {
          return 'FAILED_LOCAL';
        }
        currentStatus = current.status;
      } catch {
        lookupFailed = true;
      }
      if (currentStatus === 'PROCESSING' || lookupFailed) {
        try {
          const failed = await db.document.updateMany({
            where: { id: documentId, status: 'PROCESSING' }, data: { status: 'FAILED' },
          });
          if (failed.count !== 1 && currentStatus === 'PROCESSING') {
            record(documentId, 'DATABASE_FAILED_UPDATE');
          }
        } catch {
          record(documentId, 'DATABASE_FAILED_UPDATE');
        }
      }
      return 'FAILED_LOCAL';
    } catch (error) {
      const durationMs = ingestStartedAt !== undefined ? Math.max(0, Date.now() - ingestStartedAt) : undefined;
      if (error instanceof AIServiceError) {
        transientFailure = isTransientRecoveryStopError(error);
        record(documentId, error.code, {
          durationMs,
          httpStatus: error.httpStatus,
          errorCode: error.errorCode,
          // Client-side TIMEOUT aborts waiting for FastAPI, so downstream RAG ingestion
          // (chunk upsert / DomainContext extraction) may still complete after timeout.
          downstreamOutcomeUnknown: error.code === 'TIMEOUT',
        });
      } else {
        record(documentId, failure, { durationMs });
      }
    }
    try {
      const updated = await db.document.updateMany({
        where: { id: documentId, status: 'PROCESSING' }, data: { status: 'FAILED' },
      });
      if (updated.count !== 1) record(documentId, 'DATABASE_FAILED_UPDATE');
    } catch {
      record(documentId, 'DATABASE_FAILED_UPDATE');
    }
    return transientFailure ? 'FAILED_TRANSIENT' : 'FAILED_LOCAL';
  }

  async function processDocumentIngestion(documentId: string): Promise<void> {
    await runDocumentIngestion(documentId);
  }

  async function waitForAiServiceHealth(): Promise<boolean> {
    const attempts = Math.max(1, healthCheckAttempts);
    for (let i = 0; i < attempts; i++) {
      let healthy = false;
      try {
        healthy = await checkHealth();
      } catch {
        healthy = false;
      }
      if (healthy) return true;
      if (i + 1 < attempts) {
        await sleep(healthCheckDelayMs);
      }
    }
    return false;
  }

  /**
   * Recover UPLOADED documents safely on Backend startup using the atomic claim.
   * PROCESSING documents are intentionally NOT reset because the current Document schema
   * has no processing timestamp or lease column to distinguish active vs orphaned work.
   */
  async function recoverPendingDocuments(limit = 50): Promise<string[]> {
    assertIngestConfig();
    if (typeof db.document.findMany !== 'function') return [];
    let pending: Array<{ id: string }>;
    try {
      pending = await db.document.findMany({
        where: { status: 'UPLOADED' },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
    } catch {
      record('startup-recovery', 'DATABASE_RECOVERY_FAILED');
      return [];
    }

    if (pending.length === 0) return [];

    const healthy = await waitForAiServiceHealth();
    if (!healthy) {
      record('startup-recovery', 'AI_SERVICE_UNHEALTHY');
      return [];
    }

    const recoveredIds: string[] = [];
    for (const doc of pending) {
      const outcome = await runDocumentIngestion(doc.id);
      if (outcome === 'READY') {
        recoveredIds.push(doc.id);
      } else if (outcome === 'FAILED_TRANSIENT') {
        record('startup-recovery', 'RECOVERY_BATCH_STOPPED');
        break;
      }
    }
    return recoveredIds;
  }

  return { processDocumentIngestion, recoverPendingDocuments };
}
