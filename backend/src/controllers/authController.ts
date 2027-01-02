import type { RequestHandler, Response, CookieOptions } from 'express';
import type { AuthService } from '../services/authService.js';
import { refreshMs } from '../services/tokenService.js';
import { localEnvironment } from '../middleware/authPolicy.js';
import { AuthError } from '../types/authError.js';

const cookieName = 'refresh_token';
function cookieOptions(): CookieOptions {
  return { httpOnly: true, secure: !localEnvironment(), sameSite: 'lax', path: '/api/auth' };
}

function clear(res: Response) {
  res.clearCookie(cookieName, cookieOptions());
}

export function changePasswordController(service: AuthService): RequestHandler {
  return (req, res, next) => {
    service.changePassword(res.locals.principal, req.body).then(() => {
      clear(res);
      res.status(204).end();
    }).catch(next);
  };
}

export function updateProfileController(service: AuthService): RequestHandler {
  return (req, res, next) => {
    service.updateProfile(res.locals.principal, req.body)
      .then(user => res.json({ user })).catch(next);
  };
}

export function sessionController(service: AuthService, action: 'login' | 'refresh' | 'logout'): RequestHandler {
  return (req, res, next) => {
    const token: unknown = req.cookies?.[cookieName];
    if (action === 'logout') {
      service.logout(token).then(() => {
        clear(res);
        res.status(204).end();
      }).catch(next);
      return;
    }
    const result = action === 'login' ? service.login(req.body) : service.refresh(token);
    result.then(({ token, body }) => {
      res.cookie(cookieName, token, { ...cookieOptions(), maxAge: refreshMs });
      res.json(body);
    }).catch(error => {
      if (action === 'refresh' && error instanceof AuthError && error.code === 'INVALID_TOKEN') clear(res);
      next(error);
    });
  };
}

export function registerController(service: AuthService): RequestHandler {
  return (req, res, next) => {
    service.register(req.body)
      .then(user => res.status(201).json({ user }))
      .catch(next);
  };
}
