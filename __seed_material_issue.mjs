import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const pid = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))._id);
const by = { id: '6ad12976398fdb8c3885de19', email: 'stores@kec.in', name: 'Ravi' };
const now = new Date();

async function insert(typeKey, refPrefix, data) {
  await db.collection('counters').updateOne(
    { _id: typeKey },
    { $inc: { seq: 1 } },
    { upsert: true, setDefaultsOnInsert: { seq: 0 } },
  );
  const seq = (await db.collection('counters').findOne({ _id: typeKey })).seq;
  const ref = `${refPrefix}-${String(seq).padStart(4, '0')}`;
  await db.collection('records').insertOne({
    typeKey, seq, ref, projectId: pid,
    createdBy: by, updatedBy: by,
    isActive: true, deletedAt: null, createdAt: now, updatedAt: now,
    data,
  });
  console.log(typeKey, ref, JSON.stringify(data));
}

// Three issues: one settled (Issued), one in its chain (Requesting), one fresh (Open).
// poRef mirrors the live purchase_orders row PO-0006; the others are store picks.
const issues = [
  {
    poRef: 'PO-0006', item: 'machine item', quantity: 40, unit: 'nos',
    activity: '02-B · Piping & interconnects',
    requestedBy: 'Site engineer · Sanjay', issuedBy: 'Store · 02-B',
    issuedOn: '2026-12-27', amount: 0.8, status: 'Issued',
    remark: 'Issued against CPX-0020 balance; 2 mtr held back pending inspection.',
  },
  {
    item: 'Hydraulic oil ISO-68', quantity: 200, unit: 'ltr',
    activity: '02-B · Rotating equipment install',
    requestedBy: 'Site engineer · Sanjay', issuedBy: 'Store · 02-B',
    issuedOn: '2026-12-29', amount: 0.22, status: 'Requesting',
  },
  {
    item: 'Welding electrode E7018 3.25 mm', quantity: 120, unit: 'kg',
    activity: '02-B · Erection & commissioning',
    requestedBy: 'Store · 02-B', issuedBy: 'Store · 02-B',
    issuedOn: '2026-12-30', amount: 0.05, status: 'Open',
  },
];
for (const i of issues) await insert('material_issue', 'MI', i);

console.log('material issue seed complete');
await mongoose.disconnect();
