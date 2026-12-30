// Read-only: why the "BOQ: PR-0019" picker on /epc/dsr-prs changes nothing.
// Prints the BOQ items for that number, which DSRs they point at, and the
// requirements that carry the number or belong to those DSRs.
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const rec = db.collection('records');

const boq = await rec
  .find({ typeKey: 'boq_register', deletedAt: null, 'data.boqNo': 'PR-0019' })
  .project({ ref: 1, data: 1 })
  .toArray();
console.log('boq_register items with boqNo = PR-0019:', boq.length);
for (const r of boq) {
  const d = r.data ?? {};
  console.log(`  ${r.ref} | dsrRef=${d.dsrRef ?? '(none)'} | ${String(d.description ?? '').slice(0, 50)}`);
}

// Also: which DSRs do the three shown PRs belong to?
const prs = await rec
  .find({ typeKey: 'purchase_requirements', deletedAt: null, ref: { $in: ['PR-0018', 'PR-0019', 'PR-0017'] } })
  .project({ ref: 1, data: 1 })
  .toArray();
console.log('\nthe three PRs on screen:');
for (const r of prs) {
  const d = r.data ?? {};
  console.log(`  ${r.ref} | dsrRef=${d.dsrRef ?? '(none)'} | boqRef=${d.boqRef ?? '(none)'} | graduated=${JSON.stringify(d.graduatedToBoq ?? [])} | ${String(d.item ?? '').slice(0, 30)}`);
}

const dsr = await rec.find({ typeKey: 'dsr_entries', deletedAt: null, ref: 'DSR-0034' }).project({ ref: 1 }).toArray();
console.log('\nDSR-0034 exists:', dsr.length > 0);

console.log('\ndone');
await client.close();
