import type { RequestHandler } from 'express';

import { errors } from '../errors/index.js';

/**
 * Runs a Mongoose schema against the request body before the handler runs.
 *
 * This is the whole validation story: one schema, used by the model on write
 * and by this middleware on input. No second validation library.
 *
 * Unknown fields are stripped by default. That is deliberate. A request that
 * carries `role: "superadmin"` on a user-update endpoint must not have that
 * field survive into the update, even by accident.
 */
export function validateBody(schema: {
  validateAsync: (value: unknown) => Promise<unknown>;
}): RequestHandler {
  return (req, _res, next) => {
    schema
      .validateAsync(req.body)
      .then((validated) => {
        req.body = validated;
        next();
      })
      .catch((err: unknown) => {
        next(errors.validation('Request body failed validation', formatMongooseError(err)));
      });
  };
}

function formatMongooseError(err: unknown): Record<string, string> {
  if (typeof err === 'object' && err !== null && 'errors' in err) {
    const source = (err as { errors: Record<string, { message?: string }> }).errors;
    const out: Record<string, string> = {};
    for (const [field, detail] of Object.entries(source)) {
      out[field] = detail?.message ?? 'invalid';
    }
    return out;
  }
  return { _: err instanceof Error ? err.message : 'invalid' };
}
