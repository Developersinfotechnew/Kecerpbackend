import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

console.log('== projects ==');
const projects = await db.collection('projects').find({}).project({ code: 1, name: 1, kind: 1, deletedAt: 1, _id: 1 }).toArray();
for (const p of projects) console.log(p._id, '|', p.code, '|', p.name, '| kind=', p.kind ?? '(none)', '| deletedAt=', p.deletedAt);

console.log('== users ==');
const users = await db.collection('users').find({}).project({ email: 1, roleName: 1, projectScopeAll: 1, projectIds: 1, isActive: 1, approvalStatus: 1 }).toArray();
for (const u of users) console.log(u.email, '|', u.roleName, '| scopeAll=', u.projectScopeAll, '| projectIds=', (u.projectIds || []).join(',') || '(empty)', '| active=', u.isActive, '| approved=', u.approvalStatus);

console.log('== live-record project refs ==');
for (const col of ['cost_budgets', 'cost_bookings', 'claims_register', 'ncr_register']) {
  const rows = await db.collection('records').find({ recordTypeKey: col, deletedAt: null }).project({ projectId: 1 }).toArray();
  const by = {};
  for (const r of rows) by[String(r.projectId)] = (by[String(r.projectId)] || 0) + 1;
  console.log(col, JSON.stringify(by));
}

await mongoose.disconnect();
