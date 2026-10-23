import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { scopeProjects } from '../admin/authz.middleware.js';
import type {
  Actor,
  CreateIncidentInput,
  CreateSafetyCheckInput,
  ListIncidentsOptions,
  ListSafetyChecksOptions,
  UpdateIncidentInput,
  UpdateSafetyCheckInput,
} from './ehs.service.js';
import {
  closeIncident,
  completeSafetyCheck,
  createIncident,
  createSafetyCheck,
  getIncident,
  getSafetyCheck,
  listIncidents,
  listSafetyChecks,
  updateIncident,
  updateSafetyCheck,
} from './ehs.service.js';
import type { IncidentSeverity, IncidentStatus } from './incident.model.js';
import type { SafetyCheckStatus } from './safety-check.model.js';

/**
 * EHS controllers: incident register and safety-check register.
 *
 * Thin controllers following the finance pattern — authenticate, build the
 * scope from req.user, parse the body, delegate to the service. The two
 * state transitions (close, complete) are gated on `she:update`, because they
 * are the points at which a register entry becomes history.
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

// ---------------------------------------------------------------------------
// Incidents
// ---------------------------------------------------------------------------

export async function listIncidentsController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListIncidentsOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    severity:
      typeof req.query.severity === 'string'
        ? (req.query.severity as IncidentSeverity)
        : undefined,
    status:
      typeof req.query.status === 'string' ? (req.query.status as IncidentStatus) : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
    dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
  };

  const result = await listIncidents(scope, options);
  res.json({ ok: true, data: result });
}

export async function getIncidentController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const incident = await getIncident(param(req, 'id'), scope);
  res.json({ ok: true, data: incident });
}

export async function createIncidentController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateIncidentInput = {
    incidentNo: typeof body.incidentNo === 'string' ? body.incidentNo : undefined,
    projectId: String(body.projectId ?? ''),
    clientId: String(body.clientId ?? ''),
    reportedBy: typeof body.reportedBy === 'string' ? body.reportedBy : undefined,
    reportedDate:
      body.reportedDate !== undefined
        ? (body.reportedDate as string | Date)
        : undefined,
    occurredAt: body.occurredAt as string | Date,
    location: typeof body.location === 'string' ? body.location : undefined,
    severity: body.severity as IncidentSeverity,
    headline: String(body.headline ?? ''),
    description: typeof body.description === 'string' ? body.description : undefined,
    personsInvolved: Array.isArray(body.personsInvolved)
      ? (body.personsInvolved as Record<string, unknown>[])
      : undefined,
    immediateActions:
      typeof body.immediateActions === 'string' ? body.immediateActions : undefined,
    rootCause: typeof body.rootCause === 'string' ? body.rootCause : undefined,
    correctiveAction:
      typeof body.correctiveAction === 'string' ? body.correctiveAction : undefined,
    preventiveAction:
      typeof body.preventiveAction === 'string' ? body.preventiveAction : undefined,
    responsiblePerson:
      typeof body.responsiblePerson === 'string' ? body.responsiblePerson : undefined,
    targetDate:
      body.targetDate !== undefined ? (body.targetDate as string | Date | null) : undefined,
    status: body.status as IncidentStatus | undefined,
    regulatoryReportable:
      typeof body.regulatoryReportable === 'boolean' ? body.regulatoryReportable : undefined,
    regulatoryRefNo:
      typeof body.regulatoryRefNo === 'string' ? body.regulatoryRefNo : undefined,
  };

  const incident = await createIncident(input, actor);
  res.status(201).json({ ok: true, data: incident });
}

export async function updateIncidentController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateIncidentInput = {};
  if (typeof body.reportedBy === 'string') input.reportedBy = body.reportedBy;
  if (typeof body.occurredAt === 'string') input.occurredAt = body.occurredAt;
  if (typeof body.location === 'string') input.location = body.location;
  if (typeof body.severity === 'string') input.severity = body.severity as IncidentSeverity;
  if (typeof body.headline === 'string') input.headline = body.headline;
  if (typeof body.description === 'string') input.description = body.description;
  if (Array.isArray(body.personsInvolved))
    input.personsInvolved = body.personsInvolved as Record<string, unknown>[];
  if (typeof body.immediateActions === 'string') input.immediateActions = body.immediateActions;
  if (typeof body.rootCause === 'string') input.rootCause = body.rootCause;
  if (typeof body.correctiveAction === 'string') input.correctiveAction = body.correctiveAction;
  if (typeof body.preventiveAction === 'string') input.preventiveAction = body.preventiveAction;
  if (typeof body.responsiblePerson === 'string')
    input.responsiblePerson = body.responsiblePerson;
  if (body.targetDate !== undefined)
    input.targetDate = body.targetDate as string | Date | null;
  if (typeof body.status === 'string') input.status = body.status as IncidentStatus;
  if (typeof body.regulatoryReportable === 'boolean')
    input.regulatoryReportable = body.regulatoryReportable;
  if (typeof body.regulatoryRefNo === 'string') input.regulatoryRefNo = body.regulatoryRefNo;

  const incident = await updateIncident(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: incident });
}

export async function closeIncidentController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const incident = await closeIncident(
    param(req, 'id'),
    {
      closedBy: typeof body.closedBy === 'string' ? body.closedBy : undefined,
      regulatoryRefNo:
        typeof body.regulatoryRefNo === 'string' ? body.regulatoryRefNo : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: incident });
}

// ---------------------------------------------------------------------------
// Safety checks
// ---------------------------------------------------------------------------

export async function listSafetyChecksController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListSafetyChecksOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    type: typeof req.query.type === 'string' ? req.query.type : undefined,
    status:
      typeof req.query.status === 'string' ? (req.query.status as SafetyCheckStatus) : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
    dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
  };

  const result = await listSafetyChecks(scope, options);
  res.json({ ok: true, data: result });
}

export async function getSafetyCheckController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const check = await getSafetyCheck(param(req, 'id'), scope);
  res.json({ ok: true, data: check });
}

export async function createSafetyCheckController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateSafetyCheckInput = {
    checkNo: typeof body.checkNo === 'string' ? body.checkNo : undefined,
    projectId: String(body.projectId ?? ''),
    clientId: String(body.clientId ?? ''),
    type: String(body.type ?? ''),
    area: typeof body.area === 'string' ? body.area : undefined,
    scheduledDate: body.scheduledDate as string | Date,
    inspectorId: body.inspectorId ? String(body.inspectorId) : null,
    inspectorName: typeof body.inspectorName === 'string' ? body.inspectorName : undefined,
    items: Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : undefined,
    finding: typeof body.finding === 'string' ? body.finding : undefined,
    status: body.status as SafetyCheckStatus | undefined,
  };

  const check = await createSafetyCheck(input, actor);
  res.status(201).json({ ok: true, data: check });
}

export async function updateSafetyCheckController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateSafetyCheckInput = {};
  if (typeof body.type === 'string') input.type = body.type;
  if (typeof body.area === 'string') input.area = body.area;
  if (typeof body.scheduledDate === 'string') input.scheduledDate = body.scheduledDate;
  if (body.inspectorId !== undefined)
    input.inspectorId = body.inspectorId ? String(body.inspectorId) : null;
  if (typeof body.inspectorName === 'string') input.inspectorName = body.inspectorName;
  if (Array.isArray(body.items)) input.items = body.items as Record<string, unknown>[];
  if (typeof body.finding === 'string') input.finding = body.finding;
  if (typeof body.status === 'string') input.status = body.status as SafetyCheckStatus;

  const check = await updateSafetyCheck(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: check });
}

export async function completeSafetyCheckController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const check = await completeSafetyCheck(
    param(req, 'id'),
    { finding: typeof body.finding === 'string' ? body.finding : undefined },
    actor,
    scope,
  );
  res.json({ ok: true, data: check });
}
