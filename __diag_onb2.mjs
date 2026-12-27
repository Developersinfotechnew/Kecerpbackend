import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

const types = await db.collection('records').distinct('typeKey');
console.log('typeKeys matching onboarding:', types.filter(t => /onboard|kyc/i.test(t)));

const sample = await db.collection('records').findOne({ typeKey: { $regex: 'onboard' } });
console.log('sample keys:', sample ? Object.keys(sample) : null, sample?.typeKey);

// list record_types for onboarding
const rt = await db.collection('record_types').find({ key: { $regex: 'onboard|kyc', $options: 'i' } }).project({ key: 1, label: 1 }).toArray();
console.log('record_types:', rt.map(r => r.key + ' / ' + r.label));

const rows = await db.collection('records').find({ typeKey: { $in: ['onboarding','client_onboarding'] } }).sort({ createdAt: -1 }).limit(10).toArray();
for (const r of rows) {
  const d = r.data ?? {};
  console.log('\n', r.typeKey, r.ref, 'deletedAt=', r.deletedAt, 'createdAt=', r.createdAt?.toISOString?.());
  console.log('  data:', JSON.stringify(d).slice(0, 900));
}
await mongoose.disconnect();
