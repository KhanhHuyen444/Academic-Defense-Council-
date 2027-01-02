import { Router } from 'express';
import { createDocumentController } from '../controllers/documentController.js';
import { documentAuth } from '../middleware/authMiddleware.js';
import { requireDocumentStudent } from '../middleware/requireRole.js';
import { createUploadMiddleware } from '../middleware/uploadMiddleware.js';
import type { createDocumentService } from '../services/documentService.js';

export interface DocumentOptions {
  service?: ReturnType<typeof createDocumentService>;
  uploadDirectory?: string;
}

export function createDocumentRouter({ service, uploadDirectory }: DocumentOptions = {}, authenticate = documentAuth) {
  const router = Router();
  const controller = createDocumentController(service);
  router.post('/upload', authenticate, requireDocumentStudent,
    createUploadMiddleware(uploadDirectory), controller.uploadDocument);

  router.get('/:thesisId/status', authenticate, requireDocumentStudent, (req, _res, next) => {
    // Express checks req.fresh inside res.json, even with no-store and If-None-Match: *.
    delete req.headers['if-none-match'];
    delete req.headers['if-modified-since'];
    next();
  }, controller.getDocumentStatus);
  return router;
}
