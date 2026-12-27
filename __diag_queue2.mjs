import fs from 'node:fs';
for (const line of fs.readFileSync('./.env', 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const mongoose = (await import('mongoose')).default;
await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
const wfs = await db.collection('workflows').find({ isActive: true, deletedAt: null }).project({key:1,steps:1}).toArray();
const wfByKey = new Map(wfs.map(w=>[w.key, w.steps]));
const pend = await db.collection('approval_instances').find({ status: 'pending', awaitingUser: null }).limit(1000).toArray();
let totAll = 0, totNoOnb = 0, nNoOnb = 0;
for (const p of pend) {
  totAll += p.amount||0;
  const steps = wfByKey.get(p.workflowKey)||[];
  const st = steps.find(s => s.order === p.currentStep);
  if (p.workflowKey !== 'onboarding_approval') { totNoOnb += p.amount||0; nNoOnb++; }
}
console.log('all pending:', pend.length, 'sum', totAll);
console.log('excluding onboarding:', nNoOnb, 'sum', totNoOnb);
// instance details incl. who started
for (const i of await db.collection('approval_instances').find({ entity: 'client_onboarding' }).toArray()) {
  console.log(JSON.stringify({ entityId: i.entityId, createdAt: i.createdAt, requestedByEmail: i.requestedByEmail, requestedBy: i.requestedBy, status: i.status, currentStep: i.currentStep }));
}
// data.client on client_onboarding rows?
for (const r of await db.collection('records').find({ typeKey: 'client_onboarding', deletedAt: null }).project({ref:1,data:1}).toArray()) {
  const d = r.data||{};
  console.log('ROW', r.ref, 'data.client=', JSON.stringify(d.client), 'clientId=', String(r.clientId), 'title=', d.clientName);
}
await mongoose.disconnect();
