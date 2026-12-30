const errors = {
  INVALID_UUID: [400, 'Invalid document identifier.'],
  FILE_REQUIRED: [400, 'A PDF file is required.'],
  TITLE_REQUIRED: [400, 'A title is required.'],
  INVALID_TITLE: [400, 'Invalid title.'],
  INVALID_FILE_NAME: [400, 'Invalid file name.'],
  INVALID_MULTIPART: [400, 'Invalid multipart request.'],
  FILE_TOO_LARGE: [413, 'File exceeds the upload limit.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Expected a multipart PDF upload.'],
  INVALID_PDF: [422, 'Invalid PDF.'],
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
} as const

export type ApiErrorCode = keyof typeof errors

export function isApiErrorCode(code: unknown): code is ApiErrorCode {
  return typeof code === 'string' && Object.hasOwn(errors, code)
}

export class ApiError extends Error {
  readonly status: number
  readonly error: { code: ApiErrorCode; message: string }
  constructor(code: ApiErrorCode, form = false) {
    const [status, message] = errors[code]
    super(form && code === 'UNEXPECTED_FIELD' ? 'Unexpected form field.' : message)
    this.name = 'ApiError'
    this.status = status
    this.error = { code, message: this.message }
  }
  toJSON() { return { error: this.error } }
}
