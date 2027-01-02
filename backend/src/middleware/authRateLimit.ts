import { rateLimit } from 'express-rate-limit';
import { AuthError } from '../types/authError.js';

export function authRateLimits(windowMs = 15 * 60 * 1000) {
  function perIp(limit: number) {
    return rateLimit({
      windowMs, limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      // Direct connections only. Express trust proxy stays false and ignores forwarded headers.
      validate: { xForwardedForHeader: false, forwardedHeader: false },
      handler: (_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next(new AuthError('RATE_LIMITED'));
      },
    });
  }
  return { login: perIp(10), register: perIp(5) };
}
