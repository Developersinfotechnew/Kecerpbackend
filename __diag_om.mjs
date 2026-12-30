// Scratch: where did the O&M seeds land vs what the dashboard's project picker shows.
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const projects = await db.collection('projects').find({ deletedAt: null }).toArray();
const byId = new Map(projects.map((p) => [String(p._id), p]));
console.log('projects:');
for (const p of projects) {
  console.log(`  ${p.code} | ${p.name} | kind=${p.kind} | stages=${(p.enabledStages ?? []).join(',')} | ${String(p._id)}`);
}

const named = projects.find((p) => /CBG Park/i.test(String(p.name ?? '')));
console.log('\n"CBG Park" project:', named ? `${named.code} (${named.name})` : 'NOT FOUND');

for (const key of ['om_shifts', 'maintenance_schedule', 'om_lab_tests', 'inventory_stock']) {
  const rows = await db.collection('records')
    .find({ typeKey: key, deletedAt: null, projectId: { $ne: null } })
    .project({ projectId: 1, ref: 1 })
    .toArray();
  const counts = new Map();
  for (const r of rows) counts.set(String(r.projectId), (counts.get(String(r.projectId)) ?? 0) + 1);
  const pretty = [...counts.entries()]
    .map(([id, n]) => `${byId.get(id)?.code ?? '?'}:${n}`)
    .join(' ');
  console.log(`${key}: ${rows.length} rows → ${pretty || 'none'}`);
}

// Which user is most recently logged in, and does their scope cover the seeds?
const users = await db.collection('users').find({ deletedAt: null }).project({ email: 1, name: 1 }).toArray();
console.log('\nusers:', users.map((u) => u.email).join(', '));

console.log('\ndone');
await client.close();
