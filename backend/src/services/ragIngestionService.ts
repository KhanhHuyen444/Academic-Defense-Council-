import { stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import type { Prisma } from '@prisma/client';
import { AIServiceError, ingestDocument } from '../clients/aiServiceClient.js';
import { uploadRoot } from '../config/uploadConfig.js';
import { prisma } from '../lib/prisma.js';
import { isValidUuid, validatePdfSignature } from '../utils/validation.js';

type IngestionDb = Pick<Prisma.TransactionClient, 'document'>;
type FailureCode = 'INVALID_DOCUMENT' | 'FILE_UNAVAILABLE' | 'DATABASE_CLAIM_FAILED'
  | 'DATABASE_COMPLETE_FAILED' | 'DATABASE_FAILED_UPDATE' | 'PROCESSING_FAILED'
  | AIServiceError['code'];

interface IngestionOptions {
  db?: IngestionDb;
  ingest?: typeof ingestDocument;
  storageRoot?: string;
  report?: (event: { documentId: string; code: FailureCode }) => void;
}

export function createRagIngestionService({
  db = prisma, ingest = ingestDocument, storageRoot = uploadRoot,
  report = event => console.error('RAG ingestion', event),
}: IngestionOptions = {}) {
  function record(documentId: string, code: FailureCode) {
    try { report({ documentId, code }); } catch { /* Reporting must not interrupt processing. */ }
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
      if (updated.count !== 1) record(documentId, 'DATABASE_COMPLETE_FAILED');
      return;
    } catch (error) {
      record(documentId, error instanceof AIServiceError ? error.code : failure);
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
  return { processDocumentIngestion };
}
