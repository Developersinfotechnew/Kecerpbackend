import mongoose from 'mongoose';

import { env } from '../../config/env.js';
import { logger } from '../logger/index.js';

/**
 * Second, shared Mongo connection.
 *
 * KEC runs two apps against two separate clusters: the ERP and the CRM.
 * The ho-task (assign task) module needs the same data in both, so that
 * collection does not live in either app's own database. It lives in a
 * third, shared database that both apps open this connection to, pointed
 * at by `SHARED_MONGO_URI` (default: `mongodb://localhost:27017/kec_ho_tasks`
 * for dev; in production point both apps at one database, e.g. on the
 * ERP's EC2 host, so both apps read and write the same rows).
 *
 * The connection object is created at import time; queries on it wait for
 * the connection to be ready. `connectSharedMongo()` is awaited at boot so
 * the first request after startup cannot run against a cold connection.
 * Models that use it bind via `sharedConnection.model(...)` — see
 * modules/ho-task.
 *
 * Ownership in the shared HoTask document is keyed by email, not by user
 * ObjectId: the same person has a different user id in each app, but the
 * identity seed keeps the same login email in both, so email is the stable
 * cross-app join key.
 */
export const sharedConnection = mongoose.createConnection(env.sharedMongoUri, {
  serverSelectionTimeoutMS: 30_000,
  maxPoolSize: 25,
  autoIndex: !env.isProduction,
});

export async function connectSharedMongo(): Promise<void> {
  sharedConnection.on('connected', () => {
    logger.info({ shared: env.sharedMongoUri }, 'shared mongo connected');
  });
  sharedConnection.on('error', (err: unknown) => {
    logger.error({ err }, 'shared mongo connection error');
  });
  await sharedConnection.asPromise();
}

export async function disconnectSharedMongo(): Promise<void> {
  await sharedConnection.close();
  logger.info('shared mongo connection closed');
}
