// Scratch: upsert the technology_transfer record type + seed 02-B rows
// for technology_transfer and engineering_deliverables (MDR).
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const recordTypes = db.collection('recordtypes');
const records = db.collection('records');
const users = db.collection('users');

const user = await users.findOne({ email: 'procurement@kec.in' }, { projection: { _id: 1, name: 1, email: 1 } });
const actor = { id: String(user._id), email: user.email, name: user.name ?? 'Procurement' };

const proj02b = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
const pid = String(proj02b._id);

// 1. Upsert the technology_transfer type (mirrors seed-sync's upsert shape).
const tt = await recordTypes.findOneAndUpdate(
  { key: 'technology_transfer' },
  {
    $set: {
      label: 'Technology transfer register',
      description: 'Technology transfer package: each item of the know-how and design basis, its owner, evidence and approval status.',
      permissionModule: 'engineering',
      suite: 'eptp',
      icon: 'flask',
      refPrefix: 'TTI',
      titleField: 'item',
      fields: [
        { key: 'item', label: 'Item', type: 'text', required: true, listColumn: true, sortOrder: 10 },
        { key: 'owner', label: 'Owner', type: 'text', required: true, listColumn: true, sortOrder: 20 },
        { key: 'status', label: 'Status', type: 'status', options: ['In progress', 'Under review', 'Approved', 'Rejected'], required: true, defaultValue: 'In progress', align: 'right', listColumn: true, sortOrder: 30 },
        { key: 'evidence', label: 'Evidence', type: 'text', listColumn: true, sortOrder: 40 },
        { key: 'notes', label: 'Notes', type: 'text', listColumn: false, sortOrder: 50 },
      ],
      isSystem: true,
      isActive: true,
      deletedAt: null,
    },
    $setOnInsert: { key: 'technology_transfer' },
  },
  { upsert: true },
);
console.log('technology_transfer type upserted:', tt === null ? 'inserted (pre-image null)' : 'updated');

// 2. Seed technology_transfer rows.
const nextSeq = async (key, prefix) => {
  await db.collection('counters').updateOne(
    { _id: key },
    { $inc: { seq: 1 } },
    { upsert: true },
  );
  const counter = await db.collection('counters').findOne({ _id: key });
  const seq = counter?.value?.seq ?? counter?.seq ?? 1;
  return { seq, ref: `${prefix}-${String(seq).padStart(4, '0')}` };
};

const ttItems = [
  { item: 'Process know-how & design basis', status: 'Approved', evidence: 'Design basis Rev-B' },
  { item: 'Mass & energy balance', status: 'Approved', evidence: 'Balance sheet Rev-A' },
  { item: 'CSTR configuration', status: 'Approved', evidence: 'Process philosophy note' },
  { item: 'Upgradation & gas-handling philosophy', status: 'Under review', evidence: 'Draft circulated' },
];

for (const it of ttItems) {
  const existing = await records.findOne({ typeKey: 'technology_transfer', projectId: pid, 'data.item': it.item, deletedAt: null });
  if (existing) {
    console.log('skip existing:', existing.ref, it.item);
    continue;
  }
  const { seq, ref } = await nextSeq('technology_transfer', 'TTI');
  await records.insertOne({
    typeKey: 'technology_transfer',
    seq,
    ref,
    projectId: new ObjectId(pid),
    clientId: null,
    data: { ...it, owner: 'Technology Lead' },
    createdBy: actor,
    updatedBy: actor,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  console.log('inserted', ref, it.item);
}

// 3. Seed engineering_deliverables (MDR) rows — the page's second table.
const edlItems = [
  { documentNo: 'EPTP-PRO-PFD-001', documentTitle: 'Process flow diagram', discipline: 'Process', status: 'Approved', rev0Date: '2026-09-10', revADate: '2026-10-05' },
  { documentNo: 'EPTP-MEC-DTS-014', documentTitle: 'Digester agitator datasheet', discipline: 'Mechanical', status: 'Under review', rev0Date: '2026-10-01' },
  { documentNo: 'EPTP-CIV-GA-002', documentTitle: 'Digester foundation GA', discipline: 'Civil', status: 'Issued', rev0Date: '2026-08-15', revADate: '2026-09-30', revPDate: '2026-11-01' },
  { documentNo: 'EPTP-ELE-SLD-005', documentTitle: 'LT single line diagram', discipline: 'Electrical', status: 'Not started', rev0Date: '2026-12-01' },
  { documentNo: 'EPTP-INS-IDX-003', documentTitle: 'Instrument index', discipline: ' Instrumentation', status: 'Not started' },
];

for (const d of edlItems) {
  const existing = await records.findOne({ typeKey: 'engineering_deliverables', projectId: pid, 'data.documentNo': d.documentNo, deletedAt: null });
  if (existing) {
    console.log('skip existing EDL:', existing.ref, d.documentNo);
    continue;
  }
  const { seq, ref } = await nextSeq('engineering_deliverables', 'EDL');
  await records.insertOne({
    typeKey: 'engineering_deliverables',
    seq,
    ref,
    projectId: new ObjectId(pid),
    clientId: null,
    data: { ...d, owner: d.documentNo.startsWith('EPTP-MEC') ? 'Mech. Engineer' : 'Engineering Lead' },
    createdBy: actor,
    updatedBy: actor,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  console.log('inserted', ref, d.documentNo);
}

console.log('done');
await client.close();
