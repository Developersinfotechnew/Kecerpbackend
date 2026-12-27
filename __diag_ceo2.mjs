import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
console.log('MONGO host:', /@([^/]+)\//.exec(m[1])?.[1] ?? m[1].slice(0,0) ? '(hidden)' : '');
const ceo = await db.collection('users').findOne({ email: 'ceo@kec.in' });
console.log('ceo user:', JSON.stringify({ email: ceo.email, roleName: ceo.roleName, roleId: ceo.roleId, isActive: ceo.isActive, deletedAt: ceo.deletedAt, approvalStatus: ceo.approvalStatus, services: ceo.services, hasWfView: (ceo.permissions||[]).includes('workflow:view'), hasWfApprove: (ceo.permissions||[]).includes('workflow:approve') }));
const role = await db.collection('roles').findOne({ _id: ceo.roleId });
console.log('ceo role doc:', JSON.stringify({ name: role?.name, hasWfView: role?.permissions?.includes('workflow:view'), hasWfApprove: role?.permissions?.includes('workflow:approve'), n: role?.permissions?.length }));
// What does queueFor('ceo') return? Simulate counts by workflowKey
const pending = await db.collection('approval_instances').find({ status:'pending', awaitingUser:null, workflowKey: { $in: (await db.collection('workflows').find({isActive:true,deletedAt:null}).project({key:1}).toArray()).map(w=>w.key) } }).limit(1000).toArray();
console.log('pending instances (cap 1000):', pending.length);
const by = {}; for (const p of pending) by[p.workflowKey]=(by[p.workflowKey]||0)+1;
console.log('by workflowKey:', JSON.stringify(by));
// active workflows that the ceo role might have gate
const wf = await db.collection('workflows').findOne({ key: 'onboarding_approval' });
console.log('onboarding_approval steps:', JSON.stringify(wf.steps.map(s=>({order:s.order, role:s.role, name:s.name}))));
// roles list names
const roles = await db.collection('roles').find({}).project({name:1}).toArray();
console.log('roles:', roles.map(r=>r.name).join(', '));
await mongoose.disconnect();
