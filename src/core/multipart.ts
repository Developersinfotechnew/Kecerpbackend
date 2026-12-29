import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

/**
 * Streams a multipart/form-data body to disk and returns the saved file.
 *
 * Node ships no multipart parser. Multer is not part of this project's package
 * policy. formidable is present as a transitive dependency and does parse
 * correctly, but it deletes the temporary file when the response finishes
 * unless the caller remembers to keep it, and its types would need adding.
 * The parser below owns its own output path end to end, so nothing depends on
 * a library's cleanup contract.
 *
 * It streams. Bytes are appended as they arrive and never held whole, which is
 * what keeps a 200MB drawing from taking the process down.
 *
 * Callers send the file as the only part. Field parts are not supported, which
 * keeps this about as small as multipart gets.
 *
 * The file is written under a generated name, not the client's. Writing under
 * the client's name is how an uploader reaches an arbitrary path.
 */
export interface SavedFile {
  /** Full path on disk. */
  path: string;
  /** The name the uploader had for it. */
  originalName: string;
  /** Bytes written. */
  size: number;
  /** MIME type from the request, or empty if the client sent none. */
  mimetype: string;
}

/** Guard against a body that claims to be headers forever. */
const MAX_HEADER_BYTES = 64 * 1024;

/** Finds a string inside a byte view, or -1. Multipart is ASCII on the wire. */
function findBytes(haystack: Uint8Array, needle: string): number {
  const pattern = [...needle].map((c) => c.charCodeAt(0));
  for (let i = 0; i <= haystack.length - pattern.length; i += 1) {
    let hit = true;
    for (let j = 0; j < pattern.length; j += 1) {
      if (haystack[i + j] !== pattern[j]) {
        hit = false;
        break;
      }
    }
    if (hit) return i;
  }
  return -1;
}

/** Concatenates two byte views into a fresh buffer. */
function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Copies a slice so nothing pins the original view. */
function take(source: Uint8Array, start: number, end: number): Uint8Array {
  return new Uint8Array(source.subarray(start, end));
}

export async function saveMultipartFile(
  body: Readable,
  contentType: string | undefined,
  destDir: string,
): Promise<SavedFile | null> {
  const b = boundaryOf(contentType);
  if (!b) return null;

  await mkdir(destDir, { recursive: true });
  const outPath = path.join(destDir, randomUUID().replace(/-/g, ''));

  // Closes the part. The final boundary `--boundary--` matches too, as a prefix.
  const close = `\r\n--${b}`;
  const keepBack = close.length;

  let stage: 'preamble' | 'headers' | 'body' = 'preamble';
  // Uint8Array, not Buffer, so concatenated views stay assignable.
  let headerBuf: Uint8Array = Buffer.alloc(0);
  let carry: Uint8Array = Buffer.alloc(0);
  let isFile = false;
  let originalName = '';
  let mimetype = '';
  let size = 0;
  let finished = false;

  const write = async (bytes: Uint8Array): Promise<void> => {
    if (bytes.length === 0) return;
    await appendFile(outPath, Buffer.from(bytes));
    size += bytes.length;
  };

  const scanBody = async (buf: Uint8Array): Promise<void> => {
    const all = carry.length ? join(carry, buf) : buf;
    carry = Buffer.alloc(0);

    const idx = findBytes(all, close);
    if (idx !== -1) {
      await write(take(all, 0, idx));
      finished = true;
      return;
    }

    // No closing boundary yet. Flush everything but the last keepBack bytes,
    // held so a boundary split across two chunks is still found.
    const flushEnd = Math.max(0, all.length - keepBack);
    await write(take(all, 0, flushEnd));
    carry = take(all, flushEnd, all.length);
  };

  for await (const chunk of body) {
    if (finished) break;
    let pending: Uint8Array = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

    if (stage === 'preamble') {
      pending = carry.length ? join(carry, pending) : pending;
      carry = Buffer.alloc(0);
      const nl = findBytes(pending, '\r\n');
      if (nl === -1) continue;
      // The first CRLF closes the `--boundary` line; the rest of this chunk is
      // the start of the part's header block. Seed the header buffer with it
      // and clear `pending` before falling through — the header stage must not
      // append the raw chunk a second time. That duplication was injecting
      // the multipart envelope plus the first body bytes into the stored
      // file, corrupting the top of every upload.
      headerBuf = take(pending, nl + 2, pending.length);
      pending = Buffer.alloc(0);
      stage = 'headers';
    }

    if (stage === 'headers') {
      headerBuf = pending.length ? join(headerBuf, pending) : headerBuf;
      const blank = findBytes(headerBuf, '\r\n\r\n');
      if (blank === -1) {
        if (headerBuf.length > MAX_HEADER_BYTES) throw new Error('multipart header too large');
        continue;
      }
      const { filename, type } = parseHeaders(Buffer.from(take(headerBuf, 0, blank)).toString());
      // Bytes after the blank line are file content, not headers.
      const afterHeader = take(headerBuf, blank + 4, headerBuf.length);
      headerBuf = Buffer.alloc(0);
      originalName = filename ?? '';
      mimetype = type ?? '';
      isFile = filename !== undefined;
      stage = 'body';
      if (afterHeader.length) await scanBody(afterHeader);
      continue;
    }

    await scanBody(pending);
  }

  if (!isFile || !originalName) {
    await rm(outPath, { force: true }).catch(() => undefined);
    return null;
  }

  return { path: outPath, originalName, size, mimetype };
}

/** Reads the header block of one part, up to the first blank line. */
function parseHeaders(text: string): { filename?: string; type?: string } {
  let filename: string | undefined;
  let type: string | undefined;

  for (const line of text.split('\r\n')) {
    const sep = line.indexOf(':');
    if (sep === -1) continue;
    const key = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();

    if (key === 'content-disposition') {
      const match = /filename="([^"]*)"/.exec(value);
      filename = match?.[1];
    } else if (key === 'content-type') {
      type = value.split(';')[0]?.trim();
    }
  }

  return {
    ...(filename !== undefined ? { filename } : {}),
    ...(type !== undefined ? { type } : {}),
  };
}

/** Extracts the multipart boundary from a Content-Type header. */
function boundaryOf(contentType: string | undefined): string | null {
  if (!contentType) return null;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const raw = match?.[1] ?? match?.[2];
  return raw && raw.trim() ? raw.trim() : null;
}

/**
 * Human file size, the way the documents register already stores it.
 * "1.4 MB" reads better than "1386400" in a table.
 */
export function humanSize(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
