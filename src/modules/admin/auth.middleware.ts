import type { RequestHandler } from 'express';

import { errors } from '../../core/errors/index.js';
import type { AuthUser } from '../../core/types/auth.js';
import { verifyAccessToken } from './token.service.js';

/**
 * Populates req.user from the signed access token.
 *
 * This is gate 2 of the five API gates. It proves who the caller is. It does
 * not decide what they may do; that is requirePerm and scopeProjects.
 */
export const authenticate: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(errors.unauthenticated());
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (token === '') {
    next(errors.unauthenticated());
    return;
  }

  try {
    const payload = verifyAccessToken(token);

    const user: AuthUser = {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      role: payload.role,
      permissions: payload.permissions,
      projectScopeAll: payload.projectScopeAll,
      projectIds: payload.projectIds,
      clientIds: payload.clientIds,
      moduleAccess: payload.moduleAccess ?? {},
      services: payload.services ?? [],
    };

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};
