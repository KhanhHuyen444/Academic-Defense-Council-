import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify, errors } from 'jose';
import { AuthError } from '../types/authError.js';

const issuer = 'academic-defense-council';
const audience = 'defense-api';
const algorithm = 'HS256';
const type = 'at+jwt';
const accessSeconds = 900;
export const refreshMs = 7 * 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function signingKey() {
  const raw = process.env.JWT_ACCESS_SECRET;
  const key = Buffer.from(raw ?? '', 'base64url');
  if (key.length < 32 || key.toString('base64url') !== raw || new Set(key).size < 16) {
    throw new AuthError('AUTH_CONFIGURATION_ERROR');
  }
  return key;
}

export function assertAccessConfigured(): void {
  signingKey();
}

export function signAccessToken(sub: string, sid: string) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sid }).setProtectedHeader({ alg: algorithm, typ: type })
    .setSubject(sub).setIssuer(issuer).setAudience(audience).setJti(randomUUID())
    .setIssuedAt(now).setExpirationTime(now + accessSeconds).sign(signingKey());
}

export async function verifyAccessToken(token: string) {
  const key = signingKey();
  try {
    const { payload, protectedHeader } = await jwtVerify(token, key, {
      algorithms: [algorithm], issuer, audience, typ: type, maxTokenAge: accessSeconds,
      requiredClaims: ['sub', 'sid', 'iat', 'exp'],
    });
    const { sub, sid, iat, exp } = payload;
    if (protectedHeader.typ !== type || typeof sub !== 'string' || !uuid.test(sub)
        || typeof sid !== 'string' || !uuid.test(sid) || typeof iat !== 'number'
        || !Number.isSafeInteger(iat) || exp !== iat + accessSeconds) throw new AuthError('INVALID_TOKEN');
    return { sub, sid };
  } catch (error) {
    throw new AuthError('INVALID_TOKEN', error instanceof errors.JWTExpired ? 'ACCESS_TOKEN_EXPIRED' : undefined);
  }
}

export function hashRefreshToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function newRefreshToken() {
  return randomBytes(32).toString('base64url');
}

export function validRefreshFormat(token: unknown): token is string {
  return typeof token === 'string' && token.length === 43 &&
    Buffer.from(token, 'base64url').toString('base64url') === token;
}
