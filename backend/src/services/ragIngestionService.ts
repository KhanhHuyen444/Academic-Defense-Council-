import { stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import type { Prisma } from '@prisma/client';
import { AIServiceError, ingestDocument, type RagContractErrorCode } from '../clients/aiServiceClient.js';
import { uploadRoot } from '../config/uploadConfig.js';
import { prisma } from '../lib/prisma.js';
import { isValidUuid, validatePdfSignature } from '../utils/validation.js';

type IngestionDb = Pick<Prisma.TransactionClient, 'document'>;
type FailureCode = 'INVALID_DOCUMENT' | 'FILE_UNAVAILABLE' | 'DATABASE_CLAIM_FAILED'
  | 'DATABASE_COMPLETE_FAILED' | 'DATABASE_FAILED_UPDATE' | 'DATABASE_RECOVERY_FAILED'
  | 'PROCESSING_FAILED' | AIServiceError['code'];

export interface IngestionIncident {
  documentId: string;
  code: FailureCode;
  httpStatus?: number;
  errorCode?: RagContractErrorCode;
}

interface IngestionOptions {
  db?: IngestionDb;
  ingest?: typeof ingestDocument;
  storageRoot?: string;
  report?: (event: IngestionIncident) => void;
}

export function createRagIngestionService({
  db = prisma, ingest = ingestDocument, storageRoot = uploadRoot,
  report = event => console.error('RAG ingestion', event),
}: IngestionOptions = {}) {
  function record(
    documentId: string,
    code: FailureCode,
    details?: { httpStatus?: number; errorCode?: RagContractErrorCode },
  ) {
    const event: IngestionIncident = {
      documentId,
      code,
      ...(details?.httpStatus !== undefined ? { httpStatus: details.httpStatus } : {}),
      ...(details?.errorCode !== undefined ? { errorCode: details.errorCode } : {}),
    };
    try { report(event); } catch { /* Reporting must not interrupt processing. */ }
  }

  async function processDocumentIngestion(documentId: string): Promise<void> {
    if (!isValidUuid(documentId)) {
      record(documentId, 'INVALID_DOCUMENT');
      return;
    }
    let claimed: boolean;
    try {
      const result = await db.document.updateMany({
        where: { id: documentId, status: 'UPLOADED' }, data: { status: 'PROCESSING' },
      });
      claimed = result.count === 1;
    } catch {
      record(documentId, 'DATABASE_CLAIM_FAILED');
      return;
    }
    if (!claimed) return;

    let failure: FailureCode = 'PROCESSING_FAILED';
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
      const result = await ingest(documentId, aiPath);
      failure = 'DATABASE_COMPLETE_FAILED';
      const updated = await db.document.updateMany({
        where: { id: documentId, status: 'PROCESSING' },
        data: {
          status: 'READY', totalPages: result.total_pages,
          domainContext: { ...result.domain_context },
        },
      });
      if (updated.count === 1) return;

      // Completion update affected != 1 row: always report incident and re-check status
      // so a row still stuck in PROCESSING moves to FAILED without overwriting READY/FAILED.
      record(documentId, 'DATABASE_COMPLETE_FAILED');
      let currentStatus: string | undefined;
      let lookupFailed = false;
      try {
        const current = await db.document.findUnique({
          where: { id: documentId }, select: { status: true },
        });
        if (!current || current.status === 'READY' || current.status === 'FAILED') return;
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
      return;
    } catch (error) {
      if (error instanceof AIServiceError) {
        record(documentId, error.code, {
          httpStatus: error.httpStatus,
          errorCode: error.errorCode,
        });
      } else {
        record(documentId, failure);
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
  }

  /**
   * Recover UPLOADED documents safely on Backend startup using the atomic claim.
   * PROCESSING documents are intentionally NOT reset because the current Document schema
   * has no processing timestamp or lease column to distinguish active vs orphaned work.
   */
  async function recoverPendingDocuments(limit = 50): Promise<string[]> {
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

    const processedIds: string[] = [];
    for (const doc of pending) {
      await processDocumentIngestion(doc.id);
      processedIds.push(doc.id);
    }
    return processedIds;
  }

  return { processDocumentIngestion, recoverPendingDocuments };
}
