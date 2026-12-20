// Update DSR columns order so file uploads sit below each sub-task.
// Run: cd backend && node scripts/migrate-dsr-columns.js
import mongoose from 'mongoose';

async function main() {
  await mongoose.connect('mongodb://localhost:27017/kecerp');

  const types = await mongoose.connection.db.collection('recordtypes').find({ key: 'dsr_entries' }).toArray();
  if (!types.length) { console.log('No dsr_entries found'); process.exit(1); }

  const t = types[0];
  const planTasksIdx = (t.fields || []).findIndex((f: any) => f.key === 'planTasks');
  if (planTasksIdx < 0) { console.log('planTasks field not found'); process.exit(1); }

  const specs = t.fields[planTasksIdx].tableColumnSpecs || [];
  const newOrder = ['task','filesTask','subTask','filesSubTask','subTaskL2','filesSubTaskL2','subTaskL3','filesSubTaskL3','subTaskL4','filesSubTaskL4','activity','files','qtyEstimated','qtyActual','percentComplete'];

  const existingOrder = t.fields[planTasksIdx].tableColumns;
  if (JSON.stringify(existingOrder) === JSON.stringify(newOrder)) { console.log('Columns already in correct order'); process.exit(0); }

  // Reorder tableColumnSpecs to match newOrder
  const specMap = new Map(specs.map((s: any) => [s.key, s]));
  const reordered = newOrder.map(k => specMap.get(k)).filter(Boolean);

  await mongoose.connection.db.collection('recordtypes').updateOne(
    { _id: t._id },
    { $set: { 'fields.$[elem].tableColumns': newOrder, 'fields.$[elem].tableColumnSpecs': reordered } },
    { arrayFilters: [{ 'elem.key': 'planTasks' }] }
  );

  console.log('Updated DSR column order:', newOrder.join(', '));
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
