import { existsSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';

import { env } from '../../config/env.js';
import { errors } from '../../core/errors/index.js';
import { logger } from '../../core/logger/index.js';
import { humanSize, saveMultipartFile } from '../../core/multipart.js';

/**
 * Document upload and download.
 *
 * Files live on the filesystem, not in Mongo. Mongo keeps only a small
 * descriptor on the record's `file` field; the bytes sit outside the database.
 * Megabytes inside Mongo would slow every register read, and a file share
 * already has a backup story the database does not.
 *
 * Downloads are not a static mount. A mount means anyone who guesses a
 * filename reads a drawing, and the access token is memory-only so it cannot
 * ride in a link. Instead an upload returns a short-lived signed token that
 * authorises exactly one file: no authentication middleware, but no anonymous
 * read either.
 */

interface DownloadPayload {
  /** Relative path of the file inside the upload directory. */
  rel: string;
}

/**
 * Metadata that rides alongside a file on disk.
 *
 * The parser hands back a MIME type, but a later download cannot recover it
 * from the bytes alone without re-sniffing. A sidecar avoids that and keeps the
 * record descriptor the single source of truth for name and size.
 */
interface FileSidecar {
  mimetype: string;
}

function maxBytes(): number {
  return env.uploadMaxBytes;
}

/** Absolute, canonicalised upload directory. */
function uploadRoot(): string {
  return path.resolve(env.uploadDir);
}

function sidecarPath(fileAbs: string): string {
  return `${fileAbs}.meta.json`;
}

/**
 * Resolves a stored relative path back to a real file path and refuses anything
 * that escapes the upload root.
 *
 * The value comes from our own write, so it is normally safe. It is still
 * user-influenced at some distance, and a `..` segment would let a later bug
 * read anything the server can see. The check is cheap, so keep it.
 */
function resolveInsideRoot(rel: string): string {
  const full = path.resolve(uploadRoot(), rel);
  const relFromRoot = path.relative(uploadRoot(), full);

  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw errors.notFound('File not found');
  }

  return full;
}

/**
 * POST /api/uploads?perm=<module>:create
 *
 * Receives one file, saves it, and returns a descriptor plus a download URL.
 * The record is created separately through the normal create endpoint, which
 * keeps upload out of the record transaction.
 */
export async function uploadController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) throw errors.unauthenticated();

  // Uploads are not module-agnostic: a file belongs to a register, and that
  // register's module decides who may add it. ?perm=dms:create reuses the
  // permission the caller already needs to create a row in that register.
  const perm = typeof req.query.perm === 'string' ? req.query.perm.trim() : '';
  if (!perm) throw errors.validation('A perm query parameter is required');
  if (!user.permissions.includes(perm)) {
    throw errors.forbidden(`Missing permission: ${perm}`);
  }

  // Rejecting on the declared length is a fast fail. The parser enforces the
  // same limit while streaming, which is the check that actually holds.
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > maxBytes()) {
    throw errors.validation(`File is too large. Maximum is ${humanSize(maxBytes())}`);
  }

  const root = uploadRoot();
  try {
    await mkdir(root, { recursive: true });
  } catch (err) {
    // A non-writable upload dir (App Runner runs the container as a non-root
    // user, so the root-owned default /app/uploads rejects mkdir with EACCES)
    // would otherwise surface as the opaque "Something went wrong". Log the
    // real errno server side and hand the client an actionable message.
    logger.error({ err, root }, 'upload directory not writable');
    throw errors.internal(
      'Uploads are not writable on this server. Check UPLOAD_DIR and that the running user can create that folder.',
    );
  }

  let saved;
  try {
    saved = await saveMultipartFile(req, req.headers['content-type'], root);
  } catch (err) {
    logger.error({ err }, 'upload parse failed');
    throw errors.validation('Upload could not be read');
  }

  if (!saved) {
    throw errors.validation('No file received. Send a multipart body with a filename.');
  }

  if (saved.size === 0) {
    await rm(saved.path, { force: true }).catch(() => undefined);
    throw errors.validation('The uploaded file is empty');
  }

  if (saved.size > maxBytes()) {
    await rm(saved.path, { force: true }).catch(() => undefined);
    throw errors.validation(`File is too large. Maximum is ${humanSize(maxBytes())}`);
  }

  await writeFile(
    sidecarPath(saved.path),
    JSON.stringify({ mimetype: saved.mimetype } satisfies FileSidecar),
    'utf8',
  ).catch((err: unknown) => logger.warn({ err }, 'sidecar write failed'));

  const rel = path.relative(root, saved.path);
  const token = jwt.sign(
    { rel } satisfies DownloadPayload,
    env.jwt.accessSecret,
    {
      expiresIn: env.uploadTokenTtl,
      issuer: 'kec-erp',
      audience: 'kec-erp-upload',
    } as jwt.SignOptions,
  );

  logger.info(
    {
      actor: user.id,
      module: perm.split(':')[0],
      bytes: saved.size,
      name: saved.originalName,
    },
    'file uploaded',
  );

  res.status(201).json({
    ok: true,
    data: {
      url: `/api/uploads/download?token=${encodeURIComponent(token)}`,
      name: saved.originalName,
      size: saved.size,
      mimetype: saved.mimetype,
    },
  });
}

/**
 * GET /api/uploads/download?token=...
 *
 * Streams the file a signed token names. The token is the credential, so there
 * is no authenticate middleware here.
 */
export async function downloadController(req: Request, res: Response): Promise<void> {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!token) throw errors.unauthenticated();

  let rel: string;
  try {
    const decoded = jwt.verify(token, env.jwt.accessSecret, {
      issuer: 'kec-erp',
      audience: 'kec-erp-upload',
    });
    rel = (decoded as DownloadPayload).rel ?? '';
  } catch {
    throw errors.forbidden('Download link expired or is invalid');
  }

  if (!rel) throw errors.forbidden('Download link expired or is invalid');

  const fullPath = resolveInsideRoot(rel);
  if (!existsSync(fullPath)) throw errors.notFound('File not found');

  const info = await stat(fullPath);
  if (!info.isFile()) throw errors.notFound('File not found');

  // A missing or malformed sidecar falls back to octet-stream, which the
  // browser always downloads rather than rendering.
  let mimetype = 'application/octet-stream';
  try {
    const side = (await readFile(sidecarPath(fullPath), 'utf8')) as string;
    const parsed = JSON.parse(side) as FileSidecar;
    if (typeof parsed.mimetype === 'string' && parsed.mimetype) mimetype = parsed.mimetype;
  } catch {
    // Fall through to the default.
  }

  // inline so a PDF or image opens rather than saving. Sniffing is off: a wrong
  // Content-Type must not become a page that executes. The stored filename is a
  // generated token, so there is no extension for the browser to trust anyway.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', mimetype);
  res.setHeader('Content-Length', String(info.size));
  res.setHeader('Content-Disposition', 'inline');

  // pipe, not res.end(stream). end() would attempt to write the stream object
  // as a chunk and throw ERR_INVALID_ARG_TYPE, surfacing as a 500 with a
  // truncated body. pipe also ties the read stream's lifetime to the response,
  // so a client that aborts mid-download stops the read instead of leaving a
  // stream open on an idle keep-alive connection.
  const stream = createReadStream(fullPath);
  stream.on('error', () => {
    if (!res.headersSent) throw errors.notFound('File not found');
    res.destroy();
  });
  stream.pipe(res);
}
