import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

for (const k of ['material_issue', 'dci_documents', 'itp_plans', 'qaqc_inspections', 'ncr_register', 'commissioning_tests']) {
  const n = await db.collection('records').countDocuments({ typeKey: k, deletedAt: null });
  console.log(k, 'live:', n);
}
// 02-B live
const p02 = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
console.log('02-B id:', p02._id);
// current user login
const u = await db.collection('users').find({ lastLoginAt: { $exists: true } }).sort({ lastLoginAt: -1 }).limit(3).toArray();
for (const x of u) console.log('login', x.email, x.roleName, 'scopeAll=', x.projectScopeAll, 'projectIds=', (x.projectIds||[]).map(String).join(','));
await mongoose.disconnect();
