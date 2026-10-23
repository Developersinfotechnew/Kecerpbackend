import mongoose, { type ClientSession } from 'mongoose';

import { logger } from '../logger/index.js';
import { errors, isAppError } from '../errors/index.js';

/**
 * Runs work inside a MongoDB transaction, committing or aborting it.
 *
 * Every write in the callback must take `session` as the second argument, for
 * example `Project.create(doc, { session })`. A write that omits the session
 * runs outside the transaction, so it would survive an abort. That is the one
 * way to break fan-out, so the helper exists to make the mistake hard rather
 * than to hand out a raw session.
 *
 * Requires a replica set. Atlas Serverless M0 and a plain standalone mongod
 * have no transaction support and this throws.
 *
 * The failure is logged with the driver's message. Swallowing it here was the
 * worst failure mode: a deployment without replica sets produced "The write
 * could not be completed and was rolled back", which says nothing, and it took
 * a whole debug round to discover that Serverless rejects transactions. The
 * real driver error names the reason.
 */
export async function withTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();

  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result as T;
  } catch (err) {
    // A validation or conflict error raised inside the callback carries a
    // useful message and code. Rethrow it unchanged so the client sees
    // "code already exists", not a generic rollback notice.
    if (isAppError(err)) throw err;

    // Keep the driver message. It is the only place that says whether the
    // deployment lacks replica set support, the connection dropped, or the
    // write genuinely conflicted.
    const detail = err instanceof Error ? err.message : String(err);
    logger.warn({ err }, 'transaction failed');
    throw errors.internal('Transaction failed: ' + detail);
  } finally {
    await session.endSession();
  }
}
