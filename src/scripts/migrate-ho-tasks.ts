import { connectMongo, disconnectMongo } from '../core/db/index.js';
import { connectSharedMongo, disconnectSharedMongo } from '../core/db/shared-connection.js';
import { User } from '../modules/admin/user.model.js';
import { HoTask } from '../modules/ho-task/ho-task.model.js';

/**
 * One-time migration for the shared ho-task register.
 *
 * Dev and prod both point `SHARED_MONGO_URI` at the ERP's own database
 * (dev: the Atlas cluster; prod: the Mongo on the EC2 host), so the
 * collection the routes read and write IS the old collection — there is
 * nothing to copy. This script does the one thing a copy can't: backfill
 * `assignedByEmail` on rows written before that field existed.
 *
 * Why it matters:
 *  - The assigner dashboard (/summary) and the tracker key by the
 *    assigner's email. Old rows have no email, so their assigner sees
 *    zero tasks there until the email is stamped.
 *  - The update ownership check falls back to the local ObjectId when the
 *    email is absent, so it still works — but the fallback is a
 *    compatibility net, not the steady state.
 *
 * Idempotent: it only touches rows whose assignedByEmail is missing or
 * empty, and resolves the email from the local roster by assignedById.
 * Re-run it any time; a second run backfills nothing.
 *
 * Run it once, from the ERP backend directory:
 *   npm run migrate:ho-tasks
 */

async function main(): Promise<void> {
  // Both connections point at the same database in this deployment; the
  // second one is opened only so the shared model is live and so we fail
  // fast if SHARED_MONGO_URI is misconfigured.
  await connectMongo();
  await connectSharedMongo();

  try {
    // The rows missing the key: null (pre-field) or empty string.
    const docs = await HoTask.find({
      $or: [{ assignedByEmail: null }, { assignedByEmail: '' }],
    })
      .lean()
      .exec();
    console.log(`ho-task rows missing assignedByEmail: ${docs.length}`);

    // Roster: local user id -> email. HoTask.assignedById is always the
    // ERP's user id (these rows were written here, before the CRM existed
    // at all), so the ERP roster is the correct lookup.
    const users = await User.find().select('_id email').lean().exec();
    const emailById = new Map(
      users.map((u) => [String(u._id), (u.email as string).toLowerCase()]),
    );

    let backfilled = 0;
    let unresolved = 0;

    for (const doc of docs) {
      // eslint-disable-next-line no-await-in-loop
      const email = emailById.get(String(doc.assignedById));
      if (!email) {
        // The assigner account was deleted. Stamp a stable sentinel so the
        // row has a key rather than staying null; the routes treat it as
        // "unknown assigner" exactly as they do today.
        // eslint-disable-next-line no-await-in-loop
        await HoTask.updateOne(
          { _id: doc._id },
          { $set: { assignedByEmail: `deleted:${doc.assignedById}` } },
        ).exec();
        unresolved += 1;
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      await HoTask.updateOne(
        { _id: doc._id },
        { $set: { assignedByEmail: email } },
      ).exec();
      backfilled += 1;
    }

    console.log(
      `done: backfilled ${backfilled}, assigner gone (${unresolved} row(s) marked deleted:)`,
    );
  } finally {
    await disconnectSharedMongo();
    await disconnectMongo();
  }
}

main().catch((err: unknown) => {
  console.error('migrate-ho-tasks failed:', err);
  process.exit(1);
});
