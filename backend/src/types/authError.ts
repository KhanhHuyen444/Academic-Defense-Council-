import type { MappedApiError } from './apiError.js';

const errors = {
  NOT_AUTHORIZED: [403, 'Access denied.'],
  RATE_LIMITED: [429, 'Bạn đã thực hiện quá nhiều yêu cầu. Vui lòng thử lại sau.'],
  MISSING_AUTHENTICATION: [401, 'Bearer token required.'],
  ACCESS_TOKEN_EXPIRED: [401, 'Access token expired.'],
  SESSION_REVOKED: [401, 'Session revoked.'],
  INVALID_CURRENT_PASSWORD: [400, 'Current password is incorrect.'],
  PASSWORD_REUSE: [400, 'New password must differ from current password.'],
  PASSWORD_CONFLICT: [409, 'Password changed during this request.'],
  AUTH_CONFIGURATION_ERROR: [503, 'Authentication is not configured.'],
  INVALID_TOKEN: [401, 'Authentication required.'],
  ORIGIN_DENIED: [403, 'Origin not allowed.'],
  INVALID_INPUT: [400, 'Invalid request.'],
  UNEXPECTED_FIELD: [400, 'Unexpected field.'],
  INVALID_JSON: [400, 'Invalid JSON.'],
  REQUEST_TOO_LARGE: [413, 'Request too large.'],
  UNSUPPORTED_CONTENT_TYPE: [415, 'Expected application/json.'],
  EMAIL_ALREADY_EXISTS: [409, 'Email already registered.'],
  INVALID_CREDENTIALS: [401, 'Email hoặc mật khẩu không chính xác.'],
  DATABASE_FAILURE: [503, 'Service unavailable.'],
  INTERNAL_ERROR: [500, 'Internal server error.'],
} as const;

export class AuthError extends Error {
  constructor(readonly code: keyof typeof errors, readonly reason?: 'ACCESS_TOKEN_EXPIRED' | 'SESSION_REVOKED') {
    super(code);
  }
}

export function mapAuthError(error: unknown): MappedApiError {
  const code = error instanceof AuthError ? error.reason ?? error.code : 'INTERNAL_ERROR';
  const [status, message] = errors[code];
  return { status, body: { error: { code, message } } };
}
