import { Prisma } from '@prisma/client';
import { DocumentError } from '../services/documentService.js';
import { StorageError } from '../services/fileStorageService.js';
import { AccessError, type MappedApiError } from '../types/apiError.js';
import { DocumentMetadataError, UploadError } from '../types/document.js';

function response(status: number, code: string, message: string): MappedApiError {
  return { status, body: { error: { code, message } } };
}

const messages = {
  INVALID_USER: [401, 'Authentication required.'],
  NOT_AUTHORIZED: [403, 'Access denied.'],
  INVALID_UUID: [400, 'Invalid document identifier.'],
  DOCUMENT_NOT_FOUND: [404, 'Document not found.'],
  DOCUMENT_EXISTS: [409, 'Document already exists.'],
  UNKNOWN_COMMIT: [500, 'Upload outcome uncertain. Do not retry automatically.'],
  FILE_REQUIRED: [400, 'A PDF file is required.'],
  TITLE_REQUIRED: [400, 'A title is required.'],
  INVALID_TITLE: [400, 'Invalid title.'],
  INVALID_FILE_NAME: [400, 'Invalid file name.'],
  UNEXPECTED_FIELD: [400, 'Unexpected form field.'],
  TOO_MANY_FILES: [400, 'Only one file is allowed.'],
  INVALID_MULTIPART: [400, 'Invalid multipart request.'],
  FILE_TOO_LARGE: [413, 'File exceeds the upload limit.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Expected a multipart PDF upload.'],
  INVALID_PDF: [422, 'Invalid PDF.'],
} as const;

type InternalCode = 'FILE_STORAGE_ERROR' | 'STORAGE_FAILURE' | 'PUBLISHED_CLEANUP_FAILED'
  | 'DATABASE_FAILURE' | 'INVALID_DOCUMENT_METADATA' | Exclude<StorageError['code'], 'DOCUMENT_EXISTS'>;
type PublicSource = AccessError | DocumentError | UploadError | StorageError | DocumentMetadataError;
type PublicCode = Exclude<PublicSource['code'], InternalCode>;

// Only constant messages may cross the HTTP boundary. Never serialize causes or incident flags.
export function mapError(error: unknown): MappedApiError {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2024') {
    return response(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable.');
  }
  const internal = response(500, 'INTERNAL_ERROR', 'Internal server error.');
  if (error instanceof DocumentError && error.code === 'DOCUMENT_EXISTS' &&
      error.conflictSource !== 'FILE') return internal;
  if (error instanceof AccessError || error instanceof DocumentError ||
      error instanceof UploadError || error instanceof StorageError ||
      error instanceof DocumentMetadataError) {
    const catalog: Partial<Record<PublicSource['code'], readonly [number, string]>> =
      messages satisfies Record<PublicCode, readonly [number, string]>;
    const code = error.code;
    if (typeof code === 'string' && Object.hasOwn(catalog, code)) {
      const entry = catalog[code];
      if (entry) return response(entry[0], code, entry[1]);
    }
  }
  return internal;
}
