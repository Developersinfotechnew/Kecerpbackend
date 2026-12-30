import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const pid = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))._id);
const now = new Date();

// Use live vendor names for the open POs.
const vRows = await db.collection('records').find({ typeKey: 'vendor_master', deletedAt: null }).limit(2).project({ data: 1 }).toArray();
const vendorNames = vRows.map((v) => String(v.data?.vendor ?? '')).filter(Boolean);
const v1 = vendorNames[0] ?? 'Keshav Plantations';
const v2 = vendorNames[1] ?? vendorNames[0] ?? 'Keshav Plantations';
console.log('vendors used:', v1, '|', v2);

const by = { id: '6ad12976398fdb8c3885de19', email: 'stores@kec.in', name: 'Ravi' };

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
  return ref;
}

// --- Store stock: 6 lines covering in stock / low / out / on order.
// rate is Rs per unit; the page shows value = balance x rate in lakh.
const stock = [
  { item: 'Piping A106B 4 inch Sch 40', unit: 'mtr', received: 2200, issued: 1900, returned: 50, rate: 42000, minStock: 500, asOf: '2026-12-29', status: 'Low stock' },
  { item: 'Welding electrode E7018 3.25 mm', unit: 'kg', received: 400, issued: 520, returned: 200, rate: 380, minStock: 200, asOf: '2026-12-29', status: 'In stock' },
  { item: 'Safety harness & PPE kit', unit: 'nos', received: 120, issued: 130, returned: 0, rate: 4500, minStock: 20, asOf: '2026-12-29', status: 'Out of stock' },
  { item: 'Hydraulic oil ISO-68', unit: 'ltr', received: 3000, issued: 2400, returned: 150, rate: 1100, minStock: 500, asOf: '2026-12-29', status: 'In stock' },
  { item: 'Bearing SKF 6208', unit: 'nos', received: 40, issued: 40, returned: 0, rate: 1450, minStock: 12, asOf: '2026-12-29', status: 'On order' },
  { item: 'Carbon steel plate 12 mm', unit: 'ton', received: 85, issued: 40, returned: 5, rate: 820000, minStock: 10, asOf: '2026-12-29', status: 'In stock' },
];
for (const s of stock) await insert('inventory_stock', 'ST', s);

// --- Two open POs to show in "Open POs — receive against".
const pos = [
  {
    poNo: 'CPX-0020', tbaRef: 'TBA-2026-031', ccRef: 'CC-02', vendor: v1,
    vertical: 'Capex', wbsCode: '02-B-M1.3', item: 'Piping A106B 4 inch Sch 40',
    quantity: 800, receivedQty: 350, value: 25, discipline: 'Mechanical',
    budgetChecked: 'Within budget', promised: '2027-01-18', status: 'Released',
  },
  {
    poNo: 'CPX-0021', tbaRef: 'TBA-2026-034', vendor: v2,
    vertical: 'Opex', costCentre: 'CC-OM-7.2', expenseHead: 'Spares & stores',
    item: 'Bearing SKF 6208', quantity: 120, receivedQty: 0, value: 8,
    discipline: 'Mechanical', budgetChecked: 'Within budget', promised: '2027-01-05', status: 'Approved',
  },
];
for (const p of pos) await insert('raise_po', 'CPX', p);

console.log('inventory seed complete');
await mongoose.disconnect();
