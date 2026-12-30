import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const proj02b = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
const pid = String(proj02b._id);
const by = { id: '6ad12976398fdb8c3885de1a', email: 'finance@kec.in', name: 'Meera' };
const now = new Date();

async function bump(typeKey) {
  await db.collection('counters').updateOne(
    { _id: typeKey },
    { $inc: { seq: 1 } },
    { upsert: true, setDefaultsOnInsert: { seq: 0 } },
  );
  return (await db.collection('counters').findOne({ _id: typeKey })).seq;
}

async function insert(typeKey, refPrefix, data) {
  const seq = await bump(typeKey);
  const ref = `${refPrefix}-${String(seq).padStart(4, '0')}`;
  await db.collection('records').insertOne({
    typeKey,
    seq,
    ref,
    projectId: pid,
    createdBy: by,
    updatedBy: by,
    isActive: true,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    data,
  });
  console.log(typeKey, ref, JSON.stringify(data));
  return ref;
}

// --- RA bills. Today 2026-12-30. Due dates place open bills one per ageing
// bucket: 0-30 (due 12-28), 31-45 (due 12-05), 46-60 (due 11-18), >60 (due 09-25).
const bills = [
  {
    milestone: 'Mobilisation & civil foundation', gross: 45, retention: 2.25, netPayable: 42.75,
    dueDate: '2026-07-15', received: 45, status: 'Settled',
    certifiedBy: 'Client engineer · Keshav Ltd', certifiedOn: '2026-07-02',
    client: 'Keshav Ltd', measuredQty: 100,
  },
  {
    milestone: 'Rotating equipment erection', gross: 60, retention: 3, netPayable: 57,
    dueDate: '2026-09-25', received: 30, status: 'Part received',
    certifiedBy: 'Client engineer · Keshav Ltd', certifiedOn: '2026-09-10',
    client: 'Keshav Ltd', measuredQty: 65,
  },
  {
    milestone: 'Piping & interconnects', gross: 22, retention: 1.1, netPayable: 20.9,
    dueDate: '2026-11-18', received: 0, status: 'Certified',
    certifiedBy: 'Client engineer · Keshav Ltd', certifiedOn: '2026-11-05',
    client: 'Keshav Ltd', measuredQty: 80,
  },
  {
    milestone: 'Electrical & instrumentation installation', gross: 30, retention: 1.5, netPayable: 28.5,
    dueDate: '2026-12-05', received: 0, status: 'Certified',
    certifiedBy: 'Client engineer · Keshav Ltd', certifiedOn: '2026-11-25',
    client: 'Keshav Ltd', measuredQty: 70,
  },
  {
    milestone: 'Utility & balance plant', gross: 15, retention: 0.75, netPayable: 14.25,
    dueDate: '2026-12-28', received: 0, status: 'Certified',
    certifiedBy: 'Client engineer · Keshav Ltd', certifiedOn: '2026-12-20',
    client: 'Keshav Ltd', measuredQty: 30,
  },
  {
    milestone: 'Erection & commissioning (RA progress)', gross: 40, retention: 2, netPayable: 38,
    dueDate: '2027-01-15', received: 0, status: 'Awaiting certification',
    client: 'Keshav Ltd', measuredQty: 15,
  },
];
const refs = [];
for (const b of bills) refs.push(await insert('ra_bills', 'RA', b));

// --- Follow-ups chasing the three overdue bills; refs captured from above.
const fus = [
  {
    billRef: refs[3], note: 'Payment approval pending at client board; escalated to the client finance head with the certification copy attached.',
    method: 'Call', raisedBy: 'Meera', raisedOn: '2026-12-28', tone: 'Unresolved',
  },
  {
    billRef: refs[4], note: 'Chased client accounting for the certified utility bill; promised disbursement with the next payment cycle.',
    method: 'Email', raisedBy: 'Meera', raisedOn: '2026-12-29', tone: 'Unresolved',
  },
  {
    billRef: refs[2], note: 'Client asked for invoice resubmission with corrected bank details; resubmitted and awaiting confirmation.',
    method: 'Meeting', raisedBy: 'Meera', raisedOn: '2026-12-26', tone: 'In progress',
  },
];
for (const f of fus) await insert('billing_followups', 'FU', f);

// --- Retention receipt: one retention release against the settled foundation bill.
await insert('collection_receipts', 'RCPT', {
  billRef: refs[0], amount: 2.25, receivedOn: '2026-12-28',
  reference: 'RTN-REL-2026-14', method: 'RTGS', against: 'Retention release', status: 'Booked',
});

console.log('billing seed complete');
await mongoose.disconnect();
