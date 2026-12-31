/** List user emails in the DB so a live /reset/request can target a real account. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const client = new MongoClient(get('MONGO_URI'));
await client.connect();
const db = client.db();
const names = (await db.listCollections().toArray()).map((x) => x.name);
const userColl = names.find((n) => /^users?$/i.test(n));
console.log('user collection:', userColl);
if (userColl) {
  const docs = await db.collection(userColl).find({}).limit(10).project({ email: 1, username: 1, role: 1 }).toArray();
  for (const d of docs) console.log('  ', d.email || d.username, d.role ? '(' + d.role + ')' : '');
}
await client.close();
