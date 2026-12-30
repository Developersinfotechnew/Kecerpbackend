import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const pid = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))._id);
const by = { id: '6ad12976398fdb8c3885de1a', email: 'finance@kec.in', name: 'Meera' };
const now = new Date();

async function insert(data) {
  await db.collection('counters').updateOne(
    { _id: 'dci_documents' },
    { $inc: { seq: 1 } },
    { upsert: true, setDefaultsOnInsert: { seq: 0 } },
  );
  const seq = (await db.collection('counters').findOne({ _id: 'dci_documents' })).seq;
  const ref = `DCI-${String(seq).padStart(4, '0')}`;
  await db.collection('records').insertOne({
    typeKey: 'dci_documents', seq, ref, projectId: pid,
    createdBy: by, updatedBy: by,
    isActive: true, deletedAt: null, createdAt: now, updatedAt: now,
    data,
  });
  console.log(ref, data.docNo, '|', data.discipline, '|', data.status);
}

// Status mix so every DCI panel fills: WIP, In client review, Awaiting review,
// Requesting, Issued, Overdue, Approved, IFC, AFC. Oldest open transmittal
// is the 12-14 issued line (longest waiting).
const docs = [
  {
    docNo: '02-B-PFD-1001', title: 'Process flow diagram — 7.2 TPD main line', docType: 'PFD',
    wbs: '02-B-P1.1', discipline: 'Process', rev: 'B', purpose: 'Design issue',
    created: 'A. Rao', formedOn: '2026-10-05', issuedOn: '2026-12-14',
    issuedTo: 'Client · Keshav Ltd', transmittal: 'TR-02B-045',
    dueBack: '2026-12-28', progress: '80', status: 'In client review',
  },
  {
    docNo: '02-B-PID-2104', title: 'P&ID — piping & interconnects', docType: 'P&ID',
    wbs: '02-B-M1.3', discipline: 'Process', rev: 'C', purpose: 'Construction issue',
    formedOn: '2026-11-02', issuedOn: '2026-12-01',
    issuedTo: 'Client · Keshav Ltd', transmittal: 'TR-02B-041',
    dueBack: '2026-12-15', progress: '90', status: 'Issued',
  },
  {
    docNo: '02-B-DWG-3110', title: 'General arrangement — static equipment', docType: 'Dwg',
    wbs: '02-B-M1.2', discipline: 'Mechanical', rev: 'A', purpose: 'Fabrication issue',
    formedOn: '2026-11-10', progress: '50', status: 'WIP',
  },
  {
    docNo: '02-B-ELE-4002', title: 'Power distribution schedule', docType: 'Dwg',
    wbs: '02-B-E1.1', discipline: 'Electrical', rev: 'B', purpose: 'Client review',
    formedOn: '2026-11-18', issuedOn: '2026-11-25',
    issuedTo: 'Client · Keshav Ltd', transmittal: 'TR-02B-038',
    dueBack: '2026-12-09', progress: '70', status: 'Overdue',
  },
  {
    docNo: '02-B-HZP-1501', title: 'HAZOP report — full plant', docType: 'HAZOP',
    wbs: '02-B-P1.5', discipline: 'Process', rev: 'A', purpose: 'Client sanction',
    formedOn: '2026-10-22', progress: '100', status: 'Approved',
  },
  {
    docNo: '02-B-INST-5201', title: 'Instrument index & datasheets', docType: 'PDS',
    wbs: '02-B-I1.2', discipline: 'Instrumentation', rev: 'B', purpose: 'Client review',
    formedOn: '2026-12-01', progress: '30', status: 'Requesting',
  },
  {
    docNo: '02-B-CIV-3005', title: 'Foundation drawings — rotating equipment', docType: 'Dwg',
    wbs: '02-B-C1.4', discipline: 'Civil', rev: 'C', purpose: 'Construction issue',
    formedOn: '2026-11-30', progress: '40', status: 'Awaiting review',
  },
  {
    docNo: '02-B-PFD-1002', title: 'Mass balance — utilities', docType: 'Mass Balance',
    wbs: '02-B-P1.2', discipline: 'Process', rev: 'A', purpose: 'Client review',
    formedOn: '2026-12-05', progress: '10', status: 'WIP',
  },
  {
    docNo: '02-B-ELE-4001', title: 'Cable schedule', docType: 'Dwg',
    wbs: '02-B-E1.2', discipline: 'Electrical', rev: 'B', purpose: 'Client review',
    formedOn: '2026-11-12', progress: '20', status: 'Superseded',
  },
];
for (const d of docs) {
  await insert({
    docNo: d.docNo, title: d.title, docType: d.docType, wbs: d.wbs,
    discipline: d.discipline, rev: d.rev, purpose: d.purpose,
    createdBy: d.created ?? 'Meera', formedOn: d.formedOn,
    issuedOn: d.issuedOn, issuedTo: d.issuedTo, transmittal: d.transmittal,
    dueBack: d.dueBack, progress: d.progress, status: d.status,
  });
}

console.log('dci seed complete');
await mongoose.disconnect();
