/**
 * Typed application errors.
 *
 * Every error the API returns carries a stable machine-readable code. The
 * frontend branches on the code, never on the human message, because the
 * message changes and the code does not.
 */

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'INTERNAL';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  TOKEN_EXPIRED: 401,
  TOKEN_INVALID: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

export const errors = {
  validation: (message: string, details?: unknown) =>
    new AppError('VALIDATION_FAILED', message, details),

  unauthenticated: (message = 'Authentication required') =>
    new AppError('UNAUTHENTICATED', message),

  tokenExpired: (message = 'Access token expired') =>
    new AppError('TOKEN_EXPIRED', message),

  tokenInvalid: (message = 'Access token invalid') =>
    new AppError('TOKEN_INVALID', message),

  forbidden: (message = 'You do not have access to this resource') =>
    new AppError('FORBIDDEN', message),

  notFound: (message = 'Resource not found') =>
    new AppError('NOT_FOUND', message),

  conflict: (message: string, details?: unknown) =>
    new AppError('CONFLICT', message, details),

  rateLimited: (message = 'Too many requests') =>
    new AppError('RATE_LIMITED', message),

  internal: (message = 'Something went wrong') =>
    new AppError('INTERNAL', message),
};

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
