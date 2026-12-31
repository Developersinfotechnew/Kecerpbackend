/**
 * Probe the working SES v2 API shape with the .env keys.
 * Tries SendRawEmail (v2) first — the most widely-accepted form — and
 * reports exactly what SES says. No secrets printed.
 *
 *   node scripts/ses-api-probe.mjs [region]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SESClient, SendRawEmailCommand } from '@aws-sdk/client-ses';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const accessKeyId = get('AWS_SES_ACCESS_KEY_ID') || get('S3_ACCESS_KEY_ID');
const secretAccessKey = get('AWS_SES_SECRET_ACCESS_KEY') || get('S3_SECRET_ACCESS_KEY');
const region = process.argv[2] || 'us-east-1';
const fromLine = get('MAIL_FROM') || 'KEC ERP <Developersinfotech@gmail.com>';
const fromAddr = fromLine.match(/<([\w.+-]+@[\w.-]+)>/)?.[1] ?? fromLine;

const client = new SESClient({ region, credentials: { accessKeyId, secretAccessKey } });

const rawMsg = [
  `From: ${fromLine}`,
  `To: ${fromAddr}`,
  `Subject: KEC ERP — SES API probe`,
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=UTF-8',
  '',
  '<p>KEC ERP — SES API probe. If this lands, raw email sending works.</p>',
].join('\r\n');

console.log(`== SendRawEmail via @aws-sdk/client-ses (${region}) ==`);
console.log(`   source ${fromAddr} → dest ${fromAddr}   (key id ${accessKeyId.slice(0, 4)}…)`);

try {
  const out = await client.send(
    new SendRawEmailCommand({
      Source: fromAddr,
      Destinations: [fromAddr],
      RawMessage: { Data: Buffer.from(rawMsg, 'utf8').toString('base64') },
    }),
  );
  console.log('\nRAW EMAIL SEND OK  messageId=' + (out.MessageId || '(none)'));
  process.exit(0);
} catch (err) {
  const name = err?.name || err?.code || 'Error';
  const msg = (err?.message || String(err)).replace(/\s+/g, ' ');
  console.error('\nFAILED  ' + name + ': ' + msg.slice(0, 500));
  if (err?.metadata?.httpStatusCode !== undefined) {
    console.log('http status: ' + err.metadata.httpStatusCode);
  }
  if (/UnverifiedEmail/i.test(name + msg)) {
    console.log('\n→ address not SES-verified — verify under SES → Identities, then retry.');
  } else if (/AccessDenied|NotAuthorized/i.test(name + msg)) {
    console.log('\n→ keys lack SES sending permission.');
  } else if (/UnrecognizedClient/i.test(name + msg)) {
    console.log('\n→ AWS does not recognize this key pair.');
  }
  process.exit(2);
}
