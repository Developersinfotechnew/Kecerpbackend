import { env } from '../../config/env.js';

/**
 * Amazon SNS SMS sender (Publish to a `sms:<phone>` topic).
 *
 * Unlike SES, SNS SMS has no sandbox and no verified-recipient rule: once
 * the credentials carry `SNS:Publish`, an SMS goes out. Pricing is per
 * message (in the ap-south-1 account, a few paise per India number), so
 * keep this to what the flow actually needs — one OTP SMS at most.
 *
 * Phone numbers must be E.164: `+` + country code + number, e.g.
 * `+919876500001`. The DB stores numbers in this shape.
 *
 * Credentials: dedicated SMS keys when set, otherwise the same pair the
 * app uses for SES/S3 (a combined ops user). The region comes from
 * AWS_SMS_REGION; SNS SMS routes globally, but the regional endpoint keeps
 * billing/identity attribution on the intended account + region.
 */

const FALLBACK_REGION = 'ap-south-1';

/** E.164 check: +, up to 3 digits country code, 6–15 total digits. */
export function isValidSmsPhone(phone: string): boolean {
  return /^\+\d{6,15}$/.test(phone);
}

export interface SnsSmsParams {
  /** E.164 destination, e.g. `+919876543210`. */
  phone: string;
  body: string;
}

/**
 * Send one SMS through Amazon SNS. Throws on failure with a short,
 * loggable reason (never the credentials).
 *
 * @returns the SNS MessageId on success.
 */
export async function sendViaSnsSms({ phone, body }: SnsSmsParams): Promise<string> {
  const { default: snsSdk } = await import('@aws-sdk/client-sns');
  const { SNSClient, PublishCommand } = snsSdk;

  const accessKeyId = process.env.AWS_SMS_ACCESS_KEY_ID || env.awsSes.accessKeyId || env.awsSes.s3AccessKeyId;
  const secretAccessKey = process.env.AWS_SMS_SECRET_ACCESS_KEY || env.awsSes.secretAccessKey || env.awsSes.s3SecretAccessKey;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('SMS configured but no access keys available (AWS_SMS_ACCESS_KEY_ID / AWS_SES_ACCESS_KEY_ID)');
  }
  if (!isValidSmsPhone(phone)) {
    throw new Error(`SMS destination is not a valid E.164 phone number: ${phone}`);
  }

  const client = new SNSClient({
    region: process.env.AWS_SMS_REGION || FALLBACK_REGION,
    credentials: { accessKeyId, secretAccessKey },
  });

  const out = await client.send(
    new PublishCommand({
      PhoneNumber: phone,
      Message: body,
      MessageAttributes: {},
    }),
  );
  return out.MessageId ?? '';
}
