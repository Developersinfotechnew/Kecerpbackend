import mongoose from 'mongoose';
import fs from 'node:fs';
const env = fs.readFileSync('./.env', 'utf8');
const m = /^MONGO_URI=(.+)$/m.exec(env);
await mongoose.connect(m[1].trim(), { serverSelectionTimeoutMS: 20000 });
const db = mongoose.connection.db;
for (const c of await db.collection('clients').find({ deletedAt: null }).project({ code:1, name:1, plant:1, services:1, isActive:1, contacts:1, contactName:1, contactEmail:1, contactPhone:1 }).toArray()) {
  console.log('CLIENT', JSON.stringify({ code:c.code, name:c.name, plant:c.plant, services:c.services, isActive:c.isActive, nContacts:(c.contacts||[]).length, contactName:c.contactName, contactEmail:c.contactEmail, contactPhone:c.contactPhone }));
}
console.log('total clients (any):', await db.collection('clients').countDocuments({}));
for (const r of await db.collection('records').find({ typeKey: 'client_onboarding', deletedAt: null }).toArray()) {
  const d = r.data || {};
  console.log('KYCFILE', r.ref, JSON.stringify({ clientName:d.clientName, orgName:d.orgName, fileCode:d.fileCode, year:d.year, entityCategory:d.entityCategory, orgEmail:d.orgEmail, orgMobile:d.orgMobile, status:d.status, createdClientId:d.createdClientId, persons: (d.persons||[]).map(p=>({name:p.name, role:p.role, emailIds:p.emailIds, contactNumbers:p.contactNumbers})) }).slice(0,1500));
}
// any records missing approvalId?
for (const r of await db.collection('records').find({ typeKey: 'client_onboarding', deletedAt: null }).project({ref:1,'data.approvalId':1,'data.status':1,createdBy:1}).toArray()) console.log('PTR', r.ref, 'approvalId=', r.data?.approvalId, 'status=', r.data?.status, 'createdBy=', JSON.stringify(r.createdBy));
await mongoose.disconnect();
