// One-off data fix: settle indents (equipment reqs) that cleared their BOQ-flow
// chain BEFORE the stage-sync code fix landed. Those rows still read
// 'Mgmt approval' in data.stage although their boq_approval chain is 'approved'.
// Flips them to the terminal 'Approved' word the Equipment Req screen now shows.
//
// Scoped to: typeKey 'purchase_requirements', whose approval_instances row is
// workflowKey 'boq_approval' and status 'approved', and whose stage is still
// 'Mgmt approval'. A standard-ladder PR (purchase_requirement) is untouched.
//
// Reads MONGO_URI from ./backend/.env itself — never inlined.

import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const m = env.match(/^MONGO_URI=(.+)$/m);
if (!m) throw new Error('MONGO_URI not found in backend/.env');
const uri = m[1].trim();

const client = new MongoClient(uri);
await client.connect();
const db = client.db();

try {
  // The settled boq-flow indent chains: their entityId is the PR's ref.
  const settled = await db
    .collection('approval_instances')
    .find({
      entity: 'purchase_requirements',
      workflowKey: 'boq_approval',
      status: 'approved',
      deletedAt: null,
    })
    .project({ entityId: 1 })
    .toArray();
  const refs = [...new Set(settled.map((s) => s.entityId).filter(Boolean))];

  if (refs.length === 0) {
    console.log('No approved boq_approval indent chains found — nothing to settle.');
    process.exit(0);
  }

  const res = await db
    .collection('records')
    .updateMany(
      {
        typeKey: 'purchase_requirements',
        deletedAt: null,
        ref: { $in: refs },
        'data.stage': 'Mgmt approval',
      },
      [{ $set: { 'data.stage': 'Approved' } }],
    );

  console.log(`Approved chains found: ${refs.length} -> [${refs.join(', ')}]`);
  console.log(`Stages flipped to 'Approved': ${res.modifiedCount} (matched ${res.matchedCount})`);
} finally {
  await client.close();
}
