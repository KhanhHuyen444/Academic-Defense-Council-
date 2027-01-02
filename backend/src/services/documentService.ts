import { randomUUID } from 'node:crypto';
import { Prisma, type Document } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { AuthUser } from '../middleware/authMiddleware.js';
import { claimTemporaryFile, type ValidatedUpload } from '../types/document.js';
import { isValidUuid, validatePdfName, validateTitle } from '../utils/validation.js';
import { createFileStorage, StorageError, type StoredFile } from './fileStorageService.js';
import { createRagIngestionService } from './ragIngestionService.js';

type Code = 'INVALID_UUID' | 'INVALID_USER' | 'NOT_AUTHORIZED' | 'DOCUMENT_NOT_FOUND'
  | 'DOCUMENT_EXISTS' | 'STORAGE_FAILURE' | 'PUBLISHED_CLEANUP_FAILED'
  | 'DATABASE_FAILURE' | 'UNKNOWN_COMMIT';

export class DocumentError extends Error {
  constructor(readonly code: Code, readonly compensation?: 'COMPENSATION_FAILED',
    readonly conflictSource?: 'FILE') {
    super(code);
  }
}

type Incident = {
  thesisId: string;
  lookup?: 'FOUND' | 'ABSENT' | 'UNAVAILABLE';
  reason: 'UNKNOWN_COMMIT' | 'COMPENSATION_FAILED' | 'PUBLISHED_CLEANUP_FAILED'
    | 'UNIQUE_CONFLICT' | 'IDENTITY_UNVERIFIED' | 'COMPENSATION_UNVERIFIED';
};
type Dependencies = {
  db?: Pick<Prisma.TransactionClient, 'user' | 'document'>;
  storage?: ReturnType<typeof createFileStorage>;
  report?: (event: Incident) => void;
  startIngestion?: (documentId: string) => Promise<void>;
};

// Internal projection only. HTTP response fields and lecturer access await agreement.
const createProjection = { id: true, status: true } as const;
const statusProjection = { ...createProjection, totalPages: true, domainContext: true } as const;
export type CreateResult = Pick<Document, keyof typeof createProjection>;
export type StatusResult = Pick<Document, keyof typeof statusProjection>;

function rejectedWrite(error: unknown) {
  // Constraint violations and explicit transaction aborts, never a transport timeout.
  return error instanceof Prisma.PrismaClientKnownRequestError &&
    ['P2000', 'P2003', 'P2004', 'P2011', 'P2034'].includes(error.code);
}

