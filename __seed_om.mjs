// Scratch: seed 02-B O&M registers — om_shifts, maintenance_schedule,
// om_lab_tests, + one low spare in inventory_stock — so the O&M dashboard
// vitals, snapshot, production and "Needs attention" panels read live.
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const users = db.collection('users');
const usersDoc = await users.findOne({ email: 'procurement@kec.in' }, { projection: { _id: 1, name: 1, email: 1 } });
const actor = { id: String(usersDoc._id), email: usersDoc.email, name: usersDoc.name ?? 'Procurement' };

const proj02b = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
const pid = new ObjectId(String(proj02b._id));

const nextSeq = async (key, prefix) => {
  await db.collection('counters').updateOne({ _id: key }, { $inc: { seq: 1 } }, { upsert: true });
  const counter = await db.collection('counters').findOne({ _id: key });
  const seq = counter?.value?.seq ?? counter?.seq ?? 1;
  return { seq, ref: `${prefix}-${String(seq).padStart(4, '0')}` };
};

const insert = async (typeKey, prefix, data) => {
  const { seq, ref } = await nextSeq(typeKey, prefix);
  await db.collection('records').insertOne({
    typeKey,
    seq,
    ref,
    projectId: pid,
    clientId: null,
    data,
    createdBy: actor,
    updatedBy: actor,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  console.log('inserted', ref, data.shift ?? data.assetName ?? data.testType ?? data.item ?? '');
};

// Shift log — two rows today (2026-12-30) + two MTD rows on 28–29 Dec.
const shifts = [
  { shift: 'C (00:00–08:00)', date: '2026-12-28', operator: 'R. Patil', feedstockMT: 8.2, digesterTemp: 38.2, digesterPH: 7.4, gasCH4: 61.2, gasH2S: 18, cbgProducedKg: 6850, availability: 94, status: 'Closed', closedBy: 'Shift supervisor' },
  { shift: 'A (08:00–16:00)', date: '2026-12-29', operator: 'S. Kadam', feedstockMT: 8.5, digesterTemp: 38.5, digesterPH: 7.5, gasCH4: 62.5, gasH2S: 15, cbgProducedKg: 7120, availability: 96, status: 'Closed', closedBy: 'Shift supervisor' },
  { shift: 'C (00:00–08:00)', date: '2026-12-30', operator: 'A. Gaikwad', feedstockMT: 8.3, digesterTemp: 38.8, digesterPH: 7.6, gasCH4: 63.1, gasH2S: 12, cbgProducedKg: 7050, availability: 97, status: 'Closed', closedBy: 'Shift supervisor' },
  { shift: 'A (08:00–16:00)', date: '2026-12-30', operator: 'S. Kadam', feedstockMT: 4.1, digesterTemp: 38.6, digesterPH: 7.5, gasCH4: 62.8, gasH2S: 14, cbgProducedKg: 3640, availability: 95, status: 'In progress', abnormalities: 'Blower-2 vibration slightly high; watching.' },
];
for (const s of shifts) await insert('om_shifts', 'SHF', s);

// Maintenance schedule — one overdue PM, one in-progress inspection, one scheduled.
const mnt = [
  { assetName: 'Digester agitator', type: 'Preventive', scheduledDate: '2026-12-10', technician: 'T. Wadhawan', status: 'Overdue', failure: 'Bearing temperature trending high' },
  { assetName: 'Gas treatment blower', type: 'Inspection', scheduledDate: '2026-12-28', technician: 'V. Shinde', status: 'In progress', readingAtJob: 412 },
  { assetName: 'CBG upgrader', type: 'Preventive', scheduledDate: '2027-01-15', technician: 'Unassigned', status: 'Scheduled' },
];
for (const m of mnt) await insert('maintenance_schedule', 'MNT', m);

// Lab tests — five CH₄ gas-quality samples (one out of spec) + two H₂S.
const labs = [
  { testType: 'Gas quality', parameter: 'CH₄', source: 'Upgrader', sampleDate: '2026-12-26', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 58.2, unit: '%', spec: '≥ 60%', result: 'Out of spec', status: 'Reported' },
  { testType: 'Gas quality', parameter: 'CH₄', source: 'Upgrader', sampleDate: '2026-12-27', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 61.4, unit: '%', spec: '≥ 60%', result: 'Within spec', status: 'Reported' },
  { testType: 'Gas quality', parameter: 'CH₄', source: 'Upgrader', sampleDate: '2026-12-28', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 62.2, unit: '%', spec: '≥ 60%', result: 'Within spec', status: 'Reported' },
  { testType: 'Gas quality', parameter: 'CH₄', source: 'Upgrader', sampleDate: '2026-12-29', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 63.5, unit: '%', spec: '≥ 60%', result: 'Within spec', status: 'Reported' },
  { testType: 'Gas quality', parameter: 'CH₄', source: 'CBG tank', sampleDate: '2026-12-30', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 62.0, unit: '%', spec: '≥ 60%', result: 'Within spec', status: 'Reported' },
  { testType: 'Raw biogas', parameter: 'H₂S', source: 'Digester', sampleDate: '2026-12-29', testedBy: 'Lab (on-site)', instrument: 'ORP method', reading: 14, unit: 'ppm', spec: '≤ 20 ppm', result: 'Within spec', status: 'Reported' },
  { testType: 'Raw biogas', parameter: 'H₂S', source: 'Gas treatment', sampleDate: '2026-12-30', testedBy: 'Lab (on-site)', instrument: 'ORP method', reading: 11, unit: 'ppm', spec: '≤ 20 ppm', result: 'Within spec', status: 'Reported' },
];
for (const l of labs) await insert('om_lab_tests', 'LAB', l);

// One low spare so the spares alert fires: on-hand 2 vs min 4.
await insert('inventory_stock', 'ST', {
  item: 'Digester agitator bearing set (spare)',
  unit: 'Set',
  received: 4,
  issued: 2,
  returned: 0,
  minStock: 4,
  asOf: '2026-12-30',
  status: 'Low stock',
  remark: 'Two spares issued to the overdue agitator PM.',
});

console.log('done');
await client.close();
