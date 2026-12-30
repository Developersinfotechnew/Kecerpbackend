import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

console.log('counter work_packages:', JSON.stringify(await db.collection('counters').findOne({ _id: 'work_packages' })));
console.log('counter sample:', JSON.stringify(await db.collection('counters').findOne({ _id: 'po_amendments' })));
const s = await db.collection('records').findOne({ typeKey: 'po_amendments' });
console.log('record sample:', JSON.stringify({ seq: s?.seq, ref: s?.ref, createdBy: s?.createdBy, projectId: s?.projectId, data: Object.keys(s?.data ?? {}) }));
await mongoose.disconnect();
