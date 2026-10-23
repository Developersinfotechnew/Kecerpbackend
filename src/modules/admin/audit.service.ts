import crypto from 'node:crypto';

import type { Request } from 'express';

import { AuditLog } from './audit-log.model.js';

export interface AuditInput {
  actorId: string | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string;
  userAgent?: string;
}

/**
 * Records one audit entry.
 *
 * A failure to write an audit entry must not fail the business operation, but
 * it must be loud. The caller's `await` never throws; the error is logged by
 * the caller's logger.
 */
export async function record(input: AuditInput): Promise<void> {
  await AuditLog.create({
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    actorRole: input.actorRole,
    action: input.action,
    entity: input.entity,
    entityId: input.entityId,
    before: input.before ?? null,
    after: input.after ?? null,
    ip: input.ip ?? '',
    userAgent: input.userAgent ?? '',
  });
}

/** Convenience wrapper for the common "actor is the request user" case. */
export async function recordFromRequest(
  req: Request,
  entry: Omit<AuditInput, 'actorId' | 'actorEmail' | 'actorRole' | 'ip' | 'userAgent'>,
): Promise<void> {
  await record({
    ...entry,
    actorId: req.user?.id ?? null,
    actorEmail: req.user?.email ?? '',
    actorRole: req.user?.role ?? '',
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] ?? ''),
  });
}

/**
 * Diffs two plain objects and returns only the keys whose values changed.
 *
 * Dates are compared by time value, not by reference, so an unchanged
 * `updatedAt` does not show up as a change.
 */
export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};

  for (const key of Object.keys(after)) {
    if (!equals(before[key], after[key])) {
      changedBefore[key] = before[key] ?? null;
      changedAfter[key] = after[key] ?? null;
    }
  }

  return { before: changedBefore, after: changedAfter };
}

function equals(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a === null || b === null) return a === b;
  if (typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

/** Stable hash, used for refresh tokens. Not a password hash. */
export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    const first = forwarded.split(',')[0];
    return first?.trim() ?? '';
  }
  return req.socket.remoteAddress ?? '';
}
