import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
console.log('db name:', db.databaseName);
const cols = await db.listCollections().toArray();
console.log(cols.map(c => c.name).join(', '));
for (const c of cols) {
  const n = await db.collection(c.name).estimatedDocumentCount();
  if (n > 0) console.log(c.name, n);
}
await mongoose.disconnect();
