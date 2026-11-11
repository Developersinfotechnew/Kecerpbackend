// One-shot: lift a brute-force lockout on a user in the live DB.
// Usage:  node scripts/unlock-user.mjs admin@kec.in
//         node scripts/unlock-user.mjs            (lists locked users)
// Reads MONGO_URI from the backend .env (dotenv), same as the app.

import { config } from 'dotenv';
config({ path: new URL('../.env', import.meta.url) });

import { MongoClient } from 'mongodb';

const uri = process.env.MONGO_URI;
if (!uri) {
  console.error('MONGO_URI not set in .env — nothing to connect to.');
  process.exit(1);
}

const client = new MongoClient(uri);
await client.connect();

const email = process.argv[2] ? String(process.argv[2]).toLowerCase() : null;
const filter = email ? { email } : { lockedUntil: { $gt: new Date() } };

const users = await client.db().collection('users').find(filter).toArray();

if (users.length === 0) {
  console.log(email ? `No user with email ${email}.` : 'No locked users right now.');
}

for (const u of users) {
  const res = await client.db().collection('users').updateOne(
    { _id: u._id },
    { $set: { lockedUntil: null, failedLoginCount: 0 } },
  );
  console.log(
    `Unlocked ${u.email} (was locked until ${u.lockedUntil ? u.lockedUntil.toISOString() : 'never'}).`,
  );
}

await client.close();
