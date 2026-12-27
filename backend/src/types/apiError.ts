export class AccessError extends Error {
  constructor(readonly code: 'INVALID_USER' | 'NOT_AUTHORIZED') {
    super(code);
  }
}

export interface MappedApiError {
  status: number;
  body: { error: { code: string; message: string } };
}
