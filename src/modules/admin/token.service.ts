import jwt from 'jsonwebtoken';

import { env } from '../../config/env.js';
import { errors } from '../../core/errors/index.js';
import type { AuthUser } from '../../core/types/auth.js';

/**
 * Access token contents.
 *
 * The token carries the permission snapshot so `requirePerm` does not hit the
 * database on every request. That snapshot is refreshed at login and at
 * refresh, so a role edit takes effect on the next token issue, not mid-session.
 */
export interface AccessTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  projectScopeAll: boolean;
  projectIds: string[];
  clientIds: string[];
  moduleAccess: Record<string, 'view' | 'add' | 'edit' | 'full'>;
  services: string[];
}

export function signAccessToken(user: AuthUser): string {
  const payload: AccessTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    permissions: user.permissions ?? [],
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds.map(String),
    clientIds: user.clientIds.map(String),
    moduleAccess: user.moduleAccess ?? {},
    services: user.services ?? [],
  };

  return jwt.sign(payload, env.jwt.accessSecret, {
    expiresIn: env.jwt.accessTtl,
    issuer: 'kec-erp',
    audience: 'kec-erp-web',
  } as jwt.SignOptions);
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.jwt.accessSecret, {
      issuer: 'kec-erp',
      audience: 'kec-erp-web',
    });

    if (typeof decoded === 'string') {
      throw errors.tokenInvalid();
    }

    return decoded as AccessTokenPayload;
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw errors.tokenExpired();
    }
    if (err instanceof jwt.JsonWebTokenError) {
      throw errors.tokenInvalid();
    }
    throw err;
  }
}

export interface RefreshTokenPayload {
  sub: string;
  family: string;
}

export function signRefreshToken(payload: RefreshTokenPayload): string {
  return jwt.sign(payload, env.jwt.refreshSecret, {
    expiresIn: `${env.jwt.refreshTtlDays}d`,
    issuer: 'kec-erp',
    audience: 'kec-erp-web',
  } as jwt.SignOptions);
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  try {
    return jwt.verify(token, env.jwt.refreshSecret, {
      issuer: 'kec-erp',
      audience: 'kec-erp-web',
    }) as RefreshTokenPayload;
  } catch {
    throw errors.tokenInvalid('Refresh token invalid');
  }
}
