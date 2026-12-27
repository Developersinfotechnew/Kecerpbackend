import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = fs.readFileSync(path.join(here, '.env'), 'utf8');
const uri = /^MONGO_URI=(.+)$/m.exec(env)[1].trim();
await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

console.log('--- clients');
for (const c of await db.collection('clients').find({ deletedAt: null }).project({ code: 1, name: 1, isActive: 1 }).toArray()) {
  console.log(' ', JSON.stringify({ code: c.code, name: c.name, isActive: c.isActive }));
}
console.log('--- client_onboarding rows');
for (const r of await db.collection('records').find({ typeKey: 'client_onboarding', deletedAt: null }).project({ ref: 1, data: 1, createdBy: 1, createdAt: 1, clientId: 1, projectId: 1 }).toArray()) {
  console.log(' ', JSON.stringify({ ref: r.ref, status: r.data?.status, approvalId: r.data?.approvalId, clientName: r.data?.clientName, orgName: r.data?.orgName, createdBy: r.createdBy?.email, clientId: r.clientId }));
}
console.log('--- instances for kyc entities');
for (const i of await db.collection('approval_instances').find({ entity: { $in: ['onboarding', 'client_onboarding', 'client_org_kyc', 'client_bank_kyc'] } }).toArray()) {
  console.log(' ', JSON.stringify({ entity: i.entity, entityId: i.entityId, workflowKey: i.workflowKey, status: i.status, currentStep: i.currentStep, totalSteps: i.totalSteps, amount: i.amount, awaitingUser: i.awaitingUser, requestedByEmail: i.requestedByEmail, actions: (i.actions || []).map((a) => ({ step: a.stepOrder, role: a.role, action: a.action, by: a.actorEmail, remark: a.remark })) }));
}
const wf = await db.collection('workflows').findOne({ key: 'onboarding_approval' });
console.log('--- wf onboarding_approval', JSON.stringify(wf && { isActive: wf.isActive, customized: wf.customized, steps: wf.steps }));
console.log('--- users');
for (const u of await db.collection('users').find({ deletedAt: null }).project({ email: 1, name: 1, roleName: 1 }).toArray()) {
  console.log(' ', u.email, '/', u.roleName, '/', u.name);
}
console.log('--- roles with clientkyc');
for (const r of await db.collection('roles').find({}).project({ name: 1, permissions: 1 }).toArray()) {
  if ((r.permissions || []).some((p) => p.startsWith('clientkyc'))) console.log(' ', r.name, (r.permissions || []).filter((p) => p.startsWith('clientkyc')).join(','));
}
await mongoose.disconnect();
