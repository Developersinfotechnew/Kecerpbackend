/**
 * Send a test mail via the SES API to an arbitrary address, to surface
 * sandbox/verification rejections exactly as the backend would see them.
 *
 *   node scripts/ses-api-send-to.mjs <to-address>
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import sesSdk from '@aws-sdk/client-ses';
const { SESClient, SendRawEmailCommand } = sesSdk;

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const accessKeyId = get('AWS_SES_ACCESS_KEY_ID') || get('S3_ACCESS_KEY_ID');
const secretAccessKey = get('AWS_SES_SECRET_ACCESS_KEY') || get('S3_SECRET_ACCESS_KEY');
const region = get('AWS_SES_ENDPOINT').match(/([a-z]{2}-(?:east|west|south|north|central)-\d+)/)?.[1] || 'ap-south-1';
const fromLine = get('MAIL_FROM');
const fromAddr = fromLine.match(/<([\w.+-]+@[\w.-]+)>/)?.[1] ?? fromLine;
const to = process.argv[2];
if (!to) {
  console.error('usage: node scripts/ses-api-send-to.mjs <to-address>');
  process.exit(1);
}

const client = new SESClient({ region, credentials: { accessKeyId, secretAccessKey } });
const rawMsg = [
  `From: ${fromLine}`,
  `To: ${to}`,
  'Subject: KEC ERP — OTP delivery test',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=UTF-8',
  '',
  '<p>KEC ERP OTP delivery test.</p>',
].join('\r\n');

console.log(`== SendRawEmail ${fromAddr} → ${to} (${region}) ==`);
try {
  const out = await client.send(
    new SendRawEmailCommand({
      Source: fromAddr,
      Destinations: [to],
      RawMessage: { Data: new Uint8Array(Buffer.from(rawMsg, 'utf8')) },
    }),
  );
  console.log('SENT OK  messageId=' + (out.MessageId || '(none)'));
} catch (err) {
  const msg = (err?.message || String(err)).replace(/\s+/g, ' ');
  console.log(`FAILED  ${err?.name || 'Error'}: ${msg.slice(0, 400)}`);
}
