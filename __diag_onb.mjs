import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = fs.readFileSync(path.join(here, '.env'), 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
if (!m) { console.log('no MONGO_URI'); process.exit(1); }

await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

for (const key of ['onboarding', 'client_onboarding']) {
  const rows = await db.collection('records')
    .find({ typeKey: key, deletedAt: null })
    .project({ ref: 1, data: 1, createdBy: 1, createdAt: 1 })
    .toArray();
  console.log('\n=== ' + key + ' (' + rows.length + ') ===');
  for (const r of rows) {
    const d = r.data ?? {};
    console.log(String(r.ref).padEnd(14),
      '| status=', JSON.stringify(d.status ?? ''),
      '| approvalId=', JSON.stringify(d.approvalId ?? ''),
      '| clientName=', JSON.stringify(d.clientName ?? d.projectName ?? ''),
      '| createdBy=', JSON.stringify(r.createdBy?.email ?? ''),
      '| at=', r.createdAt?.toISOString?.() ?? '');
  }
}

const inst = await db.collection('approval_instances')
  .find({ $or: [{ entity: 'onboarding' }, { workflowKey: 'onboarding_approval' }] })
  .project({ workflowKey: 1, entity: 1, entityId: 1, status: 1, currentStep: 1, totalSteps: 1, requestedByEmail: 1, awaitingUser: 1, createdAt: 1 })
  .sort({ createdAt: -1 }).limit(20)
  .toArray();
console.log('\n=== approval instances (onboarding) (' + inst.length + ') ===');
for (const i of inst) {
  console.log(i.entityId, '|', i.workflowKey, '|', i.status, '| step', i.currentStep + '/' + i.totalSteps,
    '| by', i.requestedByEmail, '| awaiting', String(i.awaitingUser ?? ''), '| at', i.createdAt?.toISOString?.() ?? '');
}

const wf = await db.collection('workflows').find({ key: 'onboarding_approval' }).project({ key: 1, isActive: 1, deletedAt: 1, steps: 1, customized: 1 }).toArray();
console.log('\n=== workflow onboarding_approval ===');
console.log(JSON.stringify(wf, null, 2));

const roles = await db.collection('users').find({ roleName: { $in: ['ceo', 'commercialfinance', 'compliance'] }, deletedAt: null })
  .project({ email: 1, roleName: 1, name: 1 }).toArray();
console.log('\n=== users ceo/commercial/compliance ===');
for (const u of roles) console.log(u.email, '|', u.roleName, '|', u.name);

await mongoose.disconnect();
