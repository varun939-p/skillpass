// Demo-login JWTs, shared by every service: the workflow service signs them, any service can check them.
// All services use the same JWT_SECRET, so a token from POST /auth/demo-login also works on the certificate service.
import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { HttpError } from './http';

export type Role = 'centre' | 'district_officer' | 'state';
export const ANY_ROLE: Role[] = ['centre', 'district_officer', 'state'];

export interface AuthUser {
  id: string;
  name: string;
  role: Role;
  district: string | null;
  centreId: string | null;
}

// Lets TypeScript know that requireRole() puts the logged-in user on `req.user`.
declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Build the sign/check functions for one secret. Each service calls this once with its JWT_SECRET. */
export function createAuth(jwtSecret: string) {
  function signToken(user: AuthUser): string {
    return jwt.sign(user, jwtSecret, { algorithm: 'HS256', expiresIn: '8h' });
  }

  /** Let the request through only with a valid token whose role is one of `roles`. */
  function requireRole(...roles: Role[]): RequestHandler {
    return (req, _res, next) => {
      const header = req.header('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';

      let user: AuthUser;
      try {
        user = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] }) as AuthUser;
      } catch {
        throw new HttpError(401, 'Missing or invalid token. Log in with POST /auth/demo-login (workflow service)');
      }
      if (!roles.includes(user.role)) throw new HttpError(403, `Only ${roles.join(' or ')} users can do this`);

      req.user = user;
      next();
    };
  }

  return { signToken, requireRole };
}

/** The logged-in user. Use only in routes protected by requireRole(). */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'Not logged in');
  return req.user;
}
