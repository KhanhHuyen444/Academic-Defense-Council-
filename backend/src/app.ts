import express from 'express';
import cors from 'cors';
import { authMiddleware } from './middleware/authMiddleware.js';
import { errorMiddleware } from './middleware/errorMiddleware.js';
import { createDocumentRouter, type DocumentOptions } from './routes/documentRoutes.js';
import { createSessionRouter, type SessionOptions } from './routes/sessionRoutes.js';
import { createLecturerRouter } from './routes/lecturerRoutes.js';

export function createApp(documents?: DocumentOptions, sessions?: SessionOptions) {
  const app = express();
  app.use(cors());

  // Only Multer parses Document bodies. Unsupported upload media must reach the
  // 415 check even if a JSON parser would reject the payload first.
  const prefix = '/api/documents';
  app.use(prefix, createDocumentRouter(documents));
  app.use('/api/sessions', createSessionRouter(sessions));
  app.use('/api/lecturer/sessions', createLecturerRouter());
  app.use(express.json());
  app.use(prefix, errorMiddleware);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'backend', demoBypass: process.env.AUTH_DEMO_BYPASS === 'true' });
  });

  app.get('/api/me', authMiddleware, (req, res) => {
    res.json({ user: req.user });
  });
  return app;
}
