import type { RequestHandler } from 'express';
import type { AuthService } from '../services/authService.js';
import { AuthError } from '../types/authError.js';

export function bearerAuth(service: AuthService): RequestHandler {
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const header = req.get('authorization');
    if (header === undefined) return next(new AuthError('MISSING_AUTHENTICATION'));
    const match = /^Bearer +(\S+)$/i.exec(header);
    if (!match) return next(new AuthError('INVALID_TOKEN'));
    service.authenticate(match[1]).then(({ identity, sid, profile }) => {
      req.user = identity;
      res.locals.principal = { id: identity.id, sid };
      res.locals.profile = profile;
      next();
    }).catch(next);
  };
}
