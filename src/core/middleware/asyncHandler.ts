import type { RequestHandler } from 'express';

/**
 * Wraps an async route handler so a rejected promise reaches the error handler.
 *
 * Express 5 forwards rejected promises from handlers on its own, but being
 * explicit costs one line and survives a downgrade to Express 4.
 */
export function asyncHandler(
  handler: (req: import('express').Request, res: import('express').Response) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}
