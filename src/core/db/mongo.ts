import mongoose from 'mongoose';

import { env } from '../../config/env.js';
import { logger } from '../logger/index.js';

/**
 * MongoDB connection.
 *
 * A replica set is mandatory, not optional. Transactions need it, and the
 * transactional outbox pattern that keeps modules loosely coupled is built on
 * multi-document transactions. docker-compose starts mongo with --replSet rs0
 * and a one-shot init job that forms the set.
 */

let connected = false;

mongoose.set('strictQuery', true);

export async function connectMongo(): Promise<void> {
  if (connected) return;

  mongoose.connection.on('connected', () => {
    logger.info('mongo connected');
  });

  mongoose.connection.on('disconnected', () => {
    connected = false;
    logger.warn('mongo disconnected');
  });

  mongoose.connection.on('error', (err: unknown) => {
    logger.error({ err }, 'mongo connection error');
  });

  await mongoose.connect(env.mongoUri, {
    // Generous on purpose. A cold replica set can take tens of seconds to
    // elect a primary, and a short timeout here looks like a connection
    // failure when the cluster is only still starting.
    serverSelectionTimeoutMS: 30_000,
    maxPoolSize: 50,
    autoIndex: !env.isProduction,
  });

  connected = true;
}

export async function disconnectMongo(): Promise<void> {
  if (!connected) return;
  await mongoose.connection.close();
  connected = false;
  logger.info('mongo connection closed');
}

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}
