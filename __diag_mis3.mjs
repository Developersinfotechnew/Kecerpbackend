import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const colls = await db.listCollections().toArray();
console.log('collections:', colls.map((c) => c.name).join(', '));

// distinct recordTypeKey-ish fields and live counts
const keys = await db.collection('records').distinct('recordTypeKey');
console.log('recordTypeKeys:', JSON.stringify(keys));
for (const k of keys) {
  const n = await db.collection('records').countDocuments({ recordTypeKey: k, deletedAt: null });
  if (n > 0) console.log('live', k, n);
}
await mongoose.disconnect();
