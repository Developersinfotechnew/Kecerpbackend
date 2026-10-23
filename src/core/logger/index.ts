import pino from 'pino';

import { env } from '../../config/env.js';

/**
 * One logger for the whole app. Structured JSON in production, readable in dev.
 *
 * Never log a password, a token, a cookie value, or a full request body. The
 * redaction list below is enforced by pino itself, so a careless
 * `logger.info({ body })` cannot leak these fields.
 */
export const logger = pino({
  level: env.isProduction ? 'info' : env.isTest ? 'silent' : 'debug',

  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'password',
      'passwordHash',
      'token',
      'accessToken',
      'refreshToken',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.accessToken',
      '*.refreshToken',
    ],
    censor: '[redacted]',
    remove: true,
  },

  ...(env.isProduction
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
        },
      }),
});

export type Logger = typeof logger;
