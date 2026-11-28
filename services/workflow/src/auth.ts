// Demo authentication: POST /auth/demo-login hands out a signed JWT, requireRole() checks it on each route.
// The token carries role, district and centre, so "can this user touch this batch?" needs no extra DB query.
import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { HttpError } from '@skillpass/shared';
import { config } from './config';
import type { Role } from './db/schema';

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

export const ANY_ROLE: Role[] = ['centre', 'district_officer', 'state'];

export function signToken(user: AuthUser): string {
  return jwt.sign(user, config.JWT_SECRET, { algorithm: 'HS256', expiresIn: '8h' });
}

/** Let the request through only with a valid token whose role is one of `roles`. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';

    let user: AuthUser;
    try {
      user = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }) as AuthUser;
    } catch {
      throw new HttpError(401, 'Missing or invalid token. Log in with POST /auth/demo-login');
    }
    if (!roles.includes(user.role)) throw new HttpError(403, `Only ${roles.join(' or ')} users can do this`);

    req.user = user;
    next();
  };
}

/** The logged-in user. Use only in routes protected by requireRole(). */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'Not logged in');
  return req.user;
}

/** Centre users: only their centre's batches. District officers: only their district. State: everything. */
export function assertCanAccessBatch(user: AuthUser, batch: { centreId: string; district: string }): void {
  if (user.role === 'centre' && batch.centreId !== user.centreId) {
    throw new HttpError(403, 'This batch belongs to another centre');
  }
  if (user.role === 'district_officer' && batch.district !== user.district) {
    throw new HttpError(403, 'This batch belongs to another district');
  }
}
