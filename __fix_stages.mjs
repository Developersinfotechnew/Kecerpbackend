import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const p = await db.collection('projects').findOne({ code: '02-B', deletedAt: null });
if (!p) { console.log('02-B not found'); process.exit(1); }
const before = JSON.stringify(p.enabledStages ?? []);
const after = [...new Set([...(p.enabledStages ?? []), 'eptp', 'om'])];
const r = await db.collection('projects').updateOne({ _id: p._id }, { $set: { enabledStages: after } });
console.log('02-B enabledStages:', before, '->', JSON.stringify(after), r.modifiedCount === 1 ? 'updated' : 'NOOP');
await mongoose.disconnect();
