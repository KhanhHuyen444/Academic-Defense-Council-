import express from 'express';
import { apiCors, demoEnabled, validateAuthConfig } from './middleware/authPolicy.js';
import { createAuthentication, createDocumentAuth } from './middleware/authMiddleware.js';
import { authRateLimits } from './middleware/authRateLimit.js';
import { createAuthRouter, createProfileRouter } from './routes/authRoutes.js';
import { createAuthService } from './services/authService.js';
import { errorMiddleware } from './middleware/errorMiddleware.js';
import { createDocumentRouter, type DocumentOptions } from './routes/documentRoutes.js';
import { createSessionRouter, type SessionOptions } from './routes/sessionRoutes.js';
import { createLecturerRouter } from './routes/lecturerRoutes.js';

interface AppOptions {
  lecturer?: Parameters<typeof createLecturerRouter>[0];
  limits?: ReturnType<typeof authRateLimits>;
}

export function createApp(documents?: DocumentOptions, sessions?: SessionOptions, auth = createAuthService(), options: AppOptions = {}) {
  validateAuthConfig();
  const app = express();
  const authenticate = createDocumentAuth(createAuthentication(auth));
  app.use(apiCors);
  app.use('/api/auth', createAuthRouter(auth, options.limits));

  // Only Multer parses Document bodies. Unsupported upload media must reach the
  // 415 check even if a JSON parser would reject the payload first.
  const prefix = '/api/documents';
  app.use(prefix, createDocumentRouter(documents, authenticate));
  app.use('/api/sessions', createSessionRouter(sessions, authenticate));
  app.use('/api/lecturer/sessions', createLecturerRouter(options.lecturer, authenticate));
  app.use('/api/me', createProfileRouter(auth));
  app.use(express.json());
  app.use(prefix, errorMiddleware);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'backend', demoBypass: demoEnabled() });
  });

  return app;
}
