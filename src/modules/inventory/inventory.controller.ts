import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { scopeProjects } from '../admin/authz.middleware.js';
import type {
  Actor,
  CreateIssueInput,
  CreateSpareInput,
  IssueLineInput,
  ListIssuesOptions,
  ListSparesOptions,
  UpdateIssueInput,
  UpdateSpareInput,
} from './inventory.service.js';
import {
  adjustSpare,
  createIssue,
  createSpare,
  getSpare,
  getIssue,
  listIssues,
  listSpares,
  markIssued,
  markReturned,
  updateIssue,
  updateSpare,
} from './inventory.service.js';
import type { IssueStatus } from './issue.model.js';

/**
 * Inventory controllers: spares and issues.
 *
 * Thin controllers following the finance pattern. Spares live at the company
 * level (the store is not project-scoped), so they are not filtered by the
 * caller's projects. Issues are project-scoped when a project is set, and the
 * two state actions — `markIssued` and `markReturned` — gate on `spares:*.
 */

function actorOf(req: Request): Actor {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  return { id: user.id, email: user.email, name: user.name };
}

function readScope(req: Request) {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  return scopeProjects(user);
}

function param(req: Request, name: string): string {
  const raw = req.params[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) throw errors.validation(`A ${name} is required`);
  return value;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'string') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Issue lines: resolve spare ids, quantities and rates from a raw body. */
function toIssueLines(raw: unknown): IssueLineInput[] {
  if (!Array.isArray(raw)) throw errors.validation('lines must be an array');
  return raw.map((entry) => {
    const l = entry as Record<string, unknown>;
    return {
      spareId: String(l.spareId ?? ''),
      requestedQty: Number(l.requestedQty ?? 0),
      issuedQty: l.issuedQty !== undefined ? Number(l.issuedQty) : undefined,
      rate: l.rate !== undefined ? Number(l.rate) : undefined,
    };
  });
}

// ---------------------------------------------------------------------------
// Spares
// ---------------------------------------------------------------------------

export async function listSparesController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListSparesOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    category: typeof req.query.category === 'string' ? req.query.category : undefined,
    lowStock:
      req.query.lowStock === 'true' || req.query.lowStock === '1'
        ? true
        : undefined,
  };

  const result = await listSpares(scope, options);
  res.json({ ok: true, data: result });
}

export async function getSpareController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const spare = await getSpare(param(req, 'id'), scope);
  res.json({ ok: true, data: spare });
}

export async function createSpareController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateSpareInput = {
    spareCode: typeof body.spareCode === 'string' ? body.spareCode : undefined,
    name: String(body.name ?? ''),
    description: typeof body.description === 'string' ? body.description : undefined,
    category: typeof body.category === 'string' ? body.category : undefined,
    unit: typeof body.unit === 'string' ? body.unit : undefined,
    reorderLevel: body.reorderLevel !== undefined ? Number(body.reorderLevel) : undefined,
    eoq: body.eoq !== undefined ? Number(body.eoq) : undefined,
    stockOnHand: body.stockOnHand !== undefined ? Number(body.stockOnHand) : undefined,
    avgCost: body.avgCost !== undefined ? Number(body.avgCost) : undefined,
    preferredSupplierId: body.preferredSupplierId ? String(body.preferredSupplierId) : null,
    preferredSupplierName:
      typeof body.preferredSupplierName === 'string' ? body.preferredSupplierName : undefined,
  };

  const spare = await createSpare(input, actor);
  res.status(201).json({ ok: true, data: spare });
}

export async function updateSpareController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateSpareInput = {};
  if (typeof body.description === 'string') input.description = body.description;
  if (typeof body.category === 'string') input.category = body.category;
  if (typeof body.unit === 'string') input.unit = body.unit;
  if (body.reorderLevel !== undefined) input.reorderLevel = Number(body.reorderLevel);
  if (body.eoq !== undefined) input.eoq = Number(body.eoq);
  if (body.avgCost !== undefined) input.avgCost = Number(body.avgCost);
  if (body.preferredSupplierId !== undefined)
    input.preferredSupplierId = body.preferredSupplierId
      ? String(body.preferredSupplierId)
      : null;
  if (typeof body.preferredSupplierName === 'string')
    input.preferredSupplierName = body.preferredSupplierName;

  const spare = await updateSpare(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: spare });
}

export async function adjustSpareController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const spare = await adjustSpare(
    param(req, 'id'),
    {
      adjustedQty: Number(body.adjustedQty ?? 0),
      remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: spare });
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export async function listIssuesController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListIssuesOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    status:
      typeof req.query.status === 'string' ? (req.query.status as IssueStatus) : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    maintenanceJobId:
      typeof req.query.maintenanceJobId === 'string' ? req.query.maintenanceJobId : undefined,
  };

  const result = await listIssues(scope, options);
  res.json({ ok: true, data: result });
}

export async function getIssueController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const issue = await getIssue(param(req, 'id'), scope);
  res.json({ ok: true, data: issue });
}

export async function createIssueController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateIssueInput = {
    issueNo: typeof body.issueNo === 'string' ? body.issueNo : undefined,
    projectId: body.projectId ? String(body.projectId) : null,
    clientId: body.clientId ? String(body.clientId) : null,
    maintenanceJobId: body.maintenanceJobId ? String(body.maintenanceJobId) : null,
    requestedBy: typeof body.requestedBy === 'string' ? body.requestedBy : undefined,
    lines: toIssueLines(body.lines),
  };

  const issue = await createIssue(input, actor);
  res.status(201).json({ ok: true, data: issue });
}

export async function updateIssueController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateIssueInput = {};
  if (body.projectId !== undefined)
    input.projectId = body.projectId ? String(body.projectId) : null;
  if (body.clientId !== undefined)
    input.clientId = body.clientId ? String(body.clientId) : null;
  if (body.maintenanceJobId !== undefined)
    input.maintenanceJobId = body.maintenanceJobId ? String(body.maintenanceJobId) : null;
  if (typeof body.requestedBy === 'string') input.requestedBy = body.requestedBy;
  if (body.lines !== undefined) input.lines = toIssueLines(body.lines);

  const issue = await updateIssue(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: issue });
}

export async function markIssuedController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);

  const issue = await markIssued(param(req, 'id'), actor, scope);
  res.json({ ok: true, data: issue });
}

export async function markReturnedController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const issue = await markReturned(
    param(req, 'id'),
    {
      lines: Array.isArray(body.lines)
        ? (body.lines as { spareId: string; returnedQty: number }[])
        : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: issue });
}
