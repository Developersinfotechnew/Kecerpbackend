/**
 * Offline diagnostic for SES SMTP / OTP delivery configuration.
 *
 * Usage:
 *   node scripts/ses-otp-diagnose.mjs            # check .env, then try the real auth (SMTP AUTH only, sends no mail)
 *   node scripts/ses-otp-diagnose.mjs --offline  # .env checks only, no network
 *
 * Prints NO secret values — only presence, length and shape (ASPA vs AKIA,
 * trailing whitespace, CRLF).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';

const offline = process.argv.includes('--offline');
const envPath = path.join(process.cwd(), '.env');

console.log('== .env checks (reads the raw file; no secrets printed) ==');
let values = {};
let fileIssues = [];
try {
  const raw = readFileSync(envPath, 'utf8');
  const crlf = /\r\n/.test(raw);
  if (crlf) fileIssues.push('file is CRLF — a pasted password may carry a trailing \\r');
  values = Object.fromEntries(
    raw
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l) && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=');
        return [l.slice(0, i), l.slice(i + 1)];
      }),
  );
} catch {
  fileIssues.push('backend/.env not found or unreadable — create it before anything can send');
}

const check = (key, { empty, akia, aspa, minLen = 8 } = {}) => {
  const v = values[key];
  if (v === undefined) {
    console.log(`  ${key.padEnd(26)} MISSING${empty ? '' : ''}`);
    return false;
  }
  if (v.trim() === '') {
    console.log(`  ${key.padEnd(26)} EMPTY (set before OTP mail can work)`);
    return false;
  }
  const problems = [];
  if (akia && /^AKIA/i.test(v)) problems.push('starts with AKIA — that is an IAM access key id, SES SMTP user names start with ASPA');
  if (aspa && !/^ASPA/i.test(v)) problems.push('does NOT start with ASPA — that is a red flag for SES SMTP user names');
  if (v.length < minLen) problems.push(`shorter than ${minLen} chars`);
  if (/[ \t]$/.test(v)) problems.push('trailing space/tab');
  if (/\r$/.test(v)) problems.push('trailing \\r');
  if (v.startsWith('"') || v.startsWith("'")) problems.push('wrapped in quotes — remove them');
  console.log(
    `  ${key.padEnd(26)} present (${v.length} chars)${problems.length ? ' — ' + problems.join(', ') : ''}`,
  );
  return problems.length === 0;
};

const checkKeyId = () => {
  const raw = values['AWS_SES_ACCESS_KEY_ID'];
  const v = (raw ?? '').trim();
  if (raw === undefined || raw.trim() === '') {
    console.log('  AWS_SES_ACCESS_KEY_ID      EMPTY — paste the SMTP user name (IAM access key id, AKIA…, 20 chars)');
    return false;
  }
  const problems = [];
  if (v.startsWith('"') || v.startsWith("'")) problems.push('wrapped in quotes — remove them');
  if (/^ASPA/i.test(v) && v.length !== 24) problems.push(`ASPA names are 24 chars, this is ${v.length}`);
  if (/^AKIA/i.test(v) && v.length !== 20) problems.push(`AKIA access key ids are exactly 20 chars, this is ${v.length} — an extra or missing character`);
  if (!/^ASPA/i.test(v) && !/^AKIA/i.test(v)) problems.push('should start with AKIA (20 chars, IAM access key id) or ASPA (24 chars, SES legacy)');
  console.log(`  AWS_SES_ACCESS_KEY_ID      ${v.length} chars${problems.length ? ' — ' + problems.join(', ') : ' ok'}`);
  return problems.length === 0;
};

const checkSecret = () => {
  const v = (values['AWS_SES_SECRET_ACCESS_KEY'] ?? '').trim();
  if (!v) {
    console.log('  AWS_SES_SECRET_ACCESS_KEY EMPTY — paste the SMTP password (secret access key, 40 chars)');
    return false;
  }
  const problems = [];
  if (v.startsWith('"') || v.startsWith("'")) problems.push('wrapped in quotes — remove them');
  if (/^AKIA/i.test(v)) problems.push('starts with AKIA — that is the access key id, not the secret; paste the 40-char secret access key');
  if (v.length !== 40) problems.push(`secret access keys are 40 chars, this is ${v.length} — re-copy from the CSV or rotate, with no spaces or quotes`);
  console.log(`  AWS_SES_SECRET_ACCESS_KEY ${v.length} chars${problems.length ? ' — ' + problems.join(', ') : ' ok'}`);
  return problems.length === 0;
};

let ok = fileIssues.length === 0;
fileIssues.forEach((i) => { ok = false; console.log(`  ISSUE: ${i}`); });
ok = check('AWS_SES_ENDPOINT') && ok;
ok = checkKeyId() && ok;
ok = checkSecret() && ok;
ok = check('MAIL_FROM', {}) && ok;
// Fallback path: MAIL_* + optional S3 keys
check('MAIL_HOST', {}); check('MAIL_PORT', {}); check('MAIL_USERNAME', {}); check('MAIL_PASSWORD', {});
check('S3_ACCESS_KEY_ID', {}); check('S3_SECRET_ACCESS_KEY', {});

const user = (values.AWS_SES_ACCESS_KEY_ID ?? '').trim();
const pass = (values.AWS_SES_SECRET_ACCESS_KEY ?? '').trim();
const endpoint = (values.AWS_SES_ENDPOINT ?? 'email-smtp.ap-south-1.amazonaws.com').trim();
const from = (values.MAIL_FROM ?? '').trim();

if (offline) {
  console.log('\n--offline: stopping before any network call.');
  const keyOk = /^AKIA/.test(user) || /^ASPA/.test(user);
  console.log(ok && keyOk && pass ? 'config looks right — run without --offline to test the SMTP AUTH handshake' : 'fix the items above first');
  process.exit(0);
}

if (!user || !pass) {
  console.log('\nNo SMTP credentials in .env — nothing to authenticate. Fill the two lines and re-run.');
  process.exit(ok ? 0 : 1);
}

console.log('\n== live SMTP AUTH handshake (nodemailer verify — no mail is sent) ==');
const { default: nodemailer } = await import('nodemailer');
const transporter = nodemailer.createTransport({
  host: endpoint.replace(/^https?:\/\//, ''),
  port: 465,
  secure: true,
  auth: { user, pass },
  logger: false,
});
try {
  // auth:true is REQUIRED — a bare verify() only tests the connection
  // (handshake) and reports OK even when the credentials are wrong.
  await transporter.verify({ auth: true, timeout: 15000 });
  console.log('\nAUTH OK — credentials are valid. OTP delivery will work (sender: ' + (from || '<MAIL_FROM not set — default used>') + ').');
  process.exit(0);
} catch (err) {
  const msg = (err && err.message) || String(err);
  const low = msg.toLowerCase();
  if (/535|invalid login|authfail/i.test(msg)) {
    console.log('\nAUTH FAILED (535). The user name or password is wrong or extra characters have crept in.');
    console.log(`  Username is ${user.length} chars (IAM key IDs are 20).`);
    console.log(`  Password is ${pass.length} chars (IAM secret keys are 40).`);
    console.log('  Get clean values: SES -> SMTP settings -> Manage existing -> Rotate password -> Download .csv file');
    process.exit(2);
  }
  if (/403|accessdenied|you are not authorized/i.test(low)) {
    console.log('\nAUTH failed (403): the key pair exists, but the user has no SES permission or is in a different region.');
    process.exit(2);
  }
  console.error('\nFAILED — ' + (err && err.code ? err.code + ': ' : '') + msg);
  process.exit(1);
}
