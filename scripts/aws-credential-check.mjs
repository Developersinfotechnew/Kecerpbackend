/**
 * Decisive credential check without printing secrets.
 * Asks AWS itself, using the exact values in backend/.env (raw parse):
 *
 * 1) STS GetCallerIdentity (query protocol, GET) — three possible answers:
 *    200 + ARN            → the key pair is a valid AWS credential pair
 *    403 SignatureDoesNotMatch → the secret value is wrong
 *    403 InvalidAccessKeyId    → the key id doesn't exist (deleted?) or belongs to another account
 * 2) SES v2 GetAccount (JSON protocol, POST) — proves whether that pair has
 *    SES API access in ap-south-1:
 *    200 + account json    → key can call the SES API
 *    403 AccessDenied      → secret is right but the key lacks SES permission
 *
 * Prints only fingerprints, AWS response codes + short body snippets.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';

const raw = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
const get = (k) => {
  const line = raw.split(/\r?\n/).find((l) => l.startsWith(k + '='));
  return line ? line.slice(k.length + 1).trim() : '';
};
const akid = get('AWS_SES_ACCESS_KEY_ID');
const secret = get('AWS_SES_SECRET_ACCESS_KEY');
const fp = (s) =>
  'sha256:' + createHash('sha256').update(s || '').digest('hex').slice(0, 10) + ` (len ${(s || '').length})`;

console.log('credential fingerprint (no values printed):');
console.log('  user  :', fp(akid));
console.log('  secret:', fp(secret));

const hashHex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

async function signedGet({ host, region, service, query, target, method = 'GET', body = '' }) {
  const xamzdate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = xamzdate.slice(0, 8);

  const headers = { host, 'x-amz-date': xamzdate };
  if (target) {
    headers['x-amz-target'] = target;
    headers['content-type'] = 'application/x-amz-json-1.1';
  }
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((k) => `${k}:${String(headers[k]).trim()}\n`)
    .join('');
  const signedHeaders = Object.keys(headers).sort().join(';');
  const payloadHash = hashHex(body);

  const canonicalRequest = [method, '/', query || '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', xamzdate, scope, hashHex(canonicalRequest)].join('\n');

  const kDate = createHmac('sha256', 'AWS4' + secret).update(date, 'utf8').digest();
  const kRegion = createHmac('sha256', kDate).update(region, 'utf8').digest();
  const kService = createHmac('sha256', kRegion).update(service, 'utf8').digest();
  const kSigning = createHmac('sha256', kService).update('aws4_request', 'utf8').digest();
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${akid}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`https://${host}/${query ? `?${query}` : ''}`, {
    method,
    headers,
    body: body || undefined,
    redirect: 'manual', // never follow to console HTML pages — that masked the real status last time
  });
  const text = await res.text();
  return { status: res.status, location: res.headers.get('location') || '', text };
}

console.log('\n== 1) STS GetCallerIdentity (query protocol, GET) ==');
try {
  const sts = await signedGet({
    host: 'sts.amazonaws.com',
    region: 'us-east-1',
    service: 'sts',
    query: 'Action=GetCallerIdentity&Version=2011-06-15',
  });
  console.log('  status:', sts.status, sts.location ? '(redirect → ' + sts.location + ')' : '');
  const body = sts.text.slice(0, 400);
  console.log('  body  :', body.replace(/\s+/g, ' ').slice(0, 300));
  if (sts.status === 200) {
    const m = body.match(/<Arn>([^<]+)<\/Arn>|<Arn>[^<]*<\/Arn>/);
    const arn = m ? m[0].replace(/<\/?Arn>/g, '') : body.match(/arn:[^<"]+/)?.[0];
    console.log('  → KEY PAIR IS VALID. Account owner:', arn || '(see body)');
  } else if (/InvalidAccessKeyId/.test(body) || /Cannot find the Access Key/.test(body)) {
    console.log('  → INVALID ACCESS KEY: the key id does not exist (deleted?) or belongs to another account.');
  } else if (/SignatureDoesNotMatch/.test(body)) {
    console.log('  → WRONG SECRET: the secret access key does not match this key id.');
  } else if (/AccessDenied/.test(body)) {
    console.log('  → pair is valid but this key has no STS access (rare) — check key status in IAM.');
  } else {
    console.log('  → unexpected response, inspect the body above.');
  }
} catch (err) {
  console.log('  network error:', err.message);
}

console.log('\n== 2) SES v2 GetAccount (JSON protocol, POST) — does this key have SES API access? ==');
try {
  const ses = await signedGet({
    host: 'email.ap-south-1.amazonaws.com',
    region: 'ap-south-1',
    service: 'ses',
    query: '',
    target: 'Sesv2Email.GetAccount',
    method: 'POST',
  });
  console.log('  status:', ses.status);
  const body = ses.text.slice(0, 400);
  console.log('  body  :', body.replace(/\s+/g, ' ').slice(0, 300));
  if (ses.status === 200) {
    console.log('  → KEY HAS SES ACCESS. If SMTP still 535s, the issue is at the SMTP layer, not the key.');
  } else if (/InvalidAccessKeyId/.test(body)) {
    console.log('  → same InvalidAccessKeyId as STS — the key itself is the problem.');
  } else if (/AccessDenied/.test(body)) {
    console.log('  → SECRET IS RIGHT, but this key lacks SES permission (attach SES sending policy).');
  } else if (/SignatureDoesNotMatch/.test(body)) {
    console.log('  → SECRET IS WRONG for this key id.');
  }
} catch (err) {
  console.log('  network error:', err.message);
}
