// Scratch: seed 02-B O&M quality & SHE registers — CBG lab tests, HSE
// permits/observations, safety checks, one incident — so the Quality & SHE
// screen's spec table, CAPA panel and SHE register read live.
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';

const env = readFileSync(new URL('./.env', import.meta.url), 'utf8');
const uri = env.match(/^MONGO_URI=(.+)$/m)[1];
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const usersDoc = await db.collection('users').findOne({ email: 'procurement@kec.in' }, { projection: { _id: 1, name: 1, email: 1 } });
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
    typeKey, seq, ref, projectId: pid, clientId: null,
    data, createdBy: actor, updatedBy: actor, deletedAt: null,
    createdAt: new Date(), updatedAt: new Date(),
  });
  console.log('inserted', ref, data.headline ?? data.type ?? data.item ?? '');
};

// CBG gas tests against the four spec lines — moisture out of spec.
const cbgTests = [
  { testType: 'CBG', parameter: 'CH₄', source: 'CBG tank', sampleDate: '2026-12-27', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 95.2, unit: '%', spec: '≥ 95%', result: 'Within spec', status: 'Reported' },
  { testType: 'CBG', parameter: 'CH₄', source: 'CBG tank', sampleDate: '2026-12-29', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 95.8, unit: '%', spec: '≥ 95%', result: 'Within spec', status: 'Reported' },
  { testType: 'CBG', parameter: 'CO₂', source: 'CBG tank', sampleDate: '2026-12-29', testedBy: 'Lab (on-site)', instrument: 'Gas analyser GQA-1', reading: 3.6, unit: '%', spec: '≤ 4%', result: 'Within spec', status: 'Reported' },
  { testType: 'CBG', parameter: 'H₂S', source: 'CBG tank', sampleDate: '2026-12-29', testedBy: 'Lab (on-site)', instrument: 'ORP method', reading: 4.2, unit: 'ppm', spec: '≤ 5 ppm', result: 'Within spec', status: 'Reported' },
  { testType: 'CBG', parameter: 'Moisture', source: 'CBG tank', sampleDate: '2026-12-29', testedBy: 'Lab (on-site)', instrument: 'Gravimetric', reading: 14, unit: 'ppm', spec: '≤ 10 ppm', result: 'Out of spec', status: 'Reported', remarks: 'Moisture removal unit media suspected saturation.' },
];
for (const t of cbgTests) await insert('om_lab_tests', 'LAB', t);

// HSE permits — one active hot-work, one closed confined space.
const permits = [
  { type: 'Hot work', activity: 'Compressor skid repair', issuer: 'SHE Officer', receiver: 'Mech. Supervisor', validFrom: '2026-12-28', validTo: '2026-12-30', status: 'Active' },
  { type: 'Confined space', activity: 'Digester manhole entry', issuer: 'SHE Officer', receiver: 'Process Engineer', validFrom: '2026-12-13', validTo: '2026-12-13', status: 'Closed' },
];
for (const pw of permits) await insert('hse_permits', 'PTW', pw);

// HSE observations — one open (drives the CAPA panel), one closed near miss.
const obs = [
  { headline: 'Moisture out of spec on CBG draw — deviation', category: 'Unsafe condition', location: 'CBG upgrader area', owner: 'Process shift engineer', dueDate: '2027-01-15', correctiveAction: 'Replace moisture removal unit media; re-test within 48 h of replacement', status: 'In progress' },
  { headline: 'LPG cylinder trolley tipped, no injury', category: 'Near miss', location: 'Canteen bay', owner: 'Housekeeping lead', dueDate: '2026-12-20', correctiveAction: 'Trolley chock fitted, bay marked', closedDate: '2026-12-20', status: 'Closed' },
];
for (const o of obs) await insert('hse_observations', 'HOB', o);

// Safety checks — monthly fire inspection with open findings.
await insert('safety_checks', 'SCK', {
  type: 'Monthly fire safety inspection',
  area: 'Whole plant',
  inspector: 'SHE Officer',
  scheduledDate: '2026-12-10',
  completedDate: '2026-12-10',
  nonConformances: 2,
  finding: 'Two ABC extinguishers past annual service; hydrant panel gauge unresponsive.',
  status: 'Completed',
});

// One incident so Report incident has history.
await insert('ehs_incidents', 'INC', {
  headline: 'Minor scald — condenser drain handle',
  severity: 'Minor',
  occurredAt: '2026-12-22',
  location: 'Heat recovery unit',
  reportedBy: 'Shift supervisor',
  rootCause: 'Insulation guard missing on drain handle',
  regulatory: false,
  status: 'Corrective action',
});

console.log('done');
await client.close();
