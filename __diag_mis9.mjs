import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
for (const k of ['expense_claims', 'cost_bookings']) {
  const t = await db.collection('record_types').findOne({ key: k });
  console.log(k, '| refPrefix=', t?.refPrefix, '| fields=', JSON.stringify((t?.fields ?? []).map((f) => f.key + (f.required ? '*' : ''))));
}
await mongoose.disconnect();
