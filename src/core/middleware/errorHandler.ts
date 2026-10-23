import type { NextFunction, Request, Response } from 'express';

import { errors } from '../errors/index.js';
import { logger } from '../logger/index.js';

/**
 * 404 handler. Registered after all routes, before the error handler.
 *
 * A JSON body, not an HTML page. This is an API.
 */
export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(errors.notFound(`No route for ${req.method} ${req.originalUrl}`));
}

/**
 * Central error handler. The last middleware in the stack.
 *
 * Rules:
 *   - Known AppError: return its status and code.
 *   - Unknown error: log the full stack server side, return an opaque 500.
 *     Never leak a stack trace, a driver error, or an internal path to the
 *     client. That is free reconnaissance for an attacker.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const appError = toAppError(err);

  if (appError.code === 'INTERNAL') {
    logger.error({ err }, 'unhandled error');
  } else {
    logger.debug({ err: appError }, 'request failed');
  }

  res.status(appError.status).json({
    ok: false,
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details === undefined ? {} : { details: appError.details }),
    },
  });
}

function toAppError(err: unknown) {
  if (err instanceof Error && 'code' in err && 'status' in err) {
    const candidate = err as { code?: string; status?: number };
    if (typeof candidate.code === 'string' && typeof candidate.status === 'number') {
      return err as unknown as import('../errors/AppError.js').AppError;
    }
  }
  return errors.internal();
}
