/**
 * Import WBS register rows for a project from L2 Excel schedule data.
 *
 * Reads wbs-l2-data.json (sibling file), builds parentCode hierarchy from
 * decimal task numbers, bulk-creates WBS rows for the given project.
 *
 * Usage:
 *   cd kec-erp/backend
 *   npx tsx src/scripts/import-wbs.ts <projectId>
 *
 * The projectId must exist in the DB. The WBS register type must be seeded.
 */

import { DataRecord, Counter } from '../modules/records/record.model.js';
import { RecordType } from '../modules/records/record-type.model.js';
import { Types } from 'mongoose';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const PROJECT_ID = process.argv[2];

if (!PROJECT_ID) {
  console.error('Usage: npx tsx src/scripts/import-wbs.ts <projectId>');
  process.exit(1);
}

if (!Types.ObjectId.isValid(PROJECT_ID)) {
  console.error('Invalid projectId:', PROJECT_ID);
  process.exit(1);
}

const projectIdObj = new Types.ObjectId(PROJECT_ID);

// Load WBS type
const wbsType = await RecordType.findOne({ key: 'wbs_register', deletedAt: null }).exec();
if (!wbsType) {
  console.error('WBS register type not found. Run seed first.');
  process.exit(1);
}

// Load the L2 data from sibling JSON file
const dataPath = `${__dirname}../outputs/wbs-l2-data.json`;
const rawRows: Array<{ task: number; desc: string; duration: number }> =
  JSON.parse(readFileSync(dataPath, 'utf-8'));

console.log(`Loaded ${rawRows.length} rows from L2 data`);

// ---- Hierarchy logic ----
// Decimal task numbers encode the tree:
//   1     -> Phase (root, parentCode: WBS-00)
//   1.01  -> child of 1
//   3.07  -> child of 3
//   3.0701 -> child of 3.07
// The parent is every segment except the last.

function parentOf(code: number): number | null {
  const s = String(code);
  if (!s.includes('.')) return null;
  const lastDot = s.lastIndexOf('.');
  const parentStr = s.slice(0, lastDot);
  const parent = parseFloat(parentStr);
  return Number.isNaN(parent) ? null : parent;
}

function wbsCodeFrom(code: number): string {
  const parts = String(code).split('.').map(p => p.padStart(2, '0'));
  return 'WBS-' + parts.join('.');
}

function levelFrom(code: number): string {
  const s = String(code);
  const dots = (s.match(/\./g) || []).length;
  if (dots === 0) return 'Phase';
  if (dots === 1) return 'Activity';
  return 'Task';
}

// Pre-compute WBS codes
const codeToWbs = new Map<number, string>();
rawRows.forEach(r => codeToWbs.set(r.task, wbsCodeFrom(r.task)));

// Counter
const counter = await Counter.findByIdAndUpdate(
  'wbs_register',
  { $inc: { seq: rawRows.length } },
  { new: true, upsert: true }
).exec();
let seq = counter.seq - rawRows.length;

// Build documents
const docs = rawRows.map(r => {
  const parentCode = parentOf(r.task);
  // Roots (phases) carry a blank parentCode — the same convention the planner
  // mirror and the DSR main-task filter (optionsFromWhere: { parentCode: '' })
  // use. Never the literal 'WBS-00': no such row exists in the register, and
  // the DSR picker only matches a blank value.
  const parentWbs = parentCode !== null ? (codeToWbs.get(parentCode) ?? '') : '';
  const wbsCode = codeToWbs.get(r.task)!;

  seq++;
  return {
    typeKey: 'wbs_register',
    seq,
    ref: `WBS-${String(seq).padStart(4, '0')}`,
    projectId: projectIdObj,
    data: {
      wbsCode,
      description: r.desc,
      level: levelFrom(r.task),
      parentCode: parentWbs,
      discipline: 'General',
      owner: '',
      duration: r.duration || null,
      baseStart: null,
      baseFinish: null,
      actualStart: null,
      forecastFinish: null,
      progress: 0,
      status: 'Baseline',
      predecessor: '',
      relType: 'FS',
      lagDays: 0,
    },
    createdBy: { id: '', email: 'import', name: 'Import' },
    updatedBy: { id: '', email: 'import', name: 'Import' },
    isActive: true,
    deletedAt: null,
  };
});

// Bulk insert in batches
const BATCH = 500;
let total = 0;
for (let i = 0; i < docs.length; i += BATCH) {
  const batch = docs.slice(i, i + BATCH);
  await DataRecord.insertMany(batch, { ordered: false });
  total += batch.length;
  console.log(`  Batch ${Math.floor(i / BATCH) + 1}: ${batch.length} rows (total ${total})`);
}

// Summary
const rootCount = docs.filter(d => d.data.parentCode === '').length;
const childCount = total - rootCount;
console.log(`\nDone. ${total} WBS rows imported for project ${PROJECT_ID}`);
console.log(`  ${rootCount} root tasks (parentCode blank) -> DSR "Main task" picker`);
console.log(`  ${childCount} child tasks (parentCode points to parent) -> DSR "Sub task" picker`);

// Verify
const sampleRoot = await DataRecord.findOne({
  typeKey: 'wbs_register',
  projectId: projectIdObj,
  'data.parentCode': '',
}).limit(1).exec();

const roots = await DataRecord.find({
  typeKey: 'wbs_register',
  projectId: projectIdObj,
  'data.parentCode': '',
}).limit(5).exec();

console.log('\nRoot tasks (should show in Main task picker):');
roots.forEach(r => {
  console.log(`  ${r.data.wbsCode} - ${r.data.description}`);
});
