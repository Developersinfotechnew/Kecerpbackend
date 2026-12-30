// Scratch: who can read 02-B records (assigned scope + team memberships),
// and do they carry the om suite permissions the O&M dashboard registers need.
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const proj02b = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
const pid = String(proj02b._id);

const team = await db.collection('project_team')
  .find({ projectId: pid, deletedAt: null })
  .project({ userId: 1, role: 1 })
  .toArray();

const users = await db
  .collection('users')
  .find({ deletedAt: null })
  .project({ email: 1, name: 1, projectIds: 1, projectScopeAll: 1, role: 1, permissions: 1 })
  .toArray();

console.log('project_team on 02-B:', team.map((t) => `userId=${String(t.userId)} role=${t.role ?? '?'}`).join('; '));
console.log('');

for (const u of users) {
  const assigned = Array.isArray(u.projectIds) ? u.projectIds.map(String).includes(pid) : false;
  const teamMember = team.some((t) => String(t.userId) === String(u._id));
  if (!assigned && !teamMember && !u.projectScopeAll) continue;
  const perms = Array.isArray(u.permissions) ? u.permissions : [];
  const needs = ['omops:view', 'cmms:view', 'quality:view', 'spares:view'];
  const missing = needs.filter((p) => !perms.includes(p));
  console.log(
    `${u.email} | scopeAll=${u.projectScopeAll ? 'yes' : 'no'} assigned02B=${assigned} team=${teamMember} | missing: ${missing.join(', ') || 'none'}`,
  );
}

console.log('\ndone');
await client.close();
