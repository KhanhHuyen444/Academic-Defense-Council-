import type { DefenseTechLogRecord } from '../clients/defenseApiClient.js';

export type SessionErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_JSON'
  | 'INVALID_THESIS_ID'
  | 'INVALID_SESSION_ID'
  | 'INVALID_TURN_ID'
  | 'INVALID_ANSWER'
  | 'INVALID_INPUT_MODE'
  | 'UNEXPECTED_FIELD'
  | 'INVALID_USER'
  | 'NOT_AUTHORIZED'
  | 'DOCUMENT_NOT_FOUND'
  | 'SESSION_NOT_FOUND'
  | 'TURN_NOT_FOUND'
  | 'DOCUMENT_NOT_READY'
  | 'SESSION_COMPLETED'
  | 'SESSION_FAILED_SYSTEM'
  | 'TURN_ALREADY_ANSWERED'
  | 'TURN_CONFLICT'
  | 'REQUEST_TOO_LARGE'
  | 'UNSUPPORTED_CONTENT_TYPE'
  | 'INTERNAL_ERROR'
  | 'SESSION_COMMIT_UNKNOWN'
  | 'QUESTION_PROVIDER_ERROR'
  | 'QUESTION_PROVIDER_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE'
  | 'QUESTION_PROVIDER_TIMEOUT';

export class SessionError extends Error {
  constructor(
    readonly code: SessionErrorCode,
    readonly techLogs?: readonly DefenseTechLogRecord[],
  ) {
    super(code);
  }
}

export class SessionMetadataError extends Error {
  constructor() {
    super('Invalid session metadata');
  }
}
