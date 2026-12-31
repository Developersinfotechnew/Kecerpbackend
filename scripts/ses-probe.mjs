/**
 * Decisive SES credential probe. One process, in order:
 *   1. offline shape check (no secrets printed, only fingerprints)
 *   2. real SMTP LOGIN (verify auth:true) against AWS_SES_ENDPOINT
 *   3. real sendMail against the same endpoint
 *   4. login-only against us-east-1 (region-mismatch check)
 * Prints only fingerprints/lengths and server verdicts — no credential values.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import nodemailer from 'nodemailer';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const user = get('AWS_SES_ACCESS_KEY_ID');
const pass = get('AWS_SES_SECRET_ACCESS_KEY');
const endpoint = (get('AWS_SES_ENDPOINT') || 'email-smtp.ap-south-1.amazonaws.com').replace(/^https?:\/\//, '');
const from = get('MAIL_FROM') || 'KEC ERP <Developersinfotech@gmail.com>';
const to = (from.match(/<([\w.+-]+@[\w.-]+)>/) || [null, from])[0] || from;
const fp = (s) => 'sha256:' + createHash('sha256').update(s).digest('hex').slice(0, 10);

console.log('== fingerprint (no secret printed) ==');
console.log(`  user len ${user.length} ${fp(user)}   pass len ${pass.length} ${fp(pass)}   endpoint ${endpoint}`);

const login = async (host, label) => {
  const t = nodemailer.createTransport({ host, port: 465, secure: true, auth: { user, pass } });
  try {
    await t.verify({ auth: true, timeout: 15000 });
    console.log(`  [${label}] LOGIN OK (235) — credentials accepted by ${host}`);
    return true;
  } catch (e) {
    console.log(`  [${label}] LOGIN FAILED — ${(e && e.message) || e}`);
    return false;
  }
};

console.log('\n== 1) real login against configured endpoint ==');
const ok = await login(endpoint, endpoint);

if (ok) {
  console.log('\n== 2) real sendMail against configured endpoint ==');
  const t = nodemailer.createTransport({ host: endpoint, port: 465, secure: true, auth: { user, pass } });
  try {
    const info = await t.sendMail({ from, to, subject: 'KEC ERP — probe test', text: 'credential probe' });
    console.log('  SEND OK  messageId=' + info.messageId + ' — check the inbox for it');
  } catch (e) {
    console.log('  SEND FAILED — ' + ((e && e.message) || e));
    console.log('  (login passed but send failed: likely sandbox restriction on the recipient — try to: ' + to + ' which must be verified)');
  }
} else {
  console.log('\n== 3) login against us-east-1 (region-mismatch check) ==');
  await login('email-smtp.us-east-1.amazonaws.com', 'us-east-1');
  console.log('  If us-east-1 says LOGIN OK: the key pair was created for us-east-1, not Mumbai.');
  console.log('  SES SMTP credentials only authenticate against the region where they were minted.');
  console.log('  Fix: create the SES SMTP access key again while the console region selector says ap-south-1.');
}
