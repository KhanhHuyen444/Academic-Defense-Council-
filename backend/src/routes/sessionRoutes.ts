import { isUtf8 } from 'node:buffer';
import { json, Router, type RequestHandler } from 'express';
import { createSessionController } from '../controllers/sessionController.js';
import { documentAuth } from '../middleware/authMiddleware.js';
import { requireRole } from '../middleware/requireRole.js';
import { sessionErrorMiddleware } from '../middleware/sessionErrorMiddleware.js';
import type { createSessionService } from '../services/sessionService.js';
import { SessionError } from '../types/sessionError.js';
import { SESSION_JSON_LIMIT } from '../utils/sessionValidation.js';

export interface SessionOptions {
  service?: ReturnType<typeof createSessionService>;
}

// strict:false lets valid JSON primitives reach the object validator (INVALID_REQUEST).
// Track empty input because Express 4 otherwise converts an empty End body to {}.
const parse = json({
  limit: SESSION_JSON_LIMIT, strict: false, type: () => true,
  verify(_req, _res, bytes) {
    if (!bytes.length) throw new SessionError('INVALID_REQUEST');
    if (!isUtf8(bytes)) throw new SessionError('INVALID_JSON');
  },
});

export const sessionJson: RequestHandler = (req, res, next) => {
  const type = req.get('Content-Type') ?? '';
  if (!/^application\/json\s*(?:;|$)/i.test(type) ||
      /;\s*charset\s*=/i.test(type) && !/;\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*(?:;|$)/i.test(type)) {
    return next(new SessionError('UNSUPPORTED_CONTENT_TYPE'));
  }
  if (!req.headers['transfer-encoding'] && !Number(req.headers['content-length'])) {
    return next(new SessionError('INVALID_REQUEST'));
  }
  parse(req, res, (error?: unknown) => {
    if (!error) return next();
    if (error instanceof SessionError) return next(error);
    const kind = typeof error === 'object' && 'type' in error ? error.type : undefined;
    switch (kind) {
      case 'entity.too.large': return next(new SessionError('REQUEST_TOO_LARGE'));
      case 'entity.parse.failed': return next(new SessionError('INVALID_JSON'));
      case 'charset.unsupported':
      case 'encoding.unsupported': return next(new SessionError('UNSUPPORTED_CONTENT_TYPE'));
      case 'request.size.invalid': return next(new SessionError('INVALID_REQUEST'));
      default: return next(error);
    }
  });
};

export const noConditionalGet: RequestHandler = (req, _res, next) => {
  delete req.headers['if-none-match'];
  delete req.headers['if-modified-since'];
  next();
};

export function createSessionRouter({ service }: SessionOptions = {}, authenticate = documentAuth) {
  const router = Router();
  const controller = createSessionController(service);
  router.use(authenticate, requireRole('STUDENT'));
  router.get('/', noConditionalGet, controller.listSessions);
  router.post('/', sessionJson, controller.createSession);
  router.post('/:sessionId/turns', sessionJson, controller.submitTurn);
  router.post('/:sessionId/end', sessionJson, controller.endSession);
  router.get('/:sessionId/result', noConditionalGet, controller.getResult);
  router.get('/:sessionId', noConditionalGet, controller.getSession);
  router.use(sessionErrorMiddleware);
  return router;
}
