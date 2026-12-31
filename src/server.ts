import http from 'node:http';

import { createApp } from './app.js';
import { env } from './config/env.js';
import { connectMongo, disconnectMongo } from './core/db/index.js';
import { connectSharedMongo, disconnectSharedMongo } from './core/db/shared-connection.js';
import { logger } from './core/logger/index.js';
import { syncCatalogues } from './seed-sync.js';
import { checkDprEscalations } from './modules/records/dpr.service.js';

/**
 * Process entry point.
 *
 * Boot order matters: connect to the database first, then start listening.
 * A server that accepts requests before its database is ready answers every
 * request with a 500.
 */
async function main(): Promise<void> {
  await connectMongo();
  // The shared connection hosts the ho-task register, shared with the CRM.
  // It must be up before the app listens, for the same reason as Mongo.
  await connectSharedMongo();

  // Awaited, not fire-and-forget: the first /api/nav call must not answer with
  // a partially synced catalogue. syncCatalogues never throws — it catches and
  // warns — so a catalogue problem degrades to a warning, not a boot failure.
  await syncCatalogues();

  const app = createApp();
  const server = http.createServer(app);

  server.listen(env.port, () => {
    logger.info({ port: env.port, env: env.nodeEnv }, 'api listening');
  });

  // CR-13: the DPR cut-off escalation is a scheduled job, not a route. One
  // pass an hour, idempotent per project-day-tier, fires the in-app alerts
  // (PM + PMC director past the cut-off, CEO added the next morning). It
  // starts after the catalogue sync so the check runs against a live DB.
  const dprEscalationTimer = setInterval(() => {
    checkDprEscalations().catch((err: unknown) => {
      logger.warn({ err: String(err) }, 'dpr escalation pass failed');
    });
  }, 3_600_000);
  // Clear it when the server closes so a graceful shutdown does not fire one
  // more pass against a disconnecting database.
  server.on('close', () => {
    clearInterval(dprEscalationTimer);
  });

  // Graceful shutdown. Finish in-flight requests, then close the pool.
  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.info({ signal }, 'shutting down');

    server.close((err) => {
      if (err) {
        logger.error({ err }, 'error during server close');
      }
      void Promise.all([disconnectMongo(), disconnectSharedMongo()])
        .then(() => process.exit(0))
        .catch((closeErr: unknown) => {
          logger.error({ err: closeErr }, 'error closing mongo');
          process.exit(1);
        });
    });

    // Force exit if a hung connection refuses to drain.
    setTimeout(() => {
      logger.warn('forced shutdown after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // An unhandled rejection or uncaught exception leaves the process in an
  // unknown state. Log it and exit; the supervisor restarts a clean process.
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled rejection');
    shutdown('unhandledRejection');
  });

  process.on('uncaughtException', (err) => {
    logger.error({ err }, 'uncaught exception');
    shutdown('uncaughtException');
  });
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
