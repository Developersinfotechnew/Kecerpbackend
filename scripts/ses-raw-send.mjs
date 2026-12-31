/**
 * Decisive SES test:
 *  1. Read credentials the same way as the successful verify() (raw .env parse).
 *  2. Load the same .env via dotenv (the way the running backend does).
 *  3. Compare both by SHA-256 prefix (no secret printed) to see if they differ.
 *  4. sendMail with the raw-parse credentials + a real SMTP transcript.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1) : '';
};
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);

// raw-parse values (what verify() used)
const rUser = get('AWS_SES_ACCESS_KEY_ID').trim();
const rPass = get('AWS_SES_SECRET_ACCESS_KEY').trim();
const passB64 = Buffer.from(rPass, 'utf8').toString('base64');

// dotenv values (what the backend uses)
const loaded = (dotenv.config().parsed) || {};
const dUser = loaded['AWS_SES_ACCESS_KEY_ID'] ?? '';
const dPass = loaded['AWS_SES_SECRET_ACCESS_KEY'] ?? '';

console.log('== raw-parse vs dotenv ==');
console.log('  user : raw', rUser.length, sha(rUser), '| dotenv', dUser.length, sha(dUser),
  rUser === dUser ? 'SAME' : 'DIFFERENT  <-- app and verify read different bytes');
console.log('  pass : raw', rPass.length, sha(rPass), '| dotenv', dPass.length, sha(dPass),
  rPass === dPass ? 'SAME' : 'DIFFERENT  <-- app and verify read different bytes');
if (/#/.test(rPass)) console.log('  NOTE: raw password contains # (dotenv stops at # unless the value is quoted)');

// Now send using the RAW-parse credentials (the ones verify() accepted).
const from = get('MAIL_FROM') || 'KEC ERP <Developersinfotech@gmail.com>';
const to = (from.match(/<([\w.+-]+@[\w.-]+)>/) || [null, from])[0] || from;

const transcript = [];
const t = nodemailer.createTransport({
  host: 'email-smtp.ap-south-1.amazonaws.com',
  port: 465,
  secure: true,
  auth: { user: rUser, pass: rPass },
  logger: {
    level: 'debug',
    debug: (lvl, m) => transcript.push(m),
    info: (lvl, m) => transcript.push(m),
    error: (lvl, m) => transcript.push(m),
  },
});

const userB64 = Buffer.from(rUser, 'utf8').toString('base64');
function mask(s) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return s.replace(new RegExp(esc(passB64), 'g'), '***PASS***').replace(new RegExp(esc(userB64), 'g'), '***USER***');
}
function printTranscript() {
  console.log('\n== SMTP transcript (all lines, secrets masked) ==');
  transcript.forEach((m) => {
    const s = String(m);
    console.log('  ' + mask(s).slice(0, 120));
  });
}

await t.sendMail({ from, to, subject: 'KEC ERP — raw-send test', text: 'raw-parse send test' })
  .then((info) => {
    console.log('\nRAW-SEND OK  messageId=' + info.messageId);
    printTranscript();
  })
  .catch((err) => {
    console.log('\nRAW-SEND FAILED', (err && err.message) || err);
    printTranscript();
  });
