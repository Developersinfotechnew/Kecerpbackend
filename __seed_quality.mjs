import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const pid = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))._id);
const by = { id: '6ad12975398fdb8c3885de17', email: 'site@kec.in', name: 'Site engineer' };
const now = new Date();

async function insert(typeKey, refPrefix, data) {
  await db.collection('counters').updateOne(
    { _id: typeKey }, { $inc: { seq: 1 } }, { upsert: true, setDefaultsOnInsert: { seq: 0 } },
  );
  const seq = (await db.collection('counters').findOne({ _id: typeKey })).seq;
  const ref = `${refPrefix}-${String(seq).padStart(4, '0')}`;
  await db.collection('records').insertOne({
    typeKey, seq, ref, projectId: pid,
    createdBy: by, updatedBy: by,
    isActive: true, deletedAt: null, createdAt: now, updatedAt: now, data,
  });
  console.log(ref, '|', data.activity ?? data.itemDescription ?? data.headline ?? data.system, '|', data.status ?? data.result);
  return ref;
}

// NCRs first: one Overdue (open past due), one In progress, one Closed.
// The inspection refs below point at the real NCR refs, captured here.
const ncrRefs = [];
const ncrs = [
  { headline: 'Weld W-140 lack of fusion', type: 'NCR', sourceRef: 'QIC-2026-121', location: 'Piping rack P-3', raisedOn: '2026-12-21', cause: 'Insufficient preheat on 12 mm plate', correction: 'Weld reworked and NDT re-done', correctiveAction: 'Preheat procedure updated for thick plate', preventiveAction: 'Welder re-qualification on 12 mm', owner: 'QA/QC · Ramesh', dueDate: '2026-12-10', status: 'Overdue' },
  { headline: 'Instrument loop out of range', type: 'NCR', sourceRef: 'QIC-2026-129', location: 'E&I panel E-2', raisedOn: '2026-12-29', cause: 'Transmitter zero drift', correction: 'Transmitter re-zeroed', owner: 'I&C · Prakash', dueDate: '2027-01-06', status: 'In progress' },
  { headline: 'Rebar cover shortfall on F-12', type: 'CAR', sourceRef: 'QIC-2026-124', location: 'Foundation F-12', raisedOn: '2026-11-16', cause: 'Spacer bars missing on one face', correction: 'Cover restored, re-inspected', correctiveAction: 'Inspection checklist now lists spacer count', owner: 'Civil · Devraj', dueDate: '2026-11-30', closedDate: '2026-12-02', status: 'Closed' },
];
for (const n of ncrs) ncrRefs.push(await insert('ncr_register', 'NCR', n));

// ITP plans: hold + witness + review points across two activities.
const itps = [
  { activity: '02-B · Piping spool fabrication', discipline: 'Piping', inspectionPoint: 'Weld visual inspection', pointType: 'Hold point', acceptanceCriterion: '100% visual, no lack of fusion', plannedDate: '2026-12-20', actualDate: '2026-12-22', inspector: 'QA/QC · Ramesh', result: 'Passed', status: 'Passed' },
  { activity: '02-B · Piping spool fabrication', discipline: 'Piping', inspectionPoint: 'RT of critical welds', pointType: 'Witness point', acceptanceCriterion: 'ASME B31.3 acceptance', plannedDate: '2026-12-28', inspector: 'QA/QC · Ramesh', result: 'Not started', status: 'Open' },
  { activity: '02-B · Foundation concrete pour', discipline: 'Civil', inspectionPoint: 'Rebar cage acceptance', pointType: 'Hold point', acceptanceCriterion: 'Cover & spacing per 02-B-DWG-3005', plannedDate: '2026-11-15', actualDate: '2026-11-15', inspector: 'QA/QC · Ramesh', result: 'Passed with defer', status: 'Deferred' },
  { activity: '02-B · Electrical cabling', discipline: 'Electrical', inspectionPoint: 'Cable termination review', pointType: 'Review', acceptanceCriterion: 'Torque & dressing per schedule', plannedDate: '2027-01-10', inspector: 'QA/QC · Ramesh', result: 'Not started', status: 'Open' },
];
for (const i of itps) await insert('itp_plans', 'ITP', i);

// Inspections: 6. Two failed/NCR-raised pointing at the NCR refs captured
// above, two passed-closed, two in progress.
const inspections = [
  { inspectionNo: 'QIC-2026-118', itemDescription: 'Spool weld W-112 visual', discipline: 'Piping', inspectionDate: '2026-12-18', inspector: 'Ramesh', result: 'Accepted', ncrRaised: false, status: 'Closed' },
  { inspectionNo: 'QIC-2026-121', itemDescription: 'Spool weld W-140 visual', discipline: 'Piping', inspectionDate: '2026-12-21', inspector: 'Ramesh', result: 'Rework required', ncrRaised: true, ncrRef: ncrRefs[0], status: 'Failed' },
  { inspectionNo: 'QIC-2026-124', itemDescription: 'Foundation rebar cover check', discipline: 'Civil', inspectionDate: '2026-11-15', inspector: 'S. Kulkarni', result: 'Accepted with observations', status: 'Passed' },
  { inspectionNo: 'QIC-2026-126', itemDescription: 'Electrical panel incoming test', discipline: 'Electrical', inspectionDate: '2026-12-26', inspector: 'Ramesh', result: 'Accepted', status: 'Passed' },
  { inspectionNo: 'QIC-2026-128', itemDescription: 'Hydraulic oil sample check', discipline: 'Mechanical', inspectionDate: '2026-12-28', inspector: 'S. Kulkarni', result: 'Accepted', ncrRaised: false, status: 'In progress' },
  { inspectionNo: 'QIC-2026-129', itemDescription: 'Instrument loop check', discipline: 'I&C', inspectionDate: '2026-12-29', inspector: 'Ramesh', result: 'Rejected', ncrRaised: true, ncrRef: ncrRefs[1], status: 'Failed' },
];
for (const i of inspections) await insert('qaqc_inspections', 'QIC', i);

// Commissioning tests: one pre-comm passed, one in progress, one defer.
const tests = [
  { system: '02-B · Utility gas system', testType: 'Hydro test', reference: '02-B-PID-2104', plannedDate: '2026-12-15', actualDate: '2026-12-16', responsible: 'Comm. · Devraj', result: 'Passed', defects: 0, status: 'Passed' },
  { system: '02-B · Rotating equipment', testType: 'SAT', reference: '02-B-INST-5201', plannedDate: '2027-01-20', responsible: 'Comm. · Devraj', result: 'Not started', defects: 0, status: 'In progress' },
  { system: '02-B · Instrument loop check', testType: 'Loop check', plannedDate: '2027-01-12', responsible: 'I&C · Prakash', result: 'Passed with defer', defects: 1, status: 'Deferred' },
];
for (const t of tests) await insert('commissioning_tests', 'CMT', t);

console.log('quality seed complete');
await mongoose.disconnect();
