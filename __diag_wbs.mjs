import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
const levels = {};
for (const d of await db.collection('records').find({ typeKey: 'wbs_register', deletedAt: null }).project({ 'data.level': 1, 'data.baseStart': 1, 'data.isCritical': 1 }).batchSize(200).toArray()) {
  levels[d.data?.level ?? '(none)'] = (levels[d.data?.level ?? '(none)'] ?? 0) + 1;
}
console.log('levels:', JSON.stringify(levels));
const s = await db.collection('records').findOne({ typeKey: 'wbs_register', deletedAt: null, 'data.level': 'Project' });
console.log('project sample:', JSON.stringify(s?.data ?? null).slice(0, 400));
await mongoose.disconnect();
