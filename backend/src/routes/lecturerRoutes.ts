import { Router, type RequestHandler } from 'express';
import { documentAuth } from '../middleware/authMiddleware.js';
import { requireRole } from '../middleware/requireRole.js';
import { sessionErrorMiddleware } from '../middleware/sessionErrorMiddleware.js';
import { createLecturerService } from '../services/lecturerService.js';
import { SessionError } from '../types/sessionError.js';
import { noConditionalGet, sessionJson } from './sessionRoutes.js';

export function createLecturerRouter(service = createLecturerService(), authenticate = documentAuth) {
  const router = Router();
  router.use(authenticate, requireRole('LECTURER'), noConditionalGet);
  router.use((req, _res, next) => {
    service.authorize(req.user).then(() => {
      if (req.originalUrl.includes('?') || (req.method === 'GET' &&
          (req.headers['transfer-encoding'] || Number(req.headers['content-length']))))
        throw new SessionError('INVALID_REQUEST');
      next();
    }).catch(next);
  });

  function handle(action: 'list' | Parameters<typeof service.execute>[0]): RequestHandler {
    return (req, res, next) => {
      const result = action === 'list' ? service.list(req.user) :
        service.execute(action, req.params.id, req.user, req.body);
      result.then(dto => {
        if (!req.aborted && !res.destroyed) res.set('Cache-Control','no-store').status(200).json(dto);
      }).catch(next);
    };
  }
  router.get('/', handle('list'));
  router.get('/:id', handle('detail'));
  router.put('/:id/draft', sessionJson, handle('draft'));
  router.post('/:id/lock', sessionJson, handle('lock'));
  router.get('/:id/comparison', handle('comparison'));
  router.post('/:id/review', sessionJson, handle('review'));
  router.post('/:id/approve', sessionJson, handle('approve'));
  router.use(sessionErrorMiddleware);
  return router;
}
