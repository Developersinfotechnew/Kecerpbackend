// Standalone test of the AWS SMS (SNS) leg of the OTP flow.
// Mirrors exactly what backend/src/modules/admin/sns-sender.ts does:
//   credential = AWS_SMS_ACCESS_KEY_ID || AWS_SES_ACCESS_KEY_ID || AWS_S3_ACCESS_KEY_ID
//   region       = AWS_SMS_REGION || ap-south-1
//   destination  = OTP_OPERATOR_PHONE (E.164)
//
// Run:  node sms-otp-test.mjs
// Exit 0 = AWS accepted the SMS (MessageId printed). Read the phone.
// Non-zero = the error printed is the real blocker (permission, number, region).

import 'dotenv/config';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

const phone = process.env.OTP_OPERATOR_PHONE || '';
const accessKeyId =
  process.env.AWS_SMS_ACCESS_KEY_ID ||
  process.env.AWS_SES_ACCESS_KEY_ID ||
  process.env.AWS_S3_ACCESS_KEY_ID;
const secretAccessKey =
  process.env.AWS_SMS_SECRET_ACCESS_KEY ||
  process.env.AWS_SES_SECRET_ACCESS_KEY ||
  process.env.AWS_S3_SECRET_ACCESS_KEY;
const region = process.env.AWS_SMS_REGION || 'ap-south-1';

console.log('--- KEC ERP SMS (SNS) leg test ---');
console.log('phone   :', phone || '(empty — set OTP_OPERATOR_PHONE in .env)');
console.log('region  :', region);
console.log('cred key:', accessKeyId ? `${accessKeyId.slice(0, 8)}…` : '(none)');

if (!phone) {
  console.log('FAIL: OTP_OPERATOR_PHONE not set.');
  process.exit(2);
}
if (!/^\+\d{6,15}$/.test(phone)) {
  console.log(`FAIL: not a valid E.164 number: ${phone}`);
  process.exit(3);
}
if (!accessKeyId || !secretAccessKey) {
  console.log('FAIL: no access keys (AWS_SMS_* / AWS_SES_* / AWS_S3_*).');
  process.exit(4);
}

const client = new SNSClient({ region, credentials: { accessKeyId, secretAccessKey } });
try {
  const out = await client.send(
    new PublishCommand({
      PhoneNumber: phone,
      Message: 'KEC ERP OTP channel test — if this arrives, the SMS path works.',
      MessageAttributes: {},
    }),
  );
  const ts = new Date().toISOString();
  console.log('OK: AWS accepted the SMS publish.');
  console.log('MessageId:', out.MessageId);
  console.log('Published :', ts, '— allow 1–5 min for the handset to receive it.');
  process.exit(0);
} catch (err) {
  console.log('FAIL:', err.name, '-', String(err.message).slice(0, 400));
  process.exit(1);
}
