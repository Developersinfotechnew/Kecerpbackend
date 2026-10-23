import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { scopeProjects } from '../admin/authz.middleware.js';
import type {
  Actor,
  CreateAssetInput,
  CreateMaintenanceInput,
  ListAssetsOptions,
  ListMaintenanceOptions,
  MaintenancePartInput,
  UpdateAssetInput,
  UpdateMaintenanceInput,
} from './assets.service.js';
import {
  cancelMaintenance,
  completeMaintenance,
  createAsset,
  createMaintenance,
  deleteAsset,
  deleteMaintenance,
  deployAsset,
  disposeAsset,
  getAsset,
  getMaintenance,
  listAssets,
  listDueForService,
  listMaintenance,
  logReading,
  sellAsset,
  startMaintenance,
  updateAsset,
  updateMaintenance,
  writeOffAsset,
} from './assets.service.js';
import type { AssetCategory, AssetOwnership, AssetStatus } from './asset.model.js';
import type { IMaintenance, MaintenanceType } from './maintenance.model.js';

/**
 * Assets and maintenance controllers.
 *
 * Thin controllers following the finance pattern: authenticate, build the
 * scope from req.user, parse the body, delegate to the service layer.
 *
 * Two resources on one router: the asset register and the CMMS job register.
 * Asset lifecycle actions (deploy, write-off, dispose, sell) and the
 * maintenance state machine (start, complete, cancel) are separate routes
 * that gate on the same module permissions, because they are status
 * transitions that must not be smuggled in through a raw PATCH.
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

/**
 * Reads a route parameter as a single string.
 *
 * Express types a param as `string | string[]` because a route can repeat a
 * name. Our routes never do, so this narrows to the first value and throws when
 * the param is missing.
 */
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

/** Parts list on a maintenance body, normalised into service input shape. */
function toParts(raw: unknown): MaintenancePartInput[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const p = entry as Record<string, unknown>;
    return {
      partName: String(p.partName ?? '').trim(),
      quantity: Number(p.quantity ?? 0),
      cost: Number(p.cost ?? 0),
    };
  });
}

// ---------------------------------------------------------------------------
// Asset
// ---------------------------------------------------------------------------

export async function listAssetsController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListAssetsOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    category:
      typeof req.query.category === 'string'
        ? (req.query.category as AssetCategory)
        : undefined,
    status: typeof req.query.status === 'string' ? (req.query.status as AssetStatus) : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
  };

  const result = await listAssets(scope, options);
  res.json({ ok: true, data: result });
}

export async function getAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const asset = await getAsset(param(req, 'id'), scope);
  res.json({ ok: true, data: asset });
}

export async function createAssetController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateAssetInput = {
    assetCode: typeof body.assetCode === 'string' ? body.assetCode : undefined,
    name: String(body.name ?? ''),
    description: typeof body.description === 'string' ? body.description : undefined,
    category: body.category as AssetCategory,
    ownership: body.ownership as AssetOwnership | undefined,
    identificationNo: typeof body.identificationNo === 'string' ? body.identificationNo : undefined,
    supplierId: body.supplierId ? String(body.supplierId) : null,
    supplierName: typeof body.supplierName === 'string' ? body.supplierName : undefined,
    purchaseDate: body.purchaseDate !== undefined ? (body.purchaseDate as string | Date | null) : undefined,
    purchaseCost: body.purchaseCost !== undefined ? Number(body.purchaseCost) : undefined,
    depreciationRate:
      body.depreciationRate !== undefined ? Number(body.depreciationRate) : undefined,
    usefulLife: body.usefulLife !== undefined ? Number(body.usefulLife) : undefined,
    currentProjectId: body.currentProjectId ? String(body.currentProjectId) : null,
    currentProjectName:
      typeof body.currentProjectName === 'string' ? body.currentProjectName : undefined,
    currentLocation: typeof body.currentLocation === 'string' ? body.currentLocation : undefined,
    operatorId: body.operatorId ? String(body.operatorId) : null,
    operatorName: typeof body.operatorName === 'string' ? body.operatorName : undefined,
    lastOdometerReading:
      body.lastOdometerReading !== undefined ? Number(body.lastOdometerReading) : undefined,
    lastOdometerDate:
      body.lastOdometerDate !== undefined
        ? (body.lastOdometerDate as string | Date | null)
        : undefined,
    status: body.status as AssetStatus | undefined,
  };

  const asset = await createAsset(input, actor);
  res.status(201).json({ ok: true, data: asset });
}

