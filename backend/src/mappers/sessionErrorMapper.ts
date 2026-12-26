import { Prisma } from '@prisma/client';
import { AccessError, type MappedApiError } from '../types/apiError.js';
import { SessionError, type SessionErrorCode } from '../types/sessionError.js';

const catalog: Record<SessionErrorCode, readonly [number, string]> = {
  INVALID_REQUEST: [400, 'Invalid request.'],
  INVALID_JSON: [400, 'Invalid JSON request.'],
  INVALID_THESIS_ID: [400, 'Invalid thesis identifier.'],
  INVALID_SESSION_ID: [400, 'Invalid session identifier.'],
  INVALID_TURN_ID: [400, 'Invalid turn identifier.'],
  INVALID_ANSWER: [400, 'Invalid student answer.'],
  INVALID_INPUT_MODE: [400, 'Invalid input mode.'],
  UNEXPECTED_FIELD: [400, 'Unexpected request field.'],
  INVALID_USER: [401, 'Authentication required.'],
  NOT_AUTHORIZED: [403, 'Access denied.'],
  DOCUMENT_NOT_FOUND: [404, 'Document not found.'],
  SESSION_NOT_FOUND: [404, 'Session not found.'],
  TURN_NOT_FOUND: [404, 'Turn not found.'],
  DOCUMENT_NOT_READY: [409, 'Document is not available for this session.'],
  SESSION_COMPLETED: [409, 'Session has already been completed.'],
  SESSION_FAILED_SYSTEM: [409, 'Session has ended due to a system failure.'],
  TURN_ALREADY_ANSWERED: [409, 'This turn has already been answered.'],
  TURN_CONFLICT: [409, 'Session state has changed. Reload the session.'],
  REQUEST_TOO_LARGE: [413, 'Request body exceeds the allowed limit.'],
  UNSUPPORTED_CONTENT_TYPE: [415, 'Expected an application/json request.'],
  INTERNAL_ERROR: [500, 'Internal server error.'],
  SESSION_COMMIT_UNKNOWN: [500, 'Session write outcome uncertain. Do not retry automatically.'],
  QUESTION_PROVIDER_ERROR: [502, 'Invalid question provider response.'],
  QUESTION_PROVIDER_UNAVAILABLE: [503, 'Question provider is temporarily unavailable.'],
  SERVICE_UNAVAILABLE: [503, 'Service temporarily unavailable.'],
  QUESTION_PROVIDER_TIMEOUT: [504, 'Question provider timed out.'],
};

// Only classified failures can select a public message. Never serialize the cause.
export function mapSessionError(error: unknown): MappedApiError {
  let code: SessionErrorCode = 'INTERNAL_ERROR';
  if (error instanceof SessionError || error instanceof AccessError) {
    if (typeof error.code === 'string' && Object.hasOwn(catalog, error.code)) code = error.code;
  } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2024') {
    code = 'SERVICE_UNAVAILABLE';
  }
  const [status, message] = catalog[code];
  return { status, body: { error: { code, message } } };
}
