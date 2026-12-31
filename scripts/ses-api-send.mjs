/**
 * Prove the SES *API* send path works with the keys in backend/.env,
 * using the official @aws-sdk/client-ses (correct endpoint + target routing,
 * no hand-signed protocol to guess at).
 *
 *   node scripts/ses-api-send.mjs [region]   # region default: us-east-1
 *
 * Sandbox-safe: sends the OTP-style mail to the account's verified identity
 * (MAIL_FROM's address). No credential values are printed.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const accessKeyId = get('AWS_SES_ACCESS_KEY_ID') || get('S3_ACCESS_KEY_ID');
const secretAccessKey = get('AWS_SES_SECRET_ACCESS_KEY') || get('S3_SECRET_ACCESS_KEY');
if (!accessKeyId || !secretAccessKey) {
  console.error('Missing AWS_SES_ACCESS_KEY_ID / AWS_SES_SECRET_ACCESS_KEY in .env');
  process.exit(1);
}

const region = process.argv[2] || 'us-east-1';
const fromLine = get('MAIL_FROM') || 'KEC ERP <Developersinfotech@gmail.com>';
const fromAddr = fromLine.match(/<([\w.+-]+@[\w.-]+)>/)?.[1] ?? fromLine;
const toAddr = fromAddr; // verified identity itself → passes sandbox

const client = new SESClient({
  region,
  credentials: { accessKeyId, secretAccessKey },
});

console.log(`== SES v2 SendEmail via @aws-sdk/client-ses (${region}) ==`);
console.log(`   from ${fromAddr} → to ${toAddr}   (key id ${accessKeyId.slice(0, 4)}…)`);

const subject = 'KEC ERP — SES API send test';
try {
  const out = await client.send(
    new SendEmailCommand({
      FromEmailAddress: fromAddr,
      Destination: { ToAddresses: [toAddr] },
      Content: {
        Subject: { Data: subject },
        Text: { Data: 'KEC ERP — SES API send test. Plain-text body.' },
        Html: { Data: '<p>KEC ERP — SES API send test. If this lands, the API path works.</p>' },
      },
    }),
  );
  console.log('\nAPI SEND OK  messageId=' + (out.MessageId || '(none)'));
  console.log('The SES API path works — safe to rely on it for OTP mail.');
  process.exit(0);
} catch (err) {
  const name = err?.name || err?.code || 'Error';
  const msg = err?.message || String(err);
  console.error('\nAPI SEND FAILED  ' + name + ': ' + msg.replace(/\s+/g, ' ').slice(0, 400));
  if (/UnverifiedEmail/.test(name + msg)) {
    console.log('\n→ Sender/receiver address is not SES-verified. Verify it under SES → Identities, then retry.');
  } else if (/AccessDenied|NotAuthorized/.test(name + msg)) {
    console.log('\n→ These keys lack SES sending permission. Attach AmazonSesSendingAccess to the key\'s IAM user.');
  } else if (/UnrecognizedClient|Could not parse/.test(name + msg)) {
    console.log('\n→ AWS does not recognize this key as a valid credential pair.');
  } else if (/Throttling|504|timeout/i.test(name + msg)) {
    console.log('\n→ transient; retry.');
  }
  process.exit(2);
}
