import type { RequestHandler } from 'express';
import { createAuthService } from '../services/authService.js';
import { mapAuthError } from '../types/authError.js';
import { bearerAuth } from './bearerAuth.js';
import { demoEnabled } from './authPolicy.js';
import { AccessError } from '../types/apiError.js';

export interface AuthUser {
  id: string;
  email: string;
  role: 'STUDENT' | 'LECTURER';
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function createAuthentication(service = createAuthService()): RequestHandler {
  const bearer = bearerAuth(service);
  return (req, res, next) => {
    if (!demoEnabled() || req.get('Authorization') !== undefined) return bearer(req, res, next);
    const role = req.get('x-demo-role') ?? 'STUDENT';
    if (role !== 'STUDENT' && role !== 'LECTURER') return next(new AccessError('NOT_AUTHORIZED'));
    req.user = {
      id: role === 'LECTURER' ? '00000000-0000-0000-0000-000000000002' : '00000000-0000-0000-0000-000000000001',
      email: role === 'LECTURER' ? 'lecturer@demo.edu' : 'student@demo.edu',
      role,
    };
    next();
  };
}

export const authMiddleware = createAuthentication();

// Preserve the Document and Session 401/403 contract and their own error handlers.
export function createDocumentAuth(authenticate = authMiddleware): RequestHandler {
  return (req, res, next) => authenticate(req, res, error => {
    if (!error || error instanceof AccessError) return next(error);
    const { status, body } = mapAuthError(error);
    if (status === 401) return next(new AccessError('INVALID_USER'));
    res.set('Cache-Control', 'no-store').status(status).json(body);
  });
}

export const documentAuth = createDocumentAuth();
