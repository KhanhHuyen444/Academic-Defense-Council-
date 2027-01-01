import type { Request, RequestHandler, Response } from 'express';
import { createSessionService } from '../services/sessionService.js';
import { AccessError } from '../types/apiError.js';
import { SessionError } from '../types/sessionError.js';

type SessionRequest = Request<Record<string, string>, unknown, unknown>;

function closed(req: SessionRequest, res: Response) {
  return req.aborted || res.headersSent || res.writableEnded || res.destroyed;
}

function handle(status: 200 | 201, run: (req: SessionRequest) => Promise<unknown>):
  RequestHandler<Record<string, string>, unknown, unknown> {
  return async (req, res, next) => {
    if (closed(req, res)) return;
    try {
      if (!req.user) throw new AccessError('INVALID_USER');
      const dto = await run(req);
      if (!closed(req, res)) res.set('Cache-Control', 'no-store').status(status).json(dto);
    } catch (error) {
      if (!req.aborted && !res.destroyed) next(error);
    }
  };
}

// Service validates each request and returns the projected DTO after persistence.
export function createSessionController(service = createSessionService()) {
  return {
    createSession: handle(201, req => service.create(req.body, req.user)),
    listSessions: handle(200, req => service.list(req.user)),
    submitTurn: handle(200, req => service.submit(req.params.sessionId, req.body, req.user)),
    getSession: handle(200, req => service.get(req.params.sessionId, req.user)),
    getResult: handle(200, req => {
      if (req.originalUrl.includes('?') || req.headers['transfer-encoding'] || Number(req.headers['content-length']))
        throw new SessionError('INVALID_REQUEST');
      return service.result(req.params.sessionId, req.user);
    }),
    endSession: handle(200, req => service.end(req.params.sessionId, req.body, req.user)),
  };
}
