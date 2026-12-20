// Update DSR record type to add per-level file columns.
// Run: cd backend && node scripts/update-dsr-files.js
import mongoose from 'mongoose';

async function main() {
  await mongoose.connect('mongodb://localhost:27017/kecerp');

  const types = await mongoose.connection.db.collection('recordtypes').find({ key: 'dsr_entries' }).toArray();
  if (!types.length) { console.log('No dsr_entries found'); process.exit(1); }

  const t = types[0];
  const planTasksIdx = (t.fields || []).findIndex((f: any) => f.key === 'planTasks');
  if (planTasksIdx < 0) { console.log('planTasks field not found'); process.exit(1); }

  const specs = t.fields[planTasksIdx].tableColumnSpecs || [];
  if (specs.some((s: any) => s.key === 'filesTask')) { console.log('Already updated'); process.exit(0); }

  const last = specs[specs.length - 1];
  t.fields[planTasksIdx].tableColumnSpecs = [...specs.slice(0, -1), { key: 'filesTask', label: 'Task files', type: 'files' }, { key: 'filesSubTask', label: 'Sub task L1 files', type: 'files' }, { key: 'filesSubTaskL2', label: 'Sub task L2 files', type: 'files' }, { key: 'filesSubTaskL3', label: 'Sub task L3 files', type: 'files' }, { key: 'filesSubTaskL4', label: 'Sub task L4 files', type: 'files' }, last];
  t.fields[planTasksIdx].tableColumns = ['task','subTask','subTaskL2','subTaskL3','subTaskL4','activity','qtyEstimated','qtyActual','percentComplete','filesTask','filesSubTask','filesSubTaskL2','filesSubTaskL3','filesSubTaskL4','files'];

  await mongoose.connection.db.collection('recordtypes').updateOne(
    { _id: t._id },
    { $set: { 'fields.$[elem].tableColumnSpecs': t.fields[planTasksIdx].tableColumnSpecs, 'fields.$[elem].tableColumns': t.fields[planTasksIdx].tableColumns } },
    { arrayFilters: [{ 'elem.key': 'planTasks' }] }
  );

  console.log('Done. Columns:', t.fields[planTasksIdx].tableColumns.join(', '));
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
