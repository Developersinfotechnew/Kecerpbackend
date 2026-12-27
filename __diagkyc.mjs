import mongoose from 'mongoose';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve .env relative to this file, not the shell's cwd.
const here = path.dirname(fileURLToPath(import.meta.url));
const env = fs.readFileSync(path.join(here, '.env'), 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
if (!m) { console.log('no MONGO_URI'); process.exit(1); }

await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

function keyOf(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const rows = {};
for (const key of ['client_onboarding', 'client_org_kyc', 'client_bank_kyc']) {
  rows[key] = await db.collection('records')
    .find({ typeKey: key, deletedAt: null })
    .project({ ref: 1, data: 1 })
    .toArray();
}

for (const key of ['client_onboarding', 'client_org_kyc', 'client_bank_kyc']) {
  console.log('\n=== ' + key + ' (' + rows[key].length + ') ===');
  for (const r of rows[key]) {
    const d = r.data ?? {};
    console.log(
      String(r.ref).padEnd(16),
      '| client=', JSON.stringify(d.clientName ?? ''),
      '| org=', JSON.stringify(d.orgName ?? ''),
      '| storedKey=', JSON.stringify(d.orgNameKey ?? ''),
      '| computedKey=', JSON.stringify(keyOf(d.orgName)),
      '| linkedOnboarding=', JSON.stringify(d.linkedOnboarding ?? ''),
    );
  }
}

// Cross-register link report: which onboarding keys match which org/bank keys.
const onbKeys = new Map();
for (const r of rows.client_onboarding) {
  const d = r.data ?? {};
  onbKeys.set(keyOf(d.orgName), { ref: r.ref, client: d.clientName, org: d.orgName });
}
console.log('\n=== link check: onboarding key -> org/bank match ===');
for (const [k, v] of onbKeys) {
  const orgMatch = rows.client_org_kyc.filter(r => keyOf((r.data ?? {}).orgName) === k || (r.data ?? {}).orgNameKey === k).map(r => r.ref);
  const bankMatch = rows.client_bank_kyc.filter(r => keyOf((r.data ?? {}).orgName) === k || (r.data ?? {}).orgNameKey === k).map(r => r.ref);
  console.log(`${v.ref} client=${v.client} org=${v.org} key=${k} -> org[]=[${orgMatch}] bank[]=[${bankMatch}] ${orgMatch.length && bankMatch.length ? 'OK' : 'MISSING'}`);
}

await mongoose.disconnect();
