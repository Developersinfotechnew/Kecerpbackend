import { env } from '../../config/env.js';

/**
 * Amazon SES sender via the official SDK, using SendRawEmail.
 *
 * Why the API and not SES SMTP: SES's SMTP credential layer can reject a
 * perfectly valid IAM key pair with `535 Authentication Credentials Invalid`
 * (observed on this account: STS accepts the keys, every SMTP login is 535 on
 * both ap-south-1 and us-east-1, but the SES API accepts them). The API path
 * uses the same keys and works.
 *
 * Why SendRawEmail and not SendEmail: in the installed @aws-sdk/client-ses
 * version the v1 `SendEmail` operation uses Source/Destination/Message; the
 * raw form (Source/Destinations/RawMessage) is the widely-accepted shape and
 * was verified live against this account before wiring it in.
 *
 * Region: verification is region-specific in SES, so we send in the region the
 * endpoint points at (derived from AWS_SES_ENDPOINT …email-smtp.<region>…),
 * falling back to us-east-1. AWS_SES_API_REGION overrides both.
 *
 * Credentials: dedicated SES keys when set, otherwise the S3 keys (a single
 * combined ops user). Neither present → the caller's other path runs.
 */

const FALLBACK_REGION = 'us-east-1';

function sesApiRegion(): string {
  const override = process.env.AWS_SES_API_REGION;
  if (override && override.trim()) return override.trim();
  const m = env.awsSes.endpoint.match(/(?:^|\.|\/)([a-z]{2}-(?:east|west|south|north|central)-\d+)/);
  return m ? (m[1] ?? FALLBACK_REGION) : FALLBACK_REGION;
}

function sesFromAddress(from: string): string {
  // Source must be a bare address; extract the address from `Name <addr>`.
  const m = from.match(/<([\w.+-]+@[\w.-]+)>/) || from.match(/^[\w.+-]+@[\w.-]+/);
  return m ? (m[1] ?? m[0]) : from;
}

export interface SesApiSendParams {
  /** Full From header value, e.g. `KEC ERP <no-reply@kec.in>`. */
  from: string;
  to: string;
  subject: string;
  html: string;
}

/**
 * Build a raw RFC 822 message with CRLF line endings (SES requires CRLF in
 * raw bodies). The HTML body is the content; a plain-text part mirrors it so
 * the mail is not a bare-HTML send.
 */
function rawMessage({ from, to, subject, html }: SesApiSendParams): string {
  const boundary = `b_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`;
  const textOnly = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    textOnly,
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    '',
    html,
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/**
 * Send one mail through the SES API. Throws on any non-OK response with a
 * short, loggable reason (never the credentials).
 *
 * @returns the SES MessageId on success.
 */
export async function sendViaSesApi({ from, to, subject, html }: SesApiSendParams): Promise<string> {
  const { SESClient, SendRawEmailCommand } = await import('@aws-sdk/client-ses');

  const accessKeyId = env.awsSes.accessKeyId || env.awsSes.s3AccessKeyId;
  const secretAccessKey = env.awsSes.secretAccessKey || env.awsSes.s3SecretAccessKey;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('SES API configured but no access keys available (AWS_SES_ACCESS_KEY_ID / AWS_SES_SECRET_ACCESS_KEY)');
  }

  const client = new SESClient({
    region: sesApiRegion(),
    credentials: { accessKeyId, secretAccessKey },
  });

  const out = await client.send(
    new SendRawEmailCommand({
      Source: sesFromAddress(from),
      Destinations: [to],
      RawMessage: {
        Data: new Uint8Array(Buffer.from(rawMessage({ from, to, subject, html }), 'utf8')),
      },
    }),
  );
  return out.MessageId ?? '';
}
