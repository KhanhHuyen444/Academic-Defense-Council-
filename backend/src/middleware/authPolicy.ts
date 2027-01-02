import cors from 'cors';
import type { RequestHandler } from 'express';
import { assertAccessConfigured } from '../services/tokenService.js';
import { AuthError, mapAuthError } from '../types/authError.js';

export function localEnvironment() {
  return ['local', 'development', 'test'].includes(process.env.NODE_ENV ?? '');
}

export function demoEnabled() {
  return process.env.AUTH_DEMO_BYPASS === 'true' && localEnvironment();
}

function frontendOrigin() {
  const value = process.env.FRONTEND_ORIGIN;
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.origin !== value || value.includes('*') || !['https:', 'http:'].includes(url.protocol)) return undefined;
  if (!localEnvironment() && url.protocol !== 'https:') return undefined;
  return value;
}

export function validateAuthConfig() {
  const flag = process.env.AUTH_DEMO_BYPASS;
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('AUTH_DEMO_BYPASS must be true or false');
  if (flag === 'true' && !demoEnabled())
    throw new Error('AUTH_DEMO_BYPASS requires NODE_ENV=local, development or test');
  if (!frontendOrigin() && (!demoEnabled() || process.env.FRONTEND_ORIGIN !== undefined))
    throw new Error('FRONTEND_ORIGIN must be an exact origin, HTTPS outside local, development or test');
  if (!demoEnabled() || process.env.JWT_ACCESS_SECRET !== undefined) {
    try { assertAccessConfigured(); }
    catch { throw new Error('JWT_ACCESS_SECRET requires at least 32 random bytes encoded as base64url'); }
  }
}

export const originGuard: RequestHandler = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = frontendOrigin();
  if (!origin) return next(new AuthError('AUTH_CONFIGURATION_ERROR'));
  if (req.get('Origin') !== origin) return next(new AuthError('ORIGIN_DENIED'));
  next();
};

export const apiCors: RequestHandler = (req, res, next) => {
  res.vary('Origin');
  const origin = frontendOrigin();
  if (!origin || req.get('Origin') !== origin) {
    if (req.method !== 'OPTIONS') return next();
    const { status, body } = mapAuthError(new AuthError('ORIGIN_DENIED'));
    res.set('Cache-Control', 'no-store').status(status).json(body);
    return;
  }
  const allowedHeaders = ['Authorization', 'Content-Type'];
  if (demoEnabled()) allowedHeaders.push('x-demo-role');
  cors({ origin, credentials: true, allowedHeaders, methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'OPTIONS'] })(req, res, next);
};
