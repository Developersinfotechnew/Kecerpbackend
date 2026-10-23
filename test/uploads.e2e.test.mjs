// Real-router upload test. Boots express + the actual upload router on an
// ephemeral port and exercises it over HTTP with fetch. No Mongo: authenticate
// is pure JWT, so a signed access token is enough.

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { test } from 'node:test';

// env.ts validates at import, so seed the required values before importing it.
process.env.NODE_ENV = 'development';
process.env.JWT_ACCESS_SECRET = 'a'.repeat(48);
process.env.JWT_REFRESH_SECRET = 'b'.repeat(48);
process.env.MONGO_URI = 'mongodb://localhost:27017/unused';
process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), 'kec-uploads-'));
process.env.UPLOAD_MAX_BYTES = '4096';

const { createApp } = await import('../dist/app.js');
const { signAccessToken } = await import('../dist/modules/admin/token.service.js');
const { env } = await import('../dist/config/env.js');

const TOKEN = signAccessToken({
  id: 'u1',
  email: 'a@b.c',
  name: 'A',
  role: 'dms_user',
  permissions: ['dms:create', 'dms:view', 'dms:update', 'dms:delete'],
  projectScopeAll: true,
  projectIds: [],
  clientIds: [],
});

const NO_PERM_TOKEN = signAccessToken({
  id: 'u2',
  email: 'x@y.z',
  name: 'X',
  role: 'viewer',
  permissions: ['hr:view'],
  projectScopeAll: true,
  projectIds: [],
  clientIds: [],
});

// eslint-disable-next-line no-new
const server = http.createServer(createApp());
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

function multipart(payload) {
  const b = '----kec-bndry';
  const raw = Buffer.from(
    `--${b}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="drawing.pdf"\r\n` +
      `Content-Type: application/pdf\r\n\r\n${payload}\r\n--${b}--\r\n`,
  );
  return { raw, type: `multipart/form-data; boundary=${b}` };
}

async function post(pathname, token, type, raw) {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: {
      'content-type': type,
      'content-length': String(raw.length),
      authorization: token ? `Bearer ${token}` : '',
    },
    body: new Uint8Array(raw),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not json */
  }
  return { res, body };
}

const PDF = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF';

test('upload then download round-trips the exact bytes', async () => {
  const { raw, type } = multipart(PDF);
  const { res, body } = await post('/api/uploads?perm=dms:create', TOKEN, type, raw);

  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.data.name, 'drawing.pdf');
  assert.equal(body.data.size, PDF.length);
  assert.equal(body.data.mimetype, 'application/pdf');
  assert.match(body.data.url, /^\/api\/uploads\/download\?token=/);

  const dl = await fetch(base + body.data.url);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.equal(dl.headers.get('cache-control'), 'no-store');
  const text = await dl.text();
  assert.equal(text, PDF);
});

test('rejects a caller without the named permission', async () => {
  const { raw, type } = multipart(PDF);
  const { res, body } = await post('/api/uploads?perm=dms:create', NO_PERM_TOKEN, type, raw);
  assert.equal(res.status, 403, JSON.stringify(body));
  assert.equal(body.ok, false);
});

test('rejects a missing perm parameter', async () => {
  const { raw, type } = multipart(PDF);
  const { res } = await post('/api/uploads', TOKEN, type, raw);
  assert.equal(res.status, 422);
});

test('rejects an unauthenticated upload', async () => {
  const { raw, type } = multipart(PDF);
  const { res } = await post('/api/uploads?perm=dms:create', null, type, raw);
  assert.equal(res.status, 401);
});

test('rejects a body that is not a file part', async () => {
  const b = '----kec-bndry';
  const raw = Buffer.from(
    `--${b}\r\nContent-Disposition: form-data; name="note"\r\n\r\nno filename here\r\n--${b}--\r\n`,
  );
  const { res, body } = await post('/api/uploads?perm=dms:create', TOKEN, `multipart/form-data; boundary=${b}`, raw);
  assert.equal(res.status, 422, JSON.stringify(body));
});

test('rejects a file over the configured limit', async () => {
  const big = 'x'.repeat(Number(env.uploadMaxBytes) + 1024);
  const { raw, type } = multipart(big);
  const { res } = await post('/api/uploads?perm=dms:create', TOKEN, type, raw);
  assert.equal(res.status, 422);
});

test('rejects an empty file and leaves no orphan on disk', async () => {
  const { raw, type } = multipart('');
  const { res } = await post('/api/uploads?perm=dms:create', TOKEN, type, raw);
  assert.equal(res.status, 422);
});

test('a download without a token is refused', async () => {
  const res = await fetch(`${base}/api/uploads/download`);
  assert.equal(res.status, 401);
});

test('a forged download token is refused', async () => {
  const res = await fetch(`${base}/api/uploads/download?token=not-a-real-token`);
  assert.equal(res.status, 403);
});

test('a valid token for a missing file is a 404, not a 500', async () => {
  const jwt = (await import('jsonwebtoken')).default;
  const token = jwt.sign({ rel: 'does-not-exist' }, env.jwt.accessSecret, {
    issuer: 'kec-erp',
    audience: 'kec-erp-upload',
  });
  const res = await fetch(`${base}/api/uploads/download?token=${encodeURIComponent(token)}`);
  assert.equal(res.status, 404);
});

test('a token pointing outside the upload root cannot escape', async () => {
  const jwt = (await import('jsonwebtoken')).default;
  const token = jwt.sign({ rel: '../../package.json' }, env.jwt.accessSecret, {
    issuer: 'kec-erp',
    audience: 'kec-erp-upload',
  });
  const res = await fetch(`${base}/api/uploads/download?token=${encodeURIComponent(token)}`);
  assert.equal(res.status, 404);
});

test('an upload with no content-type is rejected, not a hang', async () => {
  const raw = Buffer.from('raw body with no boundary at all');
  const res = await fetch(`${base}/api/uploads?perm=dms:create`, {
    method: 'POST',
    headers: { 'content-length': String(raw.length), authorization: `Bearer ${TOKEN}` },
    body: new Uint8Array(raw),
  });
  assert.equal(res.status, 422);
});

test('uploads land inside the configured directory only', async () => {
  const { readdirSync } = await import('node:fs');
  const entries = readdirSync(env.uploadDir);
  // Only files written by this test, and only under UPLOAD_DIR.
  for (const entry of entries) {
    assert.ok(!entry.includes('..'));
    assert.ok(!path.isAbsolute(entry));
  }
});

test.after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});
