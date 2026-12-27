import type { ErrorRequestHandler } from 'express';
import { mapSessionError } from '../mappers/sessionErrorMapper.js';

export const sessionErrorMiddleware: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (req.aborted || res.destroyed) return;
  if (res.headersSent || res.writableEnded) return next(error);
  const { status, body } = mapSessionError(error);
  res.set('Cache-Control', 'no-store');
  if (body.error.code === 'SESSION_COMMIT_UNKNOWN') res.removeHeader('Retry-After');
  res.status(status).json(body);
};
