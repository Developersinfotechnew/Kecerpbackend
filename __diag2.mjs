import mongoose from 'mongoose';
import fs from 'node:fs';

const env = fs.readFileSync('/sessions/upbeat-ecstatic-turing/mnt/kec-erp/backend/.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
if (!m) { console.log('no uri'); process.exit(1); }

await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 15000 });
const db = mongoose.connection.db;

const cols = (await db.listCollections().toArray()).map((c) => c.name);
console.log('collections:', cols.filter((c) => /record|count/i.test(c)).join(', '));

const t = await db.collection('record_types').find({ key: { $in: ['boq_register', 'boq_indents'] } })
  .project({ key: 1, isActive: 1, deletedAt: 1, fields: 1 }).toArray();
for (const x of t) {
  console.log('TYPE', x.key, 'active=', x.isActive, 'del=', x.deletedAt, 'fields=', (x.fields || []).map((f) => f.key + ':' + f.type).join(','));
}

for (const k of ['boq_register', 'boq_indents']) {
  const n = await db.collection('records').countDocuments({ typeKey: k, deletedAt: null });
  const all = await db.collection('records').countDocuments({ typeKey: k });
  console.log(k, 'live=', n, 'total=', all);
}

const ind = await db.collection('records').find({ typeKey: 'boq_indents' }).project({ ref: 1, data: 1, deletedAt: 1, projectId: 1 }).toArray();
for (const r of ind) console.log('IND', r.ref, 'del=', r.deletedAt, 'proj=', String(r.projectId), JSON.stringify(r.data).slice(0, 400));

const boq = await db.collection('records').find({ typeKey: 'boq_register', deletedAt: null }).project({ ref: 1, data: 1 }).toArray();
for (const r of boq) console.log('BOQ', r.ref, '| qty=', r.data?.quantity, '| rate=', r.data?.rate, '| amount=', r.data?.amount, '| desc=', String(r.data?.description ?? '').slice(0, 40));

console.log('counters:', JSON.stringify(await db.collection('counters').find({}).toArray()));

await mongoose.disconnect();
