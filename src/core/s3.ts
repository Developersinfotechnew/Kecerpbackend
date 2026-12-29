import { readFile } from 'node:fs/promises';
import { createHmac, createHash } from 'node:crypto';

import { env } from '../config/env.js';
import { logger } from './logger/index.js';

/**
 * S3 object storage for uploads, hand-rolled SigV4 — zero new dependencies.
 *
 * The project's policy is a minimal dependency tree (no multer, no aws-sdk;
 * the multipart parser is the same story). Node 22 ships a global fetch and
 * crypto, so a SigV4 signer plus a presign helper is all S3 needs.
 *
 * Why presigned links instead of a proxy endpoint: the app already stores
 * only a small descriptor + URL on each record. A presigned GET URL is a
 * complete, self-authorising download link — no per-download round trip
 * through the backend, and it keeps working across App Runner rebuilds and
 * scale events (unlike files on the container's local disk, which App
 * Runner mounts read-only).
 *
 * Credentials resolve in order: static env keys (local dev), the ECS task
 * role, then App Runner's container-credentials provider. App Runner injects
 * AWS_CONTAINER_CREDENTIALS_FULL_URI for the service's IAM role, so no static
 * keys are ever needed on AWS.
 */

interface AwsCreds {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  /** Epoch ms. Infinity for static keys. */
  expiresAt: number;
}

let cached: { creds: AwsCreds; at: number } | null = null;

function envName(name: string): string {
  return (process.env[name] ?? '').trim();
}

async function fetchProviderCreds(): Promise<AwsCreds | null> {
  // ECS / Fargate task-role provider: a relative URI on the task metadata host.
  const relativeUri = envName('AWS_CONTAINER_CREDENTIALS_RELATIVE_URI');
  if (relativeUri) {
    const host = envName('AWS_CONTAINER_CREDENTIALS_HOST') || '169.25.170.23';
    try {
      const res = await fetch(`http://${host}${relativeUri}`);
      if (!res.ok) return null;
      const body = (await res.json()) as {
        AccessKeyId?: string; SecretAccessKey?: string; Token?: string; Expiration?: string;
      };
      if (!body.AccessKeyId || !body.SecretAccessKey) return null;
      return {
        accessKeyId: body.AccessKeyId,
        secretAccessKey: body.SecretAccessKey,
        sessionToken: body.Token,
        expiresAt: body.Expiration ? Date.parse(body.Expiration) : Infinity,
      };
    } catch (err) {
      logger.warn({ err: String(err) }, 'task-role credential fetch failed');
      return null;
    }
  }

  // App Runner / ECS: the full-URI credentials provider.
  const fullUri = envName('AWS_CONTAINER_CREDENTIALS_FULL_URI');
  if (fullUri) {
    const headers: Record<string, string> = {};
    const roleArn = envName('AWS_CONTAINER_ROLE_ARN') || envName('AWS_ROLE_ARN');
    if (roleArn) headers['x-aws-role-session-name'] = roleArn.split('/').pop() ?? roleArn;
    try {
      const res = await fetch(fullUri, { headers, signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        accessKeyId?: string; secretAccessKey?: string; token?: string; expiration?: string;
      };
      if (!body.accessKeyId || !body.secretAccessKey) return null;
      return {
        accessKeyId: body.accessKeyId,
        secretAccessKey: body.secretAccessKey,
        sessionToken: body.token,
        expiresAt: body.expiration ? Date.parse(body.expiration) : Infinity,
      };
    } catch (err) {
      logger.warn({ err: String(err) }, 'full-URI credential fetch failed');
      return null;
    }
  }

  // EC2 instance profile (IMDSv2): the role attached to the instance hands
  // out credentials on 169.254.169.254. On a non-EC2 host the metadata
  // service is unreachable and this fails fast (5s timeout), returning null.
  if (!envName('AWS_EC2_METADATA_DISABLED')) {
    try {
      const base = 'http://169.254.169.254';
      const tokenRes = await fetch(`${base}/latest/api/token`, {
        method: 'PUT',
        headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '300' },
        signal: AbortSignal.timeout(5000),
      });
      if (!tokenRes.ok) return null;
      const token = (await tokenRes.text()).trim();

      const rolesRes = await fetch(
        `${base}/latest/meta-data/iam/security-credentials/`,
        { headers: { 'x-aws-ec2-metadata-token': token }, signal: AbortSignal.timeout(5000) },
      );
      if (!rolesRes.ok) return null;
      const role = (await rolesRes.text()).trim().split('\n')[0];
      if (!role) return null;

      const credsRes = await fetch(
        `${base}/latest/meta-data/iam/security-credentials/${role}`,
        { headers: { 'x-aws-ec2-metadata-token': token }, signal: AbortSignal.timeout(5000) },
      );
      if (!credsRes.ok) return null;
      const body = (await credsRes.json()) as {
        Code?: string; AccessKeyId?: string; SecretAccessKey?: string; Token?: string; Expiration?: string;
      };
      if (body.Code !== 'Success' || !body.AccessKeyId || !body.SecretAccessKey) return null;
      return {
        accessKeyId: body.AccessKeyId,
        secretAccessKey: body.SecretAccessKey,
        sessionToken: body.Token,
        // EC2 role grants rotate every ~6h; Date.parse guards the format.
        expiresAt: body.Expiration ? (Number.isNaN(Date.parse(body.Expiration)) ? Infinity : Date.parse(body.Expiration)) : Infinity,
      };
    } catch {
      return null; // not an EC2 with a role: fall through to the no-creds error
    }
  }

  return null;
}

