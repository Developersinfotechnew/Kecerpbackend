import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
const uri = m[1].trim();
const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 20000 }).asPromise();
try {
  const admin = conn.db.admin();
  const dbs = await admin.listDatabases();
  console.log(dbs.databases.map(d => d.name + ' (' + d.sizeOnDisk + ')').join('\n'));
} catch (e) { console.log('listDatabases err:', String(e)); }
await conn.close();
