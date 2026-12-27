import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
for (const r of await db.collection('records').find({ typeKey: 'client_onboarding', deletedAt: null }).toArray()) {
  console.log('REC', r.ref, JSON.stringify({ approvalId: r.data?.approvalId, status: r.data?.status, typeKey: r.typeKey, createdBy: r.createdBy?.email, updatedAt: r.updatedAt, createdAt: r.createdAt }));
}
for (const i of await db.collection('approval_instances').find({ workflowKey: 'onboarding_approval' }).toArray()) {
  console.log('INST', JSON.stringify({ _id: String(i._id), entity: i.entity, entityId: i.entityId, workflowKey: i.workflowKey, status: i.status, currentStep: i.currentStep, totalSteps: i.totalSteps, amount: i.amount, requestedByEmail: i.requestedByEmail, createdAt: i.createdAt, updatedAt: i.updatedAt, actions: (i.actions||[]).map(a=>({step:a.stepOrder, role:a.role, action:a.action, by:a.actorEmail, at:a.at, remark:a.remark})) }));
}
// any records of typeKey 'onboarding'?
console.log('typeKeys like onboard:', await db.collection('records').distinct('typeKey', { typeKey: /onboard/i }));
console.log('record_types like onboard:', (await db.collection('record_types').find({ key: /onboard/i }).project({key:1,label:1,titleField:1,singularLabel:1}).toArray()).map(t=>JSON.stringify(t)).join('\n'));
const rt = await db.collection('record_types').findOne({ key: 'client_onboarding' }, { projection: { fields: 1, titleField: 1, label: 1 } });
console.log('client_onboarding fields:', rt.fields.map(f=>f.key).join(', '));
console.log('titleField:', rt.titleField, 'label:', rt.label);
await mongoose.disconnect();
