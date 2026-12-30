import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const byKey = {};
const cur = db.collection('records').find({ deletedAt: null }).project({ typeKey: 1, projectId: 1 }).batchSize(500);
const docs = await cur.toArray();
for (const d of docs) {
  byKey[d.typeKey] = byKey[d.typeKey] || {};
  byKey[d.typeKey][String(d.projectId)] = (byKey[d.typeKey][String(d.projectId)] || 0) + 1;
}
for (const [k, pids] of Object.entries(byKey).sort((a, b) =>
  Object.values(b[1]).reduce((s, n) => s + n, 0) - Object.values(a[1]).reduce((s, n) => s + n, 0))) {
  if (Object.values(pids).reduce((s, n) => s + n, 0) > 0) console.log(k, JSON.stringify(pids));
}
await mongoose.disconnect();
