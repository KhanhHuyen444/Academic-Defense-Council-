import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import cookieParser from 'cookie-parser';
import { originGuard } from '../middleware/authPolicy.js';
import { authRateLimits } from '../middleware/authRateLimit.js';
import { AccessError } from '../types/apiError.js';
import { registerController, sessionController, changePasswordController, updateProfileController } from '../controllers/authController.js';
import { createAuthentication } from '../middleware/authMiddleware.js';
import { bearerAuth } from '../middleware/bearerAuth.js';
import { createAuthService } from '../services/authService.js';
import { AuthError, mapAuthError } from '../types/authError.js';

const parse = express.json({ limit: '16kb' });

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const { status, body } = mapAuthError(error instanceof AccessError ? new AuthError("NOT_AUTHORIZED") : error);
  res.status(status).json(body);
};

const jsonBody: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.is('application/json')) return next(new AuthError('UNSUPPORTED_CONTENT_TYPE'));
    parse(req, res, error => {
      if (!error) return next();
      if (error.status === 413) return next(new AuthError('REQUEST_TOO_LARGE'));
      if (error.status === 415) return next(new AuthError('UNSUPPORTED_CONTENT_TYPE'));
      next(new AuthError(error.status === 400 ? 'INVALID_JSON' : 'INTERNAL_ERROR'));
    });
};

export function createAuthRouter(service = createAuthService(), limits = authRateLimits()) {
  const router = express.Router();
  router.post('/register', limits.register, jsonBody, registerController(service));
  router.post('/change-password', originGuard, bearerAuth(service), jsonBody, changePasswordController(service));
  router.post('/login', originGuard, limits.login, jsonBody, sessionController(service, 'login'));
  router.post('/refresh', originGuard, cookieParser(), sessionController(service, 'refresh'));
  router.post('/logout', originGuard, cookieParser(), sessionController(service, 'logout'));
  router.use(handleError);
  return router;
}

export function createProfileRouter(service = createAuthService()) {
  const router = express.Router();
  const bearer = bearerAuth(service);
  router.get('/', createAuthentication(service), (req, res) => {
    if (res.locals.profile) {
      delete req.headers['if-none-match'];
      delete req.headers['if-modified-since'];
    }
    res.json({ user: res.locals.profile ?? req.user });
  });
  router.patch('/', bearer, jsonBody, updateProfileController(service));
  router.use(handleError);
  return router;
}
