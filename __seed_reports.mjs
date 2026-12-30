import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const pid = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))._id);
const by = { id: '6ad12976398fdb8c3885de1a', email: 'finance@kec.in', name: 'Meera' };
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
    isActive: true, deletedAt: null, createdAt: now, updatedAt: now, data,
  });
  console.log(typeKey, ref, JSON.stringify(data));
}

// --- Cost bookings: categories read off the live cost_budgets type options,
// so a booking never carries a category the budget view doesn't offer.
const cbType = await db.collection('record_types').findOne({ key: 'cost_budgets' });
const catField = (cbType?.fields ?? []).find((f) => f.key === 'category');
const cats = (catField?.options ?? []).filter((o) => o);
console.log('cost_budgets categories:', JSON.stringify(cats));
const cat = (i, fb) => cats[i] ?? fb;

const bookings = [
  { date: '2026-12-08', reference: 'INV-SKT-118', category: cat(0, 'Civil'), description: 'Civil works foundation invoice — Keshav Construction', bookedBy: 'Meera', amount: 6, status: 'Booked' },
  { date: '2026-12-15', reference: 'PO-0006', category: cat(3, 'Mechanical'), description: 'Rotating equipment spares invoice', bookedBy: 'Meera', amount: 14, status: 'Booked' },
  { date: '2026-12-20', reference: 'CK-HYD-7', category: cat(4, 'E&I'), description: 'Hydro test third-party certification', bookedBy: 'Meera', amount: 9, status: 'Under review' },
  { date: '2026-12-25', reference: 'CK-REV-3', category: cat(1, 'Piping'), description: 'Reversal of over-booked piping spares', bookedBy: 'Meera', amount: -4, status: 'Reversed' },
  { date: '2026-12-28', reference: 'INV-NIR-55', category: cat(5, 'Instrumentation'), description: 'Instrumentation loop check consumables', bookedBy: 'Meera', amount: 3.5, status: 'Booked' },
];
for (const b of bookings) await insert('cost_bookings', 'CK', b);

// --- Expense claims: status words read off the stored type so the
// "Pending approvals" report's pending-words match exactly.
const exType = await db.collection('record_types').findOne({ key: 'expense_claims' });
const exFields = (exType?.fields ?? []).map((f) => ({ key: f.key, options: f.options ?? [] }));
const exStatus = exFields.find((f) => f.key === 'status')?.options ?? ['Pending', 'Approved', 'Rejected'];
console.log('expense_claims statuses:', JSON.stringify(exStatus));
const st = (w, fb) => (exStatus.includes(w) ? w : exStatus[0]);

const claims = [
  { employee: 'Ravi · Store keeper', purpose: 'Site travel to vendor yard for GRN', category: 'Travel', claimDate: '2026-12-26', amount: 0.05, status: st('Pending', 'Pending') },
  { employee: 'Sanjay · Site engineer', purpose: 'Overtime — foundation concrete pour, 14 hrs', category: 'Overtime', claimDate: '2026-12-24', amount: 0.12, billNo: 'OT-02B-22', status: st('Approved', 'Approved') },
  { employee: 'Meera · Finance', purpose: 'Client site visit — RA bill certification', category: 'Travel', claimDate: '2026-12-29', amount: 0.08, gstin: '27AABCK1123Q1Z5', status: st('Pending', 'Pending') },
  { employee: 'Devraj · Civil', purpose: 'PPE consumables for erection crew', category: 'Consumables', claimDate: '2026-12-18', amount: 0.2, status: st('Rejected', 'Rejected') },
];
for (const c of claims) await insert('expense_claims', 'EXP', c);

console.log('reports seed complete');
await mongoose.disconnect();
