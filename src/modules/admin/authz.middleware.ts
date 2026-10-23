import type { RequestHandler } from 'express';

import { errors } from '../../core/errors/index.js';

/**
 * Gate 3: module and action permission, checked server side.
 *
 * The permission array on the client is a UI hint. It decides which buttons
 * render. It never decides whether the request succeeds.
 */
export function requirePerm(permission: string): RequestHandler {
  return (req, _res, next) => {
    const user = req.user;
    if (!user) {
      next(errors.unauthenticated());
      return;
    }

    if (!user.permissions.includes(permission)) {
      next(errors.forbidden(`Missing permission: ${permission}`));
      return;
    }

    next();
  };
}

/**
 * Gate for platform-critical writes: only a named role may proceed.
 *
 * Used for approval-chain configuration. The chain matrix is the backbone of
 * who can approve what across the whole ERP, so changing it is reserved to
 * the superadmin role. A normal admin or ceo can read chains but not rewrite
 * them.
 */
export function requireRole(role: string): RequestHandler {
  return (req, _res, next) => {
    const user = req.user;
    if (!user) {
      next(errors.unauthenticated());
      return;
    }

    if (user.role !== role) {
      next(errors.forbidden(`Only ${role} may do this`));
      return;
    }

    next();
  };
}

/**
 * Gate 4 helper: the project filter every scoped query must apply.
 *
 * Returns either an explicit list, or null meaning "all projects".
 *
 * Never write a scoped query without this. A `findById(id)` that skips the
 * project filter is an IDOR: anyone who guesses an id reads anyone's record.
 */
export function scopeProjects(user: { projectScopeAll: boolean; projectIds: string[] }): {
  all: true;
} | { all: false; ids: string[] } {
  if (user.projectScopeAll) return { all: true };
  return { all: false, ids: user.projectIds.map(String) };
}
