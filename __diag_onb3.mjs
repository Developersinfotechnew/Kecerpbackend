import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

console.log('--- clients ---');
const clients = await db.collection('clients').find({ deletedAt: null }).project({ code: 1, name: 1, plant: 1, services: 1, isActive: 1, createdAt: 1 }).toArray();
for (const c of clients) console.log(c.code, '|', c.name, '|', c.plant, '|', JSON.stringify(c.services), '| active', c.isActive, '|', c.createdAt?.toISOString?.());

console.log('--- client_onboarding rows ---');
const rows = await db.collection('records').find({ typeKey: 'client_onboarding', deletedAt: null }).toArray();
for (const r of rows) { const d = r.data; console.log(r.ref, '|', JSON.stringify({ fileCode: d.fileCode, year: d.year, clientName: d.clientName, orgName: d.orgName, entityCategory: d.entityCategory, orgMobile: d.orgMobile, orgEmail: d.orgEmail, status: d.status, approvalId: d.approvalId, createdProjectId: d.createdProjectId, persons: Array.isArray(d.persons) ? d.persons.length : 0, keys: Object.keys(d) })); }

console.log('--- workflows (all onboarding) ---');
const wfs = await db.collection('workflows').find({ key: 'onboarding_approval' }).toArray();
for (const w of wfs) console.log(JSON.stringify({ _id: w._id, key: w.key, isActive: w.isActive, customized: w.customized, deletedAt: w.deletedAt, steps: w.steps }));

console.log('--- approval instances for onboarding entities ---');
const inst = await db.collection('approval_instances').find({ entity: { $in: ['onboarding', 'client_onboarding'] } }).toArray();
console.log('count', inst.length);

console.log('--- compliance role perms ---');
const role = await db.collection('roles').findOne({ name: 'compliance' });
console.log('compliance:', JSON.stringify(role?.permissions));
const ceo = await db.collection('roles').findOne({ name: 'ceo' });
console.log('ceo has workflow:view', ceo?.permissions?.includes('workflow:view'), 'workflow:approve', ceo?.permissions?.includes('workflow:approve'));
const cf = await db.collection('roles').findOne({ name: 'commercialfinance' });
console.log('commercialfinance: workflow:view', cf?.permissions?.includes('workflow:view'), 'workflow:approve', cf?.permissions?.includes('workflow:approve'), 'clientkyc:view', cf?.permissions?.includes('clientkyc:view'));

console.log('--- approval instances count pending ---');
console.log('pending total', await db.collection('approval_instances').countDocuments({ status: 'pending', awaitingUser: null }));
await mongoose.disconnect();
