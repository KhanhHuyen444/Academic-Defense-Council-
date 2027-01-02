import { AuthError } from '../types/authError.js';

function fields(input: unknown, allowed: string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AuthError('INVALID_INPUT');
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new AuthError('UNEXPECTED_FIELD');
  if (!allowed.every(key => Object.hasOwn(input, key))) throw new AuthError('INVALID_INPUT');
  return input as Record<string, unknown>;
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}]/u.test(value)) throw new AuthError('INVALID_INPUT');
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > max) throw new AuthError('INVALID_INPUT');
  return trimmed;
}

function credentials(data: Record<string, unknown>, minimum: number) {
  const email = text(data.email, 254).toLowerCase();
  const parts = email.split('@');
  const [local, domain] = parts;
  if (parts.length !== 2 || local.length > 64 || !/^[a-z0-9.!#$%&'*+/=?^_{|}~-]+$/.test(local)
      || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !domain.includes('.')
      || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new AuthError('INVALID_INPUT');
  }
  return { email, password: passwordValue(data.password, minimum) };
}

function passwordValue(password: unknown, minimum: number) {
  if (typeof password !== 'string' || /\p{Cs}/u.test(password)) throw new AuthError('INVALID_INPUT');
  const length = [...password].length;
  if (length < minimum || length > 128) throw new AuthError('INVALID_INPUT');
  return password;
}

export function validateLecturer(email: unknown, password: unknown, fullName: unknown) {
  return { ...credentials({ email, password }, 15), fullName: text(fullName, 120) };
}

export function validateProfile(input: unknown) {
  return text(fields(input, ['full_name']).full_name, 120);
}

export function validatePasswordChange(input: unknown) {
  const data = fields(input, ['current_password', 'new_password']);
  return {
    current: passwordValue(data.current_password, 1),
    replacement: passwordValue(data.new_password, 15),
  };
}

export function validateRegister(input: unknown) {
  const data = fields(input, ['email', 'password', 'full_name', 'student_code']);
  return {
    ...credentials(data, 15),
    fullName: text(data.full_name, 120),
    studentCode: text(data.student_code, 64),
  };
}

export function validateLogin(input: unknown) {
  return credentials(fields(input, ['email', 'password']), 1);
}
