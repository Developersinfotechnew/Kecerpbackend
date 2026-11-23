import mongoose from 'mongoose';
import fs from 'node:fs';

const env = fs.readFileSync('/sessions/laughing-kind-ramanujan/mnt/kec-erp/backend/.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
if (!m) { console.log('no uri'); process.exit(1); }

await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const t = await db.collection('recordtypes').find({ key: { $in: ['boq_register', 'boq_indents'] } })
  .project({ key: 1, isActive: 1, deletedAt: 1, refPrefix: 1, fields: 1 }).toArray();
for (const x of t) {
  console.log('TYPE', x.key, 'active=', x.isActive, 'del=', x.deletedAt, 'prefix=', x.refPrefix);
  for (const f of x.fields || []) console.log('   ', f.key, f.type, 'req=', !!f.required, 'opts=', f.options ? f.options.join('|') : '');
}

for (const k of ['boq_register', 'boq_indents']) {
  const live = await db.collection('records').countDocuments({ typeKey: k, deletedAt: null });
  const all = await db.collection('records').countDocuments({ typeKey: k });
  console.log(k, 'live=', live, 'total=', all);
}

const ind = await db.collection('records').find({ typeKey: 'boq_indents' })
  .project({ ref: 1, data: 1, deletedAt: 1, projectId: 1, createdAt: 1 }).toArray();
for (const r of ind) console.log('IND', r.ref, 'del=', r.deletedAt, 'proj=', String(r.projectId), JSON.stringify(r.data).slice(0, 300));

const boq = await db.collection('records').find({ typeKey: 'boq_register', deletedAt: null })
  .project({ ref: 1, data: 1 }).toArray();
for (const r of boq) console.log('BOQ', r.ref, 'qty=', r.data?.quantity, 'rate=', r.data?.rate, 'amtL=', r.data?.amount, '|', String(r.data?.description ?? '').slice(0, 45));

console.log('counters:', JSON.stringify(await db.collection('counters').find({}).toArray()));
console.log('cols:', (await db.listCollections().toArray()).map((c) => c.name).filter((c) => /record|count/i.test(c)).join(', '));

await mongoose.disconnect();