export async function updateAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateAssetInput = {};
  if (typeof body.assetCode === 'string') input.assetCode = body.assetCode;
  if (typeof body.name === 'string') input.name = body.name;
  if (typeof body.description === 'string') input.description = body.description;
  if (typeof body.category === 'string') input.category = body.category as AssetCategory;
  if (typeof body.ownership === 'string') input.ownership = body.ownership as AssetOwnership;
  if (typeof body.identificationNo === 'string') input.identificationNo = body.identificationNo;
  if (body.supplierId !== undefined) input.supplierId = body.supplierId ? String(body.supplierId) : null;
  if (typeof body.supplierName === 'string') input.supplierName = body.supplierName;
  if (typeof body.purchaseDate === 'string' || body.purchaseDate === null)
    input.purchaseDate = (body.purchaseDate ?? null) as string | Date | null;
  if (body.purchaseCost !== undefined) input.purchaseCost = Number(body.purchaseCost);
  if (body.depreciationRate !== undefined) input.depreciationRate = Number(body.depreciationRate);
  if (body.usefulLife !== undefined) input.usefulLife = Number(body.usefulLife);
  if (body.currentProjectId !== undefined)
    input.currentProjectId = body.currentProjectId ? String(body.currentProjectId) : null;
  if (typeof body.currentProjectName === 'string') input.currentProjectName = body.currentProjectName;
  if (typeof body.currentLocation === 'string') input.currentLocation = body.currentLocation;
  if (body.operatorId !== undefined) input.operatorId = body.operatorId ? String(body.operatorId) : null;
  if (typeof body.operatorName === 'string') input.operatorName = body.operatorName;
  if (typeof body.status === 'string') input.status = body.status as AssetStatus;

  const asset = await updateAsset(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: asset });
}

export async function deleteAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const id = param(req, 'id');

  await deleteAsset(id, actor, scope);
  res.json({ ok: true, data: { id } });
}

// ---------------------------------------------------------------------------
// Asset lifecycle actions
// ---------------------------------------------------------------------------

export async function logReadingController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const asset = await logReading(
    param(req, 'id'),
    {
      reading: Number(body.reading ?? 0),
      date: body.date as string | Date | undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: asset });
}

export async function deployAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const asset = await deployAsset(
    param(req, 'id'),
    {
      projectId: body.projectId ? String(body.projectId) : null,
      projectName: typeof body.projectName === 'string' ? body.projectName : undefined,
      location: typeof body.location === 'string' ? body.location : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: asset });
}

export async function writeOffAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const asset = await writeOffAsset(
    param(req, 'id'),
    {
      reason: typeof body.reason === 'string' ? body.reason : '',
      bookValueAtWriteOff:
        body.bookValueAtWriteOff !== undefined ? Number(body.bookValueAtWriteOff) : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: asset });
}

export async function disposeAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const asset = await disposeAsset(
    param(req, 'id'),
    { reason: typeof body.reason === 'string' ? body.reason : undefined },
    actor,
    scope,
  );
  res.json({ ok: true, data: asset });
}

export async function sellAssetController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const asset = await sellAsset(
    param(req, 'id'),
    {
      soldPrice: Number(body.soldPrice ?? 0),
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: asset });
}

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------

