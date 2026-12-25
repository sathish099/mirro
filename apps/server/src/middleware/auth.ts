import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

export type BoardRole = 'owner' | 'editor' | 'commenter' | 'viewer';

export interface AuthClaims {
  userId: string;
  boardId: string;
  role: BoardRole;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthClaims;
    }
  }
}

export const JWT_SECRET = process.env.JWT_SECRET || 'change-me-in-prod';

if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || JWT_SECRET === 'change-me-in-prod')) {
  throw new Error('JWT_SECRET must be set to a strong secret in production');
}

export interface UserClaims {
  userId: string;
  scope: 'user';
}

export function signUserToken(userId: string): string {
  return jwt.sign({ userId, scope: 'user' } satisfies UserClaims, JWT_SECRET, { expiresIn: '7d' });
}

export function requireUserAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.header('Authorization');
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing bearer token' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as Partial<UserClaims & AuthClaims>;
    if (!decoded.userId) {
      res.status(401).json({ error: 'Invalid token claims' });
      return;
    }
    req.auth = {
      userId: decoded.userId,
      boardId: decoded.boardId || '',
      role: (decoded.role || 'viewer') as BoardRole,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function signBoardToken(claims: AuthClaims): string {
  return jwt.sign(claims, JWT_SECRET, { expiresIn: '24h' });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.header('Authorization');
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing bearer token' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthClaims;
    const boardIdParam = req.params.boardId;
    if (boardIdParam && decoded.boardId !== boardIdParam) {
      res.status(403).json({ error: 'Token board mismatch' });
      return;
    }
    req.auth = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(...allowed: BoardRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!allowed.includes(req.auth.role)) {
      res.status(403).json({ error: 'Forbidden for role' });
      return;
    }
    next();
  };
}
