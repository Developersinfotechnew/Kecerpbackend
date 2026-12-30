import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const counts = {};
for (const c of await (await db.listCollections().toArray()).map((x) => x.name)) {
  counts[c] = await db.collection(c).countDocuments();
}
console.log(JSON.stringify(counts, null, 0));

const s = await db.collection('records').findOne();
console.log('sample record:', s ? JSON.stringify({ keys: Object.keys(s), typeKey: s.typeKey, type: s.type, recordTypeKey: s.recordTypeKey, projectId: s.projectId, status: s.status }) : '(empty collection)');
await mongoose.disconnect();