/**
 * Resolves the credentials the S3 calls sign with. Re-resolves a few minutes
 * before the provider's grant expires; static keys are valid forever.
 */
async function resolveCreds(): Promise<AwsCreds> {
  const staticKey = env.s3.accessKeyId;
  const staticSecret = env.s3.secretAccessKey;
  if (staticKey && staticSecret) {
    return { accessKeyId: staticKey, secretAccessKey: staticSecret, expiresAt: Infinity };
  }

  if (cached && Date.now() < cached.creds.expiresAt - 5 * 60_000) {
    return cached.creds;
  }
  const provider = await fetchProviderCreds();
  if (!provider) {
    throw new Error(
      'No S3 credentials: set S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY, or run with an '
        + 'IAM role / task role (App Runner injects AWS_CONTAINER_CREDENTIALS_FULL_URI).',
    );
  }
  cached = { creds: provider, at: Date.now() };
  return provider;
}

// ---------------------------------------------------------------------------
// SigV4
// ---------------------------------------------------------------------------

function hmac(key: string | Buffer, msg: string): Buffer {
  return createHmac('sha256', key).update(msg, 'utf8').digest();
}

function sha256Hex(msg: string): string {
  return createHash('sha256').update(msg, 'utf8').digest('hex');
}

function signingKey(creds: AwsCreds, date: Date, region: string, service: string): Buffer {
  // SigV4 date stamp: 20261229 (no dashes).
  const d = date.toISOString().slice(0, 10).replace(/-/g, '');
  const kDate = hmac(`AWS4${creds.secretAccessKey}`, d);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function isoStamp(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/** Encodes one S3 object key (unreserved chars stay, the rest %XX). */
function encodePath(key: string): string {
  return key
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(/[!'()*]/g, (c) =>
        `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join('/');
}

interface SignOpts {
  method: 'GET' | 'PUT';
  /** Object key. */
  key: string;
  /** Extra headers to sign (lowercase keys). */
  headers?: Record<string, string>;
  /** Presign mode: seconds the link stays valid. Omit for a signed request. */
  expiresIn?: number;
  /**
   * Hex SHA-256 of the request payload, sent (and signed) as the
   * `x-amz-content-sha256` header — S3 rejects a SigV4 request without it.
   * Omit for GETs; the literal 'UNSIGNED-PAYLOAD' is used when absent.
   */
  payloadHash?: string;
}

/**
 * Signs an S3 request (SigV4). With `expiresIn` the signature rides the query
 * string (a presigned URL); without it, in the Authorization header.
 */
async function sign(creds: AwsCreds, opts: SignOpts): Promise<{ url: string; headers: Record<string, string> }> {
  const region = env.s3.region;
  const bucket = env.s3.bucket;
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const date = new Date();
  const amzDate = isoStamp(date);
  const dateStamp = date.toISOString().slice(0, 10).replace(/-/g, '');
  // Canonical URI is the request path — virtual-hosted style, so "/<key>".
  // The leading slash is mandatory in the canonical request; without it S3
  // computes a different canonical-request hash and rejects with
  // SignatureDoesNotMatch even when every other component is right. The URL
  // itself keeps its own slash after the host.
  const canonicalUri = `/${encodePath(opts.key)}`;

  const payloadHash = opts.payloadHash ?? 'UNSIGNED-PAYLOAD';
  const headers: Record<string, string> = {
    host,
    'x-amz-date': amzDate,
    // S3 rejects a SigV4 request missing this header; the PUT caller passes
    // the payload's real SHA-256 (SignOpts.payloadHash), so it is signed and
    // actually sent.
    'x-amz-content-sha256': payloadHash,
  };
  if (creds.sessionToken) headers['x-amz-security-token'] = creds.sessionToken;
  // Caller-supplied headers join the signed set. They are returned in the
  // headers record the caller fetches with, so every signed header is sent.
  for (const [k, v] of Object.entries(opts.headers ?? {})) headers[k.toLowerCase()] = v;

  const signedHeaderKeys = Object.keys(headers).sort();
  const canonicalHeaders = signedHeaderKeys.map((k) => `${k}:${headers[k]?.trim() ?? ''}\n`).join('');
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  if (opts.expiresIn !== undefined) {
    // Presigned GET: the browser sends no custom headers — only host. Signing
    // x-amz-date here would 403, because the browser never sends that header.
    // The token still travels as the X-Amz-Security-QUERY param.
    const presignHeaders: Record<string, string> = {
      host,
    };
    const presignKeys = Object.keys(presignHeaders).sort();
    const presignCanonical = presignKeys.map((k) => `${k}:${presignHeaders[k]?.trim() ?? ''}\n`).join('');

    const q: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${creds.accessKeyId}/${credentialScope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(opts.expiresIn),
      'X-Amz-SignedHeaders': presignKeys.join(';'),
    };
    if (creds.sessionToken) q['X-Amz-Security-Token'] = creds.sessionToken;

    const canonicalQuery = Object.entries(q)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .sort()
      .join('&');
    // Presigned GET carries no x-amz-content-sha256 header (a browser cannot set
    // it), so S3 verifies the canonical-request payload field with the literal
    // 'UNSIGNED-PAYLOAD' — not the empty-string hash that body-carrying
    // requests sign with. S3's SignatureDoesNotMatch debug XML prints exactly
    // this field, so it must match S3's, byte for byte.
    const presignPayload = 'UNSIGNED-PAYLOAD';
    const canonicalRequest = ['GET', canonicalUri, canonicalQuery, presignCanonical, presignKeys.join(';'), presignPayload].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
    q['X-Amz-Signature'] = hmac(signingKey(creds, date, region, 's3'), stringToSign).toString('hex');

    const query = Object.entries(q)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    return { url: `https://${bucket}.s3.${region}.amazonaws.com/${encodePath(opts.key)}?${query}`, headers: {} };
  }

  // Normal signed request: sign the actual headers. For the PUT the payload
  // hash is the real SHA-256 of the body, so S3 verifies integrity end to
  // end; requests with no body sign the empty-string hash.
  // The canonical request's signed-headers line and the Authorization header's
  // SignedHeaders component are SEMICOLON-separated; S3 splits the
  // Authorization value on commas into exactly three components, so commas in
  // the header list would make the header itself unparseable.
  const canonicalRequest = [opts.method, canonicalUri, '', canonicalHeaders, signedHeaderKeys.join(';'), payloadHash].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const signature = hmac(signingKey(creds, date, region, 's3'), stringToSign).toString('hex');
  // SigV4: algorithm, then the three components comma-separated. Plain spaces
  // here would glue SignedHeaders into Credential's value and S3 rejects it.
  headers['authorization'] =
    `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${credentialScope}, `
    + `SignedHeaders=${signedHeaderKeys.join(';')}, Signature=${signature}`;
  return { url: `https://${bucket}.s3.${region}.amazonaws.com/${encodePath(opts.key)}`, headers };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Parses env-style durations ("7d", "24h", "30m", "90s") to seconds. */
export function ttlToSeconds(ttl: string): number {
  const m = /^(\d+)([dhms])?$/.exec(ttl.trim());
  if (!m) return 60 * 60;
  const n = Number(m[1]);
  switch (m[2]) {
    case 'h': return n * 3600;
    case 'm': return n * 60;
    case 's': return n;
    case 'd':
    default: return n * 86_400;
  }
}

export function s3Enabled(): boolean {
  return env.s3.bucket !== '';
}

function objectKey(): string {
  const rand = Array.from({ length: 24 }, () =>
    Math.floor(Math.random() * 16).toString(16),
  ).join('');
  return `${env.s3.keyPrefix}/${Date.now()}-${rand}`;
}

/**
 * Puts a local temp file to S3 and returns the object key it was stored under.
 * `Content-Disposition: inline` and the real Content-Type are set as object
 * metadata at upload time, so a later presigned GET renders images/PDFs in the
 * browser rather than downloading.
 */
export async function uploadObject(
  localPath: string,
  mimetype: string,
): Promise<string> {
  if (!s3Enabled()) throw new Error('S3 is not configured (S3_BUCKET is empty)');
  const creds = await resolveCreds();
  const key = objectKey();

  // Read the whole staged file into memory (uploads are capped by
  // UPLOAD_MAX_BYTES, 100MB by default), then send a fixed-length body with a
  // matching Content-Length header. A chunked stream body from undici has no
  // Content-Length, which breaks SigV4 verification for a signed length; a
  // fixed-length Buffer never does.
  const bytes = await readFile(localPath);
  // Hash the exact bytes sent (the fixed-length Buffer body) so the signed
  // x-amz-content-sha256 matches the wire payload; content-length is not
  // signed — undici sets it from the Buffer.
  const contentSha256 = createHash('sha256').update(bytes).digest('hex');
  const signed = await sign(creds, {
    method: 'PUT',
    key,
    payloadHash: contentSha256,
    headers: {
      'content-type': mimetype || 'application/octet-stream',
      'content-disposition': 'inline',
    },
  });

  const put = await fetch(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: bytes,
  });
  if (!put.ok) {
    const detail = await put.text().catch(() => '');
    await put.body?.cancel().catch(() => undefined);
    logger.error(
      { key, status: put.status, detail, auth: signed.headers.authorization ?? '' },
      'S3 PUT rejected',
    );
    throw new Error(`S3 PUT failed: ${put.status}`);
  }

  logger.info({ key, bytes: bytes.length }, 'upload stored in S3');
  return key;
}

/**
 * A presigned GET link for an S3 object, valid for `ttlSeconds`. The caller
 * (the download endpoint) redirects the browser to it, so the download never
 * round-trips through the backend and outlives a backend rebuild.
 */
export async function presignedGet(key: string, ttlSeconds?: number): Promise<string> {
  if (!s3Enabled()) throw new Error('S3 is not configured (S3_BUCKET is empty)');
  const creds = await resolveCreds();
  // SigV4 presigned links are valid for at most 7 days; clamping keeps a long
  // UPLOAD_TOKEN_TTL from producing links S3 would reject.
  const ttl = Math.min(ttlSeconds ?? ttlToSeconds(env.uploadTokenTtl), 7 * 86_400);
  const { url } = await sign(creds, {
    method: 'GET',
    key,
    expiresIn: ttl,
  });
  return url;
}
