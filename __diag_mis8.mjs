import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
// Registers the Reports & MIS cards read (from report-definitions.tsx).
const keys = [
  'schedule_milestones', 'cost_budgets', 'cost_bookings', 'material_tracking',
  'purchase_requirements', 'purchase_orders', 'ra_bills', 'billing_followups',
  'expense_claims', 'compliance_register', 'goods_receipts', 'inventory_stock',
  'material_issue', 'work_packages',
];
for (const k of keys) {
  const n = await db.collection('records').countDocuments({ typeKey: k, deletedAt: null });
  const c = await db.collection('counters').findOne({ _id: k });
  console.log(k.padEnd(22), 'live=', String(n).padStart(3), 'counter=', c ? c.seq : null);
}
await mongoose.disconnect();
