import { Request, Response, NextFunction } from 'express';
import { AccessError } from '../types/apiError.js';

export interface AuthUser {
  id: string;
  email: string;
  role: 'STUDENT' | 'LECTURER';
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Ngày 1-4: AUTH_DEMO_BYPASS=true cho phép test nhanh các API lõi không bị vướng Login.
 * Có thể truyền header `x-demo-role: LECTURER` để đổi vai nhanh khi test HITL.
 * Ngày 5-6 / Bản hoàn chỉnh: đặt AUTH_DEMO_BYPASS=false và kiểm tra JWT tại đây.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (process.env.AUTH_DEMO_BYPASS === 'true') {
    const demoRole = req.header('x-demo-role') === 'LECTURER' ? 'LECTURER' : 'STUDENT';
    req.user = {
      id: demoRole === 'LECTURER' ? '00000000-0000-0000-0000-000000000002' : '00000000-0000-0000-0000-000000000001',
      email: demoRole === 'LECTURER' ? 'lecturer@demo.edu' : 'student@demo.edu',
      role: demoRole,
    };
    return next();
  }

  // TODO (Ngày 5-6): Xác thực Bearer JWT token
  return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
}

// Opt-in adapter. Keep /api/me's existing demo and legacy 401 behavior intact.
export function documentAuth(req: Request, res: Response, next: NextFunction) {
  if (process.env.AUTH_DEMO_BYPASS !== 'true') return next(new AccessError('INVALID_USER'));
  const role = req.header('x-demo-role');
  if (role !== undefined && role !== 'STUDENT' && role !== 'LECTURER') {
    return next(new AccessError('NOT_AUTHORIZED'));
  }
  return authMiddleware(req, res, next);
}
