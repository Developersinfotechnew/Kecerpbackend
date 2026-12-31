/**
 * Definitive SES SMTP AUTH test: hand-rolled TLS socket, no nodemailer.
 * Prints each server response code (235 ok / 535 rejected / 4xx / 5xx).
 * No credential values are printed — only their fingerprints and lengths.
 *
 *   node scripts/ses-smtp-login.mjs            # ap-south-1 (Mumbai)
 *   node scripts/ses-smtp-login.mjs us-east-1  # region comparison
 */
import tls from 'node:tls';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const region = process.argv[2] || 'ap-south-1';
const host = `email-smtp.${region}.amazonaws.com`;

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const user = get('AWS_SES_ACCESS_KEY_ID');
const pass = get('AWS_SES_SECRET_ACCESS_KEY');
const fp = (s) => s ? 'sha256:' + createHash('sha256').update(s).digest('hex').slice(0, 10) + ' (len ' + s.length + ')' : '(empty)';

console.log(`== raw TLS SMTP login to ${host}:465 ==`);
console.log('  user fingerprint:', fp(user));
console.log('  pass fingerprint:', fp(pass));

const socket = tls.connect({ host, port: 465 });
let buf = '';
const responses = [];

function readLine() {
  // Wait for a full (possibly multi-line, hyphen-continued) SMTP reply.
  return new Promise((resolve, reject) => {
    const tryParse = () => {
      const nl = buf.indexOf('\n');
      if (nl === -1) return false;
      // A single-line reply starts "NNN " then content; multi-line "NNN-".
      // For our purposes, capture up to the first blank/next code boundary.
      let line = buf.slice(0, buf.slice(0, nl).length);
      // If it's a hyphen-continuation, keep consuming until a line starts "NNN ".
      let i = nl;
      while (true) {
        const lastCode = line.slice(0, 3);
        if (line[3] === '-') {
          // continuation: need more lines
          if (i + 1 >= buf.length) return false; // wait for more data
          const next = buf.slice(i + 1, buf.indexOf('\n', i + 1));
          line = next + '\n' + line.replace(/\n$/, '');
          // move pointer
          i = buf.indexOf('\n', i + 1);
          // rebuild: simpler approach below
        }
        break;
      }
      // Simplest correct approach: treat one reply = lines up to (and incl.)
      // a line whose 4th char is a space.
      const lines = [];
      let idx = 0;
      let complete = false;
      while (!complete) {
        const eol = buf.indexOf('\n', idx);
        if (eol === -1) { idx = -2; break; } // not enough data
        const seg = buf.slice(idx, eol);
        lines.push(seg);
        idx = eol + 1;
        if (seg.length >= 4 && seg[3] === ' ') { complete = true; }
        else if (seg.length >= 3 && seg[3] !== undefined && seg[3] === '-' ) { /* keep */ }
        else if (seg.length < 4) { complete = true; }
        if (idx === -2) { complete = false; idx = 0; break; }
      }
      if (!complete) return false; // wait for more data
      const full = lines.join(' ');
      buf = buf.slice(idx);
      responses.push(full);
      resolve(full);
      return true;
    };
    if (tryParse()) return;
    const ondata = (d) => { buf += d.toString(); tryParse(); };
    socket.once('data', ondata);
  });
}

socket.on('error', (e) => {
  console.error('  socket error:', e.code, e.message);
  process.exit(1);
});

await new Promise((res) => socket.on('connect', res));
const greeting = await readLine();
console.log('  ' + greeting);
socket.write('EHLO kec-erp\r\n');
let ehlo = await readLine();
console.log('  ' + ehlo);

if (!/^(2|3)/.test(ehlo.slice(0, 3))) {
  console.log('\n  AUTH not offered or handshake rejected — see above.');
  process.exit(1);
}

socket.write('AUTH LOGIN\r\n');
const a1 = await readLine();
console.log('  ' + a1 + '   (334 = it wants the user)');
socket.write(Buffer.from(user, 'utf8').toString('base64') + '\r\n');
const a2 = await readLine();
console.log('  ' + a2 + '   (334 = it wants the pass)');
socket.write(Buffer.from(pass, 'utf8').toString('base64') + '\r\n');
const a3 = await readLine();
console.log('  ' + a3);

const code = a3.slice(0, 3);
console.log('\n== VERDICT ==');
if (code === '235') {
  console.log('  LOGIN OK — this key pair authenticates against ' + region + '.');
  socket.write('QUIT\r\n');
  setTimeout(() => process.exit(0), 300);
} else if (code === '535') {
  console.log('  LOGIN REJECTED (535) — the user/pass pair is wrong for ' + region + '.');
  console.log('  Next step: generate a FRESH SES access key and re-paste both lines in .env.');
  process.exit(2);
} else {
  console.log('  UNEXPECTED (' + code + ') — inspect the lines above.');
  process.exit(3);
}
