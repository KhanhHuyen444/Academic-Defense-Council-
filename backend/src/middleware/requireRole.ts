import type { RequestHandler } from 'express';
import type { AuthUser } from './authMiddleware.js';
import { AccessError } from '../types/apiError.js';
import { isValidUuid } from '../utils/validation.js';

export function requireRole(role: AuthUser['role']): RequestHandler {
  return (req, _res, next) => {
    const user = req.user;
    if (!user || !isValidUuid(user.id) || typeof user.email !== 'string' || !user.email.trim()) {
      return next(new AccessError('INVALID_USER'));
    }
    if ((user.role !== 'STUDENT' && user.role !== 'LECTURER') || user.role !== role) {
      return next(new AccessError('NOT_AUTHORIZED'));
    }
    next();
  };
}

export const requireDocumentStudent = requireRole('STUDENT');
