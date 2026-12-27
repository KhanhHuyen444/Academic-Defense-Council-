import type { ErrorRequestHandler } from 'express';
import { mapError } from '../mappers/errorMapper.js';

export const errorMiddleware: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent || res.writableEnded || res.destroyed) return next(error);
  const mapped = mapError(error);
  res.set('Cache-Control', 'no-store');
  if (mapped.body.error.code === 'UNKNOWN_COMMIT') res.removeHeader('Retry-After');
  res.status(mapped.status).json(mapped.body);
};
