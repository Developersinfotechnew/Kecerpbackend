/** Read the most recent password-reset issue: audit record + OTP doc. No secrets. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const client = new MongoClient(get('MONGO_URI'));
await client.connect();
const db = client.db();
const names = (await db.listCollections().toArray()).map((x) => x.name);

// audit collection — find the most recent reset OTP issue
const auditColl = names.find((n) => /audit/i.test(n));
if (auditColl) {
  const rec = await db
    .collection(auditColl)
    .find({ action: { $in: ['password_reset_otp_issued', 'password_reset_request_unknown'] } })
    .sort({ createdAt: -1 })
    .limit(3)
    .toArray();
  console.log(`audit collection: ${auditColl} — most recent reset records:`);
  for (const r of rec) {
    console.log(
      `  ${new Date(r.createdAt).toLocaleTimeString()}  ${r.action}  ${r.actorEmail}  channels=${JSON.stringify(r.after ?? { devEcho: 'n/a' })}`,
    );
  }
}

// OTP docs — does a fresh code exist?
const otpColl = names.find((n) => /password.?reset.?otp/i.test(n)) || 'passwordresets';
try {
  const o = await db.collection(otpColl).find({}).sort({ createdAt: -1 }).limit(3).toArray();
  console.log(`\nOTP collection (${otpColl}) — most recent:`);
  for (const d of o) {
    console.log(`  ${new Date(d.createdAt).toLocaleTimeString()}  ${d.email}  attempts=${d.attemptCount}  expires=${new Date(d.expiresAt).toLocaleTimeString()}`);
  }
} catch (e) {
  console.log('OTP coll lookup failed:', e.message);
}
await client.close();
