import mongoose from 'mongoose';
import fs from 'node:fs';

const env = fs.readFileSync('/sessions/charming-great-planck/mnt/kec-erp/backend/.env','utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
if (!m) { console.log('no uri'); process.exit(1); }

await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 15000 });
const db = mongoose.connection.db;

const types = await db.collection('recordtypes').find({ key: { $in: ['boq_register','boq_indents'] } }).project({ key:1, isActive:1, deletedAt:1, 'fields.key':1 }).toArray();
console.log('types:', JSON.stringify(types.map(t => ({ key:t.key, active:t.isActive, del:t.deletedAt, fieldCount:t.fields?.length }))));

for (const k of ['boq_register','boq_indents']) {
  const n = await db.collection('datarecords').countDocuments({ typeKey:k, deletedAt:null });
  console.log(k, 'rows:', n);
}

const boq = await db.collection('datarecords').find({ typeKey:'boq_register', deletedAt:null }).project({ ref:1, data:1, projectId:1 }).toArray();
for (const r of boq) {
  console.log('BOQ', r.ref, '| qty=', r.data?.quantity, '| rate=', r.data?.rate, '| amount=', r.data?.amount, '| status=', r.data?.status, '| desc=', String(r.data?.description ?? '').slice(0,40));
}

const ind = await db.collection('datarecords').find({ typeKey:'boq_indents' }).project({ ref:1, data:1, deletedAt:1, projectId:1 }).toArray();
for (const r of ind) console.log('IND', r.ref, JSON.stringify(r.data).slice(0,300), 'del=', r.deletedAt);

const counters = await db.collection('counters').find({}).toArray();
console.log('counters:', JSON.stringify(counters));

await mongoose.disconnect();
