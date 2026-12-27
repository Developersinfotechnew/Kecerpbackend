import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
const r = await db.collection('roles').findOne({ name: 'compliance' });
console.log('compliance:', JSON.stringify(r.permissions));
const c = await db.collection('roles').findOne({ name: 'ceo' });
console.log('ceo has project:create?', c.permissions.includes('project:create'), 'clientkyc:create?', c.permissions.includes('clientkyc:create'));
const all = await db.collection('roles').find({}).project({ name: 1, permissions: 1 }).toArray();
for (const x of all) {
  const p = x.permissions || [];
  if (p.includes('clientkyc:create') || p.includes('clientkyc:view')) console.log('clientkyc holder:', x.name, 'view', p.includes('clientkyc:view'), 'create', p.includes('clientkyc:create'));
}
await mongoose.disconnect();
