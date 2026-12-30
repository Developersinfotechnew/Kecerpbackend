// Read-only: who can actually SEE the 02-B O&M data, and what blocks the rest.
// Mirrors the backend: readScope (projectIds ∪ project_team) + per-register
// view permission. No writes.
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const proj02b = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
const pid02b = String(proj02b._id);

// register key -> required view permission (from the record type's permissionModule).
const REGS = {
  om_shifts: 'omops:view',
  maintenance_schedule: 'cmms:view',
  om_lab_tests: 'quality:view',
  inventory_stock: 'spares:view',
};

// How many om_shifts rows exist per project (the data I seeded).
const shiftCountByProject = new Map();
for (const r of await db.collection('records').find({ typeKey: 'om_shifts', deletedAt: null, projectId: { $ne: null } }).project({ projectId: 1 }).toArray()) {
  shiftCountByProject.set(String(r.projectId), (shiftCountByProject.get(String(r.projectId)) ?? 0) + 1);
}

const teamByUser = new Map();
for (const m of await db.collection('project_team').find({ projectId: pid02b, deletedAt: null }).project({ userId: 1 }).toArray()) {
  teamByUser.set(String(m.userId), true);
}

const users = await db.collection('users').find({ deletedAt: null }).toArray();

console.log('om_shifts rows by project:');
for (const [pid, n] of shiftCountByProject) {
  const p = await db.collection('projects').findOne({ _id: new (await import('mongodb')).ObjectId(pid) }, { projection: { code: 1 } });
  console.log(`  ${p?.code ?? pid}: ${n}`);
}
console.log('');

console.log('User | sees-02-B-in-scope | om-perms | om_shifts-visible');
for (const u of users) {
  const uid = String(u._id);
  const scopeAll = !!u.projectScopeAll;
  const assigned = Array.isArray(u.projectIds) ? u.projectIds.map(String) : [];
  const onTeam = teamByUser.has(uid);
  const scopeHas02b = scopeAll || assigned.includes(pid02b) || onTeam;

  const perms = new Set(Array.isArray(u.permissions) ? u.permissions : []);
  const missing = Object.values(REGS).filter((p) => !perms.has(p));

  // Would the user see the om_shifts rows? Needs scope-has-02-B AND omops:view.
  const canSee = scopeHas02b && perms.has('omops:view');
  const visible = canSee ? shiftCountByProject.get(pid02b) ?? 0 : 0;

  if (!scopeHas02b) continue; // users with no path to 02-B at all
  console.log(
    `${u.email.padEnd(26)} | scope${onTeam ? '(team)' : ''} has02B=${scopeHas02b ? 'Y' : 'N'}  ` +
    `missing=[${missing.join(', ') || 'none'}]  om_shifts=${visible}`,
  );
}

console.log('\nInterpretation:');
console.log('  - A user who is on 02-B but "missing" any om perm -> their records.list() 403s -> dashboard shows empty + Load failed.');
console.log('  - A user who has all om perms + 02-B in scope -> sees the rows above, dashboard populates.');
await client.close();
