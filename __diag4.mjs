/**
 * Objection 5 (no saved documents) — one-shot, read-only DB check.
 *
 * Run from a machine the Atlas cluster trusts:
 *   cd backend && node __diag4.mjs
 *
 * It answers, in order:
 *   1. Does the boq_indents type exist and is it active with the fields the
 *      desk sends? (a frozen or hand-edited type doc is the top suspect)
 *   2. How many indent rows exist, live and deleted?
 *   3. What did the audit log actually record for boq_indents?
 *      create/delete/update rows, with times — this is the proof of whether
 *      a save ever reached the database.
 *   4. The counter value, so a ref gap (rows deleted, counter not reset) is
 *      visible.
 *
 * Nothing here writes. Safe to run any number of times.
 */
import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';

const env = fs.readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
if (!m) { console.log('no MONGO_URI in .env'); process.exit(1); }

await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
console.log('== db:', db.name, '==');

const t = await db.collection('recordtypes')
  .find({ key: { $in: ['boq_register', 'boq_indents'] } })
  .project({ key: 1, isActive: 1, deletedAt: 1, refPrefix: 1, fields: 1, updatedAt: 1 })
  .toArray();
console.log('\n-- record types --');
if (t.length === 0) console.log('NONE FOUND — type missing, boot sync not run?');
for (const x of t) {
  console.log('TYPE', x.key, 'active=', x.isActive, 'deleted=', x.deletedAt, 'prefix=', x.refPrefix, 'typeUpdated=', x.updatedAt);
  for (const f of x.fields || []) {
    const req = f.required ? ' (req)' : '';
    const opts = f.options && f.options.length ? ' [' + f.options.join('|') + ']' : '';
    console.log('    ', f.key, f.type, req, opts);
  }
}

for (const k of ['boq_register', 'boq_indents']) {
  const live = await db.collection('records').countDocuments({ typeKey: k, deletedAt: null });
  const all = await db.collection('records').countDocuments({ typeKey: k });
  console.log(`\n-- ${k}: live=${live} total(incl deleted)=${all} --`);
}

const ind = await db.collection('records').find({ typeKey: 'boq_indents' })
  .project({ ref: 1, deletedAt: 1, projectId: 1, createdAt: 1, updatedAt: 1, data: 1 })
  .sort({ createdAt: -1 })
  .limit(10)
  .toArray();
console.log('\n-- boq_indents rows (newest 10, incl deleted) --');
for (const r of ind) {
  console.log(r.ref, 'del=', r.deletedAt, 'proj=', String(r.projectId), 'created=', r.createdAt, 'prNo=', r.data?.prNo, 'status=', r.data?.status, 'estValue=', r.data?.estValue, 'lines=', Array.isArray(r.data?.lines) ? r.data.lines.length : typeof r.data?.lines);
}

const audit = await db.collection('audit_logs')
  .find({ entity: 'Record:boq_indents' })
  .project({ action: 1, entityId: 1, actorEmail: 1, createdAt: 1 })
  .sort({ createdAt: -1 })
  .limit(20)
  .toArray();
console.log('\n-- audit: last 20 boq_indents events --');
for (const a of audit) console.log(a.createdAt, a.action, a.entityId, a.actorEmail);
if (audit.length === 0) console.log('(none — no save ever reached the database for this type)');

const counters = await db.collection('counters').find({ _id: { $in: ['boq_indents', 'boq_register'] } }).toArray();
console.log('\n-- counters --', JSON.stringify(counters));

await mongoose.disconnect();
