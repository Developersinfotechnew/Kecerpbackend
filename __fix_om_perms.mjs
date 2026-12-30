// Scratch: grant the O&M suite register permissions the four scoped demo
// users lack, so the O&M dashboard (om_shifts / maintenance_schedule /
// om_lab_tests / inventory_stock) is readable and the O&M screens' forms
// are usable. Permissions are stamped onto the user doc and re-enter the
// JWT only on re-login.
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

// What the O&M suite needs: read every register the dashboards query, plus
// create/update on the log-able ones (shift log, maintenance, lab, SHE).
const GRANTS = [
  'omops:view', 'omops:create', 'omops:update',
  'cmms:view', 'cmms:create', 'cmms:update',
  'quality:view', 'quality:create', 'quality:update',
  'she:view', 'she:create',
  'spares:view',
];

// The four KEC users bound to 02-B. Client-side accounts (clientdipl etc.)
// deliberately stay out of the O&M suite.
const targets = ['pm@kec.in', 'director@kec.in', 'procurement@kec.in', 'stores@kec.in'];

for (const email of targets) {
  const user = await db.collection('users').findOne({ email, deletedAt: null });
  if (!user) {
    console.log(`${email}: not found, skipped`);
    continue;
  }
  const have = new Set(Array.isArray(user.permissions) ? user.permissions : []);
  const missing = GRANTS.filter((g) => !have.has(g));
  if (missing.length === 0) {
    console.log(`${email}: already has all O&M grants`);
    continue;
  }
  const res = await db.collection('users').updateOne(
    { _id: user._id },
    { $addToSet: { permissions: { $each: missing } } },
  );
  console.log(`${email}: +${missing.length} (${missing.join(', ')}) — ${res.modifiedCount === 1 ? 'updated' : 'NO CHANGE'}`);
}

console.log('done — re-login required for the grants to reach the JWT');
await client.close();