export function createDocumentService({
  db = prisma, storage = createFileStorage(),
  report = event => console.error('Document reconciliation required', event),
  startIngestion = db === prisma ? createRagIngestionService().processDocumentIngestion : undefined,
}: Dependencies = {}) {
  function record(event: Incident) {
    try { report(event); } catch { console.error('Document reconciliation required', event); }
  }

  function studentIdentity(user: AuthUser | undefined) {
    if (!user || !isValidUuid(user.id) || typeof user.email !== 'string' || !user.email.trim()) {
      throw new DocumentError('INVALID_USER');
    }
    if (user.role !== 'STUDENT') throw new DocumentError('NOT_AUTHORIZED');
    return { id: user.id.toLowerCase(), email: user.email, role: user.role };
  }

  async function student(user: AuthUser | undefined) {
    const actor = studentIdentity(user);
    const row = await db.user.findUnique({
      where: { id: actor.id }, select: { id: true, email: true, role: true },
    }).catch(() => { throw new DocumentError('DATABASE_FAILURE'); });
    if (!row || row.id.toLowerCase() !== actor.id || row.email !== actor.email || row.role !== actor.role) {
      throw new DocumentError('INVALID_USER');
    }
    return row.id;
  }

  async function createStored(upload: ValidatedUpload, user: AuthUser | undefined): Promise<CreateResult> {
    // Take responsibility synchronously, before a response close can race the first await.
    const release = upload[claimTemporaryFile]?.();
    const id = randomUUID();
    let receipt: StoredFile | undefined;
    let userId: string;
    let title: string;
    const fileName = upload.file_name;
    try {
      userId = await student(user);
      title = validateTitle(upload.title);
      validatePdfName(fileName, 'application/pdf');
      try {
        await storage.initialize();
        receipt = await storage.store(upload.temporaryPath, id);
      } catch (error) {
        if (error instanceof StorageError) {
          if (error.code === 'DOCUMENT_EXISTS') throw new DocumentError(error.code, undefined, 'FILE');
          if (error.code === 'PUBLISHED_CLEANUP_FAILED' || error.code === 'IDENTITY_UNVERIFIED') {
            record({ thesisId: id, reason: error.code });
            if (error.code === 'PUBLISHED_CLEANUP_FAILED') throw new DocumentError(error.code);
          }
        }
        throw new DocumentError('STORAGE_FAILURE');
      }
    } finally {
      await release?.(receipt !== undefined);
    }
    const filePath = receipt.relativePath;

    try {
      return await db.document.create({
        data: { id, userId, title, fileName, filePath, status: 'UPLOADED' },
        select: createProjection,
      });
    } catch (error) {
      const conflict = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      // null means a confirmed absence; undefined means reconciliation failed.
      const saved = await db.document.findUnique({
        where: { id },
        select: { ...createProjection, userId: true, filePath: true, title: true, fileName: true },
      }).catch(() => undefined);
      if (conflict) {
        // Even identical metadata cannot attribute a unique conflict to this operation.
        const lookup = saved === undefined ? 'UNAVAILABLE' : saved === null ? 'ABSENT' : 'FOUND';
        record({ thesisId: id, reason: 'UNIQUE_CONFLICT', lookup });
        throw new DocumentError('DOCUMENT_EXISTS');
      }
      if (rejectedWrite(error)) {
        if (saved !== null || receipt.thesisId !== id) {
          record({ thesisId: id, reason: 'COMPENSATION_UNVERIFIED' });
          throw new DocumentError('DATABASE_FAILURE');
        }
        try {
          if (!await storage.remove(receipt)) throw new StorageError('IDENTITY_UNVERIFIED');
        } catch (failure) {
          const uncertain = failure instanceof StorageError &&
            (failure.code === 'IDENTITY_UNVERIFIED' || failure.code === 'UNSAFE_PATH');
          record({ thesisId: id, reason: uncertain ? 'IDENTITY_UNVERIFIED' : 'COMPENSATION_FAILED' });
          throw new DocumentError('DATABASE_FAILURE', 'COMPENSATION_FAILED');
        }
        throw new DocumentError('DATABASE_FAILURE');
      }

      // A missing row immediately after disconnect cannot rule out a late commit.
      if (saved && saved.id === id && saved.userId === userId && saved.filePath === filePath &&
          saved.title === title && saved.fileName === fileName) {
        return { id: saved.id, status: saved.status };
      }
      record({ thesisId: id, reason: 'UNKNOWN_COMMIT' });
      throw new DocumentError('UNKNOWN_COMMIT');
    }
  }

  async function create(upload: ValidatedUpload, user: AuthUser | undefined): Promise<CreateResult> {
    const result = await createStored(upload, user);
    if (result.status === 'UPLOADED' && startIngestion) {
      void Promise.resolve().then(() => startIngestion(result.id)).catch(() => {
        console.error('RAG ingestion scheduling failed', { documentId: result.id, code: 'PROCESSING_FAILED' });
      });
    }
    return result;
  }

  async function getStatus(thesisId: string, user: AuthUser | undefined): Promise<StatusResult> {
    studentIdentity(user);
    if (!isValidUuid(thesisId)) throw new DocumentError('INVALID_UUID');
    const userId = await student(user);
    const row = await db.document.findFirst({
      where: { id: thesisId.toLowerCase(), userId }, select: statusProjection,
    }).catch(() => { throw new DocumentError('DATABASE_FAILURE'); });
    if (!row) throw new DocumentError('DOCUMENT_NOT_FOUND');
    return row;
  }

  return { create, getStatus };
}
