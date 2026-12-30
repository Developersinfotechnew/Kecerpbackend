import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;

// Live master project 02-B (CBG Park - 7.2 TPD)
const live = String((await db.collection('projects').findOne({ code: '02-B', deletedAt: null }))?._id);
if (!live) { console.log('02-B not found, aborting'); process.exit(1); }

// Scoped demo users that should see it. scopeAll=true users already see everything.
const targets = ['procurement@kec.in', 'pm@kec.in', 'director@kec.in', 'stores@kec.in'];
for (const email of targets) {
  const u = await db.collection('users').findOne({ email });
  if (!u) { console.log('user not found:', email); continue; }
  const ids = u.projectIds ? u.projectIds.map(String) : [];
  if (ids.includes(live)) { console.log(email, 'already bound'); continue; }
  const r = await db.collection('users').updateOne(
    { email },
    { $set: { projectIds: [...ids, live] } },
  );
  console.log(email, u.roleName, '-> +02-B (now', ids.length + 1, 'projects)', r.modifiedCount === 1 ? 'updated' : 'NOOP');
}
await mongoose.disconnect();
