import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const pid = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))?._id);
if (!pid) { console.log('02-B not found, aborting'); process.exit(1); }

// [name, rule, asOf, bac, pct, pv, ev, ac, status]
// Realistic EVM spread: 2 behind (SPI<0.95), 1 complete, 1 not started, rest on/ahead.
const WPS = [
  ['02-B · Civil works & foundations', 'Physical %', '2026-12-29', 45, 100, 45, 45, 41, 'Complete'],
  ['02-B · Piping & interconnects', '50/100 milestone', '2026-12-29', 22, 80, 12.1, 9.7, 9.1, 'In progress'],
  ['02-B · Electrical & instrumentation', 'Physical %', '2026-12-29', 30, 70, 21, 14, 12.5, 'Behind'],
  ['02-B · Rotating equipment install', 'Milestone', '2026-12-29', 60, 55, 33, 33, 35, 'In progress'],
  ['02-B · Static equipment & structures', 'Physical %', '2026-12-29', 20, 60, 12, 7.2, 6.5, 'Behind'],
  ['02-B · Erection & commissioning', 'Milestone', '2026-12-29', 40, 15, 6, 0.9, 2.1, 'In progress'],
  ['02-B · Utility & balance plant', 'Physical %', '2026-12-29', 15, 30, 4.5, 4.5, 3.8, 'In progress'],
  ['02-B · Testing & startup', '50/100 milestone', '2026-12-29', 12, 0, 0, 0, 0, 'Not started'],
];

const now = new Date();
let seq = await db.collection('counters').findOne({ _id: 'work_packages' });
seq = seq?.seq ?? 0;
let i = 0;
for (const [name, rule, date, bac, pct, pv, ev, ac, status] of WPS) {
  seq += 1;
  const doc = {
    typeKey: 'work_packages',
    seq,
    ref: `WP-${String(seq).padStart(4, '0')}`,
    projectId: pid,
    createdBy: { id: '6ad12976398fdb8c3885de18', email: 'procurement@kec.in', name: 'Umesh' },
    updatedBy: { id: '6ad12976398fdb8c3885de18', email: 'procurement@kec.in', name: 'Umesh' },
    isActive: true,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    data: { name, projectId: pid, rule, date, bac, pctComplete: String(pct), pv, ev, ac, status },
  };
  const r = await db.collection('records').insertOne(doc);
  i += 1;
  console.log(doc.ref, name, '| PV', pv, 'EV', ev, 'AC', ac, status);
}
await db.collection('counters').updateOne(
  { _id: 'work_packages' },
  { $set: { seq } },
  { upsert: true },
);
console.log(`inserted ${i} work packages into 02-B`);
await mongoose.disconnect();
