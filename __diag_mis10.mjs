import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
for (const ref of ['EXP-0001', 'EXP-0003']) {
  const r = await db.collection('records').updateOne(
    { ref, typeKey: 'expense_claims' },
    { $set: { 'data.status': 'Submitted' } },
  );
  console.log(ref, r.modifiedCount === 1 ? '-> Submitted' : 'NOOP');
}
await mongoose.disconnect();
