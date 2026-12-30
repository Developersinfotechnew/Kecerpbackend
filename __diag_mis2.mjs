import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const live = await db.collection('projects').countDocuments({ deletedAt: null });
console.log('live projects:', live);

// sample a live record of each key to see how projectId is stored
for (const col of ['cost_budgets', 'claims_register', 'ncr_register']) {
  const s = await db.collection('records').findOne({ recordTypeKey: col, deletedAt: null });
  console.log(col, JSON.stringify(s ? { topProjectId: s.projectId, dataProjectId: s.data?.projectId, keys: Object.keys(s) } : null));
}
const nLive = await db.collection('records').countDocuments({ recordTypeKey: 'cost_budgets', deletedAt: null });
console.log('live cost_budgets docs:', nLive);
await mongoose.disconnect();
