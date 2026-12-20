const mongoose = require('mongoose');
async function main() {
  await mongoose.connect('mongodb://localhost:27017/kecerp');
  const rec = await mongoose.connection.db.collection('datarecords').findOne({ typeKey: 'dsr_entries', 'data.planTasks': { $type: 'string' } });
  if (!rec) { console.log('No DSR with string planTasks'); return; }
  const pt = rec.data.planTasks;
  console.log('Type:', typeof pt);
  console.log('First 800 chars:', pt.slice(0, 800));
  try {
    const parsed = JSON.parse(pt);
    console.log('Parsed type:', typeof parsed, Array.isArray(parsed) ? 'array' : 'not array');
    if (Array.isArray(parsed) && parsed[0]) {
      console.log('Row 0 keys:', Object.keys(parsed[0]));
      console.log('Row 0:', JSON.stringify(parsed[0]).slice(0, 500));
    }
  } catch (e) {
    console.log('JSON parse failed:', e.message);
  }
  await mongoose.disconnect();
}
main().catch(e => { console.error(e); process.exit(1); });
