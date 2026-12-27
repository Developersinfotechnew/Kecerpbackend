import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
// the compliance user who created the rows
const comp = await db.collection('users').findOne({ email: 'compliance@kec.in' });
console.log('compliance user:', JSON.stringify({ roleName: comp.roleName, hasWfCreate: (comp.permissions||[]).includes('workflow:create'), hasWfView: (comp.permissions||[]).includes('workflow:view') }));
// Did the compliance user create any *other* records? What entity did the instances get?
const inst = await db.collection('approval_instances').find({ requestedByEmail: 'compliance@kec.in' }).project({entity:1,entityId:1,workflowKey:1,status:1,currentStep:1,totalSteps:1,createdAt:1}).sort({createdAt:-1}).limit(20).toArray();
console.log('instances raised by compliance:', inst.length); for (const i of inst) console.log(' ', i.entity, i.entityId, i.workflowKey, i.status, i.currentStep+'/'+i.totalSteps);
// For the milestone_release pending items: are they all owned by ceo-visible? check steps
const wf = await db.collection('workflows').find({ isActive: true, deletedAt: null }).project({key:1,steps:1}).toArray();
const byRole = {};
for (const w of wf) for (const s of w.steps||[]) byRole[s.role] = (byRole[s.role]||0)+1;
console.log('roles used by active workflows:', JSON.stringify(byRole));
// What does the /api/workflow/queue endpoint return for a ceo token? Not easily; instead check user token freshness fields.
console.log('compliance tokenVersion?', comp.tokenVersion, 'ceo tokenVersion?', (await db.collection('users').findOne({email:'ceo@kec.in'})).tokenVersion);
await mongoose.disconnect();
