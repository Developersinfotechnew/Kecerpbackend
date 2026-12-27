import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
const cols = await db.listCollections().toArray();
for (const c of cols) {
  const doc = await db.collection(c.name).findOne({ $text: { $search: 'Developers Infotech' } }).catch(() => null);
  if (doc) console.log('text hit in', c.name);
}
// simpler: search records for clientName
const q = await db.collection('records').find({ $or: [{ 'data.clientName': /DIPL|Developers/i }, { 'data.orgName': /Developers/i }, { ref: /CKY|ONB|DIPL/i }] }).limit(10).toArray();
console.log('direct hits:', q.length);
for (const d of q) console.log(d.typeKey, d.ref, d.deletedAt);
const ai = await db.collection('approval_instances').find({}).sort({createdAt:-1}).limit(8).toArray();
for (const a of ai) console.log('inst', a.workflowKey, a.entity, a.entityId, a.status, a.createdAt?.toISOString?.());
const wfKeys = await db.collection('workflows').distinct('key');
console.log('workflows:', wfKeys.join(', '));
await mongoose.disconnect();