export async function listMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListMaintenanceOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    assetId: typeof req.query.assetId === 'string' ? req.query.assetId : undefined,
    type:
      typeof req.query.type === 'string' ? (req.query.type as MaintenanceType) : undefined,
    status:
      typeof req.query.status === 'string'
        ? (req.query.status as IMaintenance['status'])
        : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
    dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
  };

  const result = await listMaintenance(scope, options);
  res.json({ ok: true, data: result });
}

export async function getMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const job = await getMaintenance(param(req, 'id'), scope);
  res.json({ ok: true, data: job });
}

export async function createMaintenanceController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: CreateMaintenanceInput = {
    jobNo: typeof body.jobNo === 'string' ? body.jobNo : undefined,
    assetId: String(body.assetId ?? ''),
    type: body.type as MaintenanceType,
    scheduledDate: body.scheduledDate as string | Date,
    description: typeof body.description === 'string' ? body.description : undefined,
    readingAtJob: body.readingAtJob !== undefined ? Number(body.readingAtJob) : undefined,
    technicianId: body.technicianId ? String(body.technicianId) : null,
    technicianName: typeof body.technicianName === 'string' ? body.technicianName : undefined,
    partsUsed: body.partsUsed !== undefined ? toParts(body.partsUsed) : undefined,
    labourCost: body.labourCost !== undefined ? Number(body.labourCost) : undefined,
    remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
    status: body.status as IMaintenance['status'] | undefined,
  };

  const job = await createMaintenance(input, actor);
  res.status(201).json({ ok: true, data: job });
}

export async function updateMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const input: UpdateMaintenanceInput = {};
  if (typeof body.type === 'string') input.type = body.type as MaintenanceType;
  if (typeof body.scheduledDate === 'string') input.scheduledDate = body.scheduledDate;
  if (typeof body.description === 'string') input.description = body.description;
  if (body.readingAtJob !== undefined) input.readingAtJob = Number(body.readingAtJob);
  if (body.technicianId !== undefined)
    input.technicianId = body.technicianId ? String(body.technicianId) : null;
  if (typeof body.technicianName === 'string') input.technicianName = body.technicianName;
  if (body.partsUsed !== undefined) input.partsUsed = toParts(body.partsUsed);
  if (body.labourCost !== undefined) input.labourCost = Number(body.labourCost);
  if (typeof body.remarks === 'string') input.remarks = body.remarks;

  const job = await updateMaintenance(param(req, 'id'), input, actor, scope);
  res.json({ ok: true, data: job });
}

export async function deleteMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const id = param(req, 'id');

  await deleteMaintenance(id, actor, scope);
  res.json({ ok: true, data: { id } });
}

// ---------------------------------------------------------------------------
// Maintenance state machine
// ---------------------------------------------------------------------------

export async function startMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);

  const job = await startMaintenance(param(req, 'id'), actor, scope);
  res.json({ ok: true, data: job });
}

export async function completeMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const job = await completeMaintenance(
    param(req, 'id'),
    {
      closingReading:
        body.closingReading !== undefined ? Number(body.closingReading) : undefined,
      labourCost: body.labourCost !== undefined ? Number(body.labourCost) : undefined,
      partsUsed: body.partsUsed !== undefined ? toParts(body.partsUsed) : undefined,
      remarks: typeof body.remarks === 'string' ? body.remarks : undefined,
    },
    actor,
    scope,
  );
  res.json({ ok: true, data: job });
}

export async function cancelMaintenanceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const job = await cancelMaintenance(
    param(req, 'id'),
    { reason: typeof body.reason === 'string' ? body.reason : undefined },
    actor,
    scope,
  );
  res.json({ ok: true, data: job });
}

export async function listDueForServiceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const withinDays =
    typeof req.query.withinDays === 'string'
      ? clampInt(req.query.withinDays, 30, 1, 365)
      : undefined;

  const due = await listDueForService(scope, { withinDays });
  res.json({ ok: true, data: { items: due, total: due.length } });
}
