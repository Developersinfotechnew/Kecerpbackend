/**
 * List SES-verified email identities in the region the endpoint points to
 * (from backend/.env). No secrets printed.
 *
 *   node scripts/ses-verified.mjs [region]   # default: derived from AWS_SES_ENDPOINT
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import sesSdk from '@aws-sdk/client-ses';
const { SESClient, ListVerifiedEmailAddressesCommand } = sesSdk;

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const l = raw.split(/\r?\n/).find((x) => x.startsWith(k + '='));
  return l ? l.slice(k.length + 1).trim() : '';
};
const accessKeyId = get('AWS_SES_ACCESS_KEY_ID') || get('S3_ACCESS_KEY_ID');
const secretAccessKey = get('AWS_SES_SECRET_ACCESS_KEY') || get('S3_SECRET_ACCESS_KEY');
const endpoint = get('AWS_SES_ENDPOINT');
const derived = endpoint.match(/([a-z]{2}-(?:east|west|south|north|central)-\d+)/)?.[1];
const region = process.argv[2] || derived || 'us-east-1';

const client = new SESClient({ region, credentials: { accessKeyId, secretAccessKey } });
const out = await client.send(new ListVerifiedEmailAddressesCommand({}));
const ids = out.VerifiedEmails ?? [];
console.log(`Verified identities in ${region}:`);
for (const e of ids) console.log('  ' + e);
if (!ids.length) console.log('  (none — every mail will be rejected in sandbox mode)');
const mailFrom = get('MAIL_FROM');
const fromAddr = mailFrom.match(/<([\w.+-]+@[\w.-]+)>/)?.[1] ?? mailFrom;
console.log(`\nMAIL_FROM address = ${fromAddr} → ${ids.includes(fromAddr) ? 'VERIFIED in ' + region : 'NOT verified in ' + region}`);
