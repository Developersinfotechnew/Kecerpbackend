/**
 * Send a test SMS through Amazon SNS to prove the credentials can publish.
 *
 *   node scripts/sns-sms-test.mjs <E.164-phone> [message]
 * e.g. node scripts/sns-sms-test.mjs +919876500001 "KEC ERP SMS test"
 *
 * Uses the same key pair as SES/S3 (AWS_SES_ACCESS_KEY_ID / S3 keys), so it
 * also verifies the SNS:Publish permission on that user.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const accessKeyId = get('AWS_SES_ACCESS_KEY_ID') || get('S3_ACCESS_KEY_ID');
const secretAccessKey = get('AWS_SES_SECRET_ACCESS_KEY') || get('S3_SECRET_ACCESS_KEY');
const region = get('AWS_SMS_REGION') || 'ap-south-1';

const phone = process.argv[2];
const message = process.argv[3] || 'KEC ERP — SNS SMS test message';
if (!phone) {
  console.error('usage: node scripts/sns-sms-test.mjs <E.164-phone> [message]');
  process.exit(1);
}

const { SNSClient, PublishCommand } = await import('@aws-sdk/client-sns');
const client = new SNSClient({ region, credentials: { accessKeyId, secretAccessKey } });
console.log(`== SNS Publish → ${phone} (${region}) ==`);
try {
  const out = await client.send(new PublishCommand({ PhoneNumber: phone, Message: message }));
  console.log('SENT OK  messageId=' + out.MessageId);
} catch (err) {
  console.log(`FAILED  ${err.name}: ${String(err.message).slice(0, 400)}`);
  if (/Unauthorized|AccessDenied/.test(err.message ?? '')) {
    console.log('→ The key lacks SNS:Publish. Attach it in IAM (see your chat notes) and retry.');
  }
}
