import fs from 'node:fs';
for (const line of fs.readFileSync('./.env', 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const mongoose = (await import('mongoose')).default;
const svc = await import('./src/modules/workflow/workflow.service.ts');
await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 20000 });
const items = await svc.queueFor('ceo');
console.log('src queueFor(ceo) count:', items.length);
const by = {};
for (const i of items) by[i.entity] = (by[i.entity]||0)+1;
console.log('by entity:', JSON.stringify(by));
console.log('onboarding items:', items.filter(i => /onboard/i.test(i.entity)).map(i => JSON.stringify({entity:i.entity, entityId:i.entityId, title:i.title, step:i.stepOrder, stepName:i.stepName, chain:i.chain})));
await mongoose.disconnect();
