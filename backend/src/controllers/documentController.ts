import type { Request, Response, RequestHandler } from 'express';
import type { DocumentStatusDto, UploadDocumentDto } from '../dto/documentDto.js';
import { mapDocumentStatus, mapUploadDocument } from '../mappers/documentMapper.js';
import { createDocumentService } from '../services/documentService.js';
import { AccessError } from '../types/apiError.js';
import type { UploadLocals } from '../types/document.js';

function closed(req: Pick<Request, 'aborted'>, res: Pick<Response, 'headersSent' | 'writableEnded' | 'destroyed'>) {
  return req.aborted || res.headersSent || res.writableEnded || res.destroyed;
}

export function createDocumentController(service = createDocumentService()) {
  const uploadDocument: RequestHandler<Record<string, string>, UploadDocumentDto, unknown, unknown, UploadLocals> =
    async (req, res, next) => {
      try {
        if (closed(req, res)) return;
        if (!req.user) throw new AccessError('INVALID_USER');
        if (!res.locals.upload) throw new Error('Missing validated upload context');

        // create claims the original upload synchronously, before its first await.
        const result = await service.create(res.locals.upload, req.user);
        if (closed(req, res)) return;
        const dto = mapUploadDocument(result);
        res.set('Cache-Control', 'no-store').status(201).json(dto);
      } catch (error) {
        next(error);
      }
    };

  const getDocumentStatus: RequestHandler<{ thesisId: string }, DocumentStatusDto, unknown> =
    async (req, res, next) => {
      try {
        if (closed(req, res)) return;
        if (!req.user) throw new AccessError('INVALID_USER');
        // getStatus validates the UUID and scopes the lookup to the authenticated owner.
        const result = await service.getStatus(req.params.thesisId, req.user);
        if (closed(req, res)) return;
        const dto = mapDocumentStatus(result);
        res.set('Cache-Control', 'no-store').status(200).json(dto);
      } catch (error) {
        next(error);
      }
    };

  return { uploadDocument, getDocumentStatus };
}
