import type { CreateSessionRequest, SubmitTurnRequest, GetSessionRequest, EndSessionRequest } from '../dto/sessionDto.js';
import type { InputMode } from '../types/session.js';
import { SessionError } from '../types/sessionError.js';
import { isValidUuid } from './validation.js';

export const SESSION_JSON_LIMIT = 128 * 1024;
export const MAX_ANSWER_POINTS = 10_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function fields(body: unknown, allowed: string[]): Record<string, unknown> {
  if (!isRecord(body)) throw new SessionError('INVALID_REQUEST');
  if (Object.keys(body).some(key => !allowed.includes(key))) throw new SessionError('UNEXPECTED_FIELD');
  return Object.fromEntries(Object.entries(body));
}

export function isAnswer(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || /[\0\uD800-\uDFFF]/u.test(value)) return false;
  let count = 0;
  for (const _point of value) if (++count > MAX_ANSWER_POINTS) return false;
  return true;
}

export function isInputMode(value: unknown): value is InputMode {
  return value === 'CHAT' || value === 'VOICE';
}

export function validateCreateSession(body: unknown): CreateSessionRequest {
  const data = fields(body, ['thesis_id']);
  if (!Object.hasOwn(data, 'thesis_id') || !isValidUuid(data.thesis_id)) throw new SessionError('INVALID_THESIS_ID');
  return { thesis_id: data.thesis_id };
}

export function validateGetSession(sessionId: unknown): GetSessionRequest {
  if (!isValidUuid(sessionId)) throw new SessionError('INVALID_SESSION_ID');
  return { sessionId };
}

export function validateSubmitTurn(id: unknown, body: unknown): SubmitTurnRequest {
  const { sessionId } = validateGetSession(id);
  const data = fields(body, ['turn_id', 'student_answer', 'input_mode']);
  if (!Object.hasOwn(data, 'turn_id') || !isValidUuid(data.turn_id)) throw new SessionError('INVALID_TURN_ID');
  if (!Object.hasOwn(data, 'student_answer') || !isAnswer(data.student_answer)) throw new SessionError('INVALID_ANSWER');
  if (!Object.hasOwn(data, 'input_mode') || !isInputMode(data.input_mode)) throw new SessionError('INVALID_INPUT_MODE');
  return { sessionId, body: { turn_id: data.turn_id, student_answer: data.student_answer, input_mode: data.input_mode } };
}

export function validateEndSession(id: unknown, body: unknown): EndSessionRequest {
  const { sessionId } = validateGetSession(id);
  fields(body, []);
  return { sessionId, body: {} };
}
