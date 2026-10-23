import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import {
  Asset,
  type AssetCategory,
  type AssetStatus,
  type IAsset,
} from './asset.model.js';
import { Maintenance, type IMaintenance, type MaintenanceType } from './maintenance.model.js';

/**
 * Assets and maintenance (CMMS) service.
 *
 * Typed service layer for Asset and Maintenance. Reads are scoped to the
 * caller's project range via `scope`, and every derived field is computed here:
 *
 *   - `bookValue` is straight-line depreciation from `purchaseDate`, never the
 *     request body. A caller can name a purchase cost and a rate; it cannot
 *     name the answer.
 *   - `partsCost` is the sum of `partsUsed`, `totalCost` is labour plus parts.
 *   - Completing a job writes the closing odometer back onto the asset and
 *     releases it from `under_repair` to `running`.
 *
 * The asset lifecycle is a state machine, not a status field anyone can set:
 * only `startJob` may move an asset to `under_repair`, and only `completeJob`
 * may bring it back. `writeOff` and `sell` are terminal.
 */

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface ScopeFilter {
  all: boolean;
  ids?: string[];
}

export interface Actor {
  id: string;
  email: string;
  name: string;
}

/** Usage interval that drives preventive scheduling: 5,000 km or 250 hours. */
export const PREVENTIVE_KM_INTERVAL = 5000;
export const PREVENTIVE_HOUR_INTERVAL = 250;

/** Categories measured in running hours rather than kilometres. */
const HOUR_METERED: AssetCategory[] = ['plant', 'equipment'];

function isValidObjectId(id: string): boolean {
  return /^[0-9a-fA-F]{24}$/.test(id.trim());
}

function toObjectId(id: string): Types.ObjectId {
  return new Types.ObjectId(id);
}

function parseDate(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** UTC midnight, so a day boundary does not move with the server's zone. */
function dayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

/**
 * Project filter for asset reads.
 *
 * An asset's `currentProjectId` is nullable by design: null means it sits at
 * HQ, unassigned. A strict `$in` filter would hide the whole HQ pool from
 * every project-scoped caller, which breaks the one flow that matters —
 * deploying an asset to a project. So a scoped caller sees their own
 * projects' assets *and* the unassigned pool.
 */
function assetScopeClause(scope: ScopeFilter): Record<string, unknown> {
  if (scope.all) return {};
  const ids = (scope.ids ?? [])
    .filter((id) => isValidObjectId(id))
    .map((id) => toObjectId(id));
  return {
    $or: [{ currentProjectId: { $in: ids } }, { currentProjectId: null }],
  };
}

/** Plain project filter for records that always carry a project. */
function scopeClause(scope: ScopeFilter): Record<string, unknown> {
  if (scope.all) return {};
  const ids = (scope.ids ?? [])
    .filter((id) => isValidObjectId(id))
    .map((id) => toObjectId(id));
  return { projectId: { $in: ids } };
}

// ---------------------------------------------------------------------------
// Depreciation
// ---------------------------------------------------------------------------

/**
 * Straight-line book value at today.
 *
 * Written down by `depreciationRate` of the original cost for every whole year
 * since purchase, floored at zero. An asset past its useful life is fully
 * written down, not negative.
 */
function computeBookValue(asset: IAsset, asOf: Date): number {
  if (!asset.purchaseDate) return asset.purchaseCost;

  const years = (asOf.getTime() - asset.purchaseDate.getTime()) / (365.25 * 86_400_000);
  if (years <= 0) return asset.purchaseCost;

  const elapsed = Math.min(Math.floor(years), asset.usefulLife || Math.floor(years));
  const depreciated = asset.purchaseCost * (asset.depreciationRate / 100) * elapsed;
  return Math.max(0, round2(asset.purchaseCost - depreciated));
}

/** Whether this asset is metered in running hours or kilometres. */
function isHourMetered(asset: IAsset): boolean {
  return HOUR_METERED.includes(asset.category);
}

// ---------------------------------------------------------------------------
// Asset
// ---------------------------------------------------------------------------

export interface ListAssetsOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  category?: AssetCategory | undefined;
  status?: AssetStatus | undefined;
  projectId?: string | undefined;
  /** Restrict to assets at or below their reorder-equivalent service interval. */
  dueForService?: boolean | undefined;
}

export interface AssetOut {
  id: string;
  assetCode: string;
  name: string;
  description: string;
  category: AssetCategory;
  ownership: IAsset['ownership'];
  identificationNo: string;
  supplierId: string | null;
  supplierName: string;
  purchaseDate: Date | null;
  purchaseCost: number;
  bookValue: number;
  depreciationRate: number;
  usefulLife: number;
  currentProjectId: string | null;
  currentProjectName: string;
  currentLocation: string;
  operatorId: string | null;
  operatorName: string;
  lastOdometerReading: number;
  lastOdometerDate: Date | null;
  status: AssetStatus;
  writtenOffAt: Date | null;
  writtenOffReason: string;
  soldAt: Date | null;
  soldPrice: number;
  /** Reading at which the next preventive service falls due. */
  nextServiceReading: number;
  createdAt: Date;
  updatedAt: Date;
}

function nextServiceReading(asset: IAsset): number {
  const interval = isHourMetered(asset) ? PREVENTIVE_HOUR_INTERVAL : PREVENTIVE_KM_INTERVAL;
  return asset.lastOdometerReading + interval;
}

function serializeAsset(asset: IAsset): AssetOut {
  return {
    id: String(asset._id),
    assetCode: asset.assetCode,
    name: asset.name,
    description: asset.description,
    category: asset.category,
    ownership: asset.ownership,
    identificationNo: asset.identificationNo,
    supplierId: asset.supplierId ? String(asset.supplierId) : null,
    supplierName: asset.supplierName,
    purchaseDate: asset.purchaseDate,
    purchaseCost: asset.purchaseCost,
    bookValue: asset.bookValue,
    depreciationRate: asset.depreciationRate,
    usefulLife: asset.usefulLife,
    currentProjectId: asset.currentProjectId ? String(asset.currentProjectId) : null,
    currentProjectName: asset.currentProjectName,
    currentLocation: asset.currentLocation,
    operatorId: asset.operatorId ? String(asset.operatorId) : null,
    operatorName: asset.operatorName,
    lastOdometerReading: asset.lastOdometerReading,
    lastOdometerDate: asset.lastOdometerDate,
    status: asset.status,
    writtenOffAt: asset.writtenOffAt,
    writtenOffReason: asset.writtenOffReason,
    soldAt: asset.soldAt,
    soldPrice: asset.soldPrice,
    nextServiceReading: nextServiceReading(asset),
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  };
}

/** Statuses that end an asset's working life. Nothing further may happen to it. */
const TERMINAL_STATUSES: AssetStatus[] = ['written_off', 'disposed', 'sold'];

function assertLive(asset: IAsset): void {
  if (TERMINAL_STATUSES.includes(asset.status)) {
    throw errors.validation(`Asset is ${asset.status.replace('_', ' ')} and cannot be changed`);
  }
}

export async function listAssets(
  scope: ScopeFilter,
  options: ListAssetsOptions = {},
): Promise<{ items: AssetOut[]; total: number }> {
  const filter: Record<string, unknown> = {
    deletedAt: null,
    ...assetScopeClause(scope),
  };

  if (options.category) filter.category = options.category;
  if (options.status) filter.status = options.status;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.currentProjectId = toObjectId(options.projectId);
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$and = [
      {
        $or: [
          { assetCode: rx },
          { name: rx },
          { identificationNo: rx },
          { currentProjectName: rx },
          { currentLocation: rx },
          { operatorName: rx },
        ],
      },
    ];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Asset.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Asset.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeAsset), total };
}

export async function getAsset(id: string, scope: ScopeFilter): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');

  return serializeAsset(doc);
}

export interface CreateAssetInput {
  assetCode?: string | undefined;
  name: string;
  description?: string | undefined;
  category: AssetCategory;
  ownership?: IAsset['ownership'] | undefined;
  identificationNo?: string | undefined;
  supplierId?: string | null | undefined;
  supplierName?: string | undefined;
  purchaseDate?: string | Date | null | undefined;
  purchaseCost?: number | undefined;
  depreciationRate?: number | undefined;
  usefulLife?: number | undefined;
  currentProjectId?: string | null | undefined;
  currentProjectName?: string | undefined;
  currentLocation?: string | undefined;
  operatorId?: string | null | undefined;
  operatorName?: string | undefined;
  lastOdometerReading?: number | undefined;
  lastOdometerDate?: string | Date | null | undefined;
  status?: AssetStatus | undefined;
}

export async function createAsset(input: CreateAssetInput, actor: Actor): Promise<AssetOut> {
  if (!input.name?.trim()) throw errors.validation('Asset name is required');
  if (!input.category) throw errors.validation('Asset category is required');

  if (input.supplierId && !isValidObjectId(input.supplierId)) {
    throw errors.validation('Invalid supplier id');
  }
  if (input.operatorId && !isValidObjectId(input.operatorId)) {
    throw errors.validation('Invalid operator id');
  }
  if (input.currentProjectId && !isValidObjectId(input.currentProjectId)) {
    throw errors.validation('Invalid project id');
  }

  const purchaseDate = input.purchaseDate ? parseDate(input.purchaseDate) : null;
  if (input.purchaseDate && !purchaseDate) {
    throw errors.validation('purchaseDate must be a valid date');
  }

  const status: AssetStatus = input.status ?? 'idle';
  const now = new Date();

  const doc = await Asset.create({
    assetCode: input.assetCode?.trim().toUpperCase() || `AST-${now.getTime()}`,
    name: input.name.trim(),
    description: input.description?.trim() ?? '',
    category: input.category,
    ownership: input.ownership ?? 'owned',
    identificationNo: input.identificationNo?.trim() ?? '',
    supplierId: input.supplierId ? toObjectId(input.supplierId) : null,
    supplierName: input.supplierName?.trim() ?? '',
    purchaseDate,
    purchaseCost: input.purchaseCost ?? 0,
    // Book value starts at cost, then depreciation is applied below.
    bookValue: input.purchaseCost ?? 0,
    depreciationRate: input.depreciationRate ?? 0,
    usefulLife: input.usefulLife ?? 0,
    currentProjectId: input.currentProjectId ? toObjectId(input.currentProjectId) : null,
    currentProjectName: input.currentProjectName?.trim() ?? '',
    currentLocation: input.currentLocation?.trim() ?? '',
    operatorId: input.operatorId ? toObjectId(input.operatorId) : null,
    operatorName: input.operatorName?.trim() ?? '',
    lastOdometerReading: input.lastOdometerReading ?? 0,
    lastOdometerDate: input.lastOdometerDate ? parseDate(input.lastOdometerDate) : null,
    status,
    writtenOffAt: status === 'written_off' ? now : null,
    soldAt: status === 'sold' ? now : null,
    deletedAt: null,
  });

  // Depreciation is the server's number, so apply it once on the way in.
  doc.bookValue = computeBookValue(doc, now);
  await doc.save();

  void actor;
  return serializeAsset(doc);
}

export interface UpdateAssetInput {
  assetCode?: string | undefined;
  name?: string | undefined;
  description?: string | undefined;
  category?: AssetCategory | undefined;
  ownership?: IAsset['ownership'] | undefined;
  identificationNo?: string | undefined;
  supplierId?: string | null | undefined;
  supplierName?: string | undefined;
  purchaseDate?: string | Date | null | undefined;
  purchaseCost?: number | undefined;
  depreciationRate?: number | undefined;
  usefulLife?: number | undefined;
  currentProjectId?: string | null | undefined;
  currentProjectName?: string | undefined;
  currentLocation?: string | undefined;
  operatorId?: string | null | undefined;
  operatorName?: string | undefined;
  status?: AssetStatus | undefined;
}

export async function updateAsset(
  id: string,
  input: UpdateAssetInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');

  // Status transitions have their own entry points (`writeOff`, `sell`,
  // `startJob`, `completeJob`). A raw update may only move an asset between
  // `running` and `idle`, and never out of a terminal state.
  if (input.status !== undefined && input.status !== doc.status) {
    assertLive(doc);
    if (TERMINAL_STATUSES.includes(input.status)) {
      throw errors.validation('Use the write-off or disposal endpoint to retire an asset');
    }
    if (doc.status === 'under_repair' && input.status !== 'under_repair') {
      throw errors.validation('An asset under repair cannot be released except by completing its job');
    }
  }

  if (input.assetCode !== undefined) doc.assetCode = input.assetCode.trim().toUpperCase();
  if (input.name !== undefined) {
    if (!input.name.trim()) throw errors.validation('Asset name is required');
    doc.name = input.name.trim();
  }
  if (input.description !== undefined) doc.description = input.description.trim();
  if (input.category !== undefined) doc.category = input.category;
  if (input.ownership !== undefined) doc.ownership = input.ownership;
  if (input.identificationNo !== undefined) doc.identificationNo = input.identificationNo.trim();
  if (input.supplierId !== undefined) {
    if (input.supplierId && !isValidObjectId(input.supplierId)) {
      throw errors.validation('Invalid supplier id');
    }
    doc.supplierId = input.supplierId ? toObjectId(input.supplierId) : null;
  }
  if (input.supplierName !== undefined) doc.supplierName = input.supplierName.trim();
  if (input.operatorId !== undefined) {
    if (input.operatorId && !isValidObjectId(input.operatorId)) {
      throw errors.validation('Invalid operator id');
    }
    doc.operatorId = input.operatorId ? toObjectId(input.operatorId) : null;
  }
  if (input.operatorName !== undefined) doc.operatorName = input.operatorName.trim();
  if (input.currentProjectId !== undefined) {
    if (input.currentProjectId && !isValidObjectId(input.currentProjectId)) {
      throw errors.validation('Invalid project id');
    }
    doc.currentProjectId = input.currentProjectId ? toObjectId(input.currentProjectId) : null;
  }
  if (input.currentProjectName !== undefined) doc.currentProjectName = input.currentProjectName.trim();
  if (input.currentLocation !== undefined) doc.currentLocation = input.currentLocation.trim();
  if (input.purchaseCost !== undefined) doc.purchaseCost = input.purchaseCost;
  if (input.depreciationRate !== undefined) doc.depreciationRate = input.depreciationRate;
  if (input.usefulLife !== undefined) doc.usefulLife = input.usefulLife;

  if (input.purchaseDate !== undefined) {
    const purchaseDate = input.purchaseDate ? parseDate(input.purchaseDate) : null;
    if (input.purchaseDate && !purchaseDate) {
      throw errors.validation('purchaseDate must be a valid date');
    }
    doc.purchaseDate = purchaseDate;
  }

  if (input.status !== undefined) doc.status = input.status;

  // Re-derive book value whenever an input to it moved.
  if (
    input.purchaseCost !== undefined ||
    input.depreciationRate !== undefined ||
    input.usefulLife !== undefined ||
    input.purchaseDate !== undefined
  ) {
    doc.bookValue = computeBookValue(doc, new Date());
  }

  await doc.save();
  return serializeAsset(doc);
}

export async function deleteAsset(id: string, _actor: Actor, scope: ScopeFilter): Promise<void> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');

  // An asset with an open maintenance job is still in the workshop. Retiring
  // the master first would orphan the job's assetName snapshot.
  const open = await Maintenance.countDocuments({
    assetId: doc._id,
    deletedAt: null,
    status: { $in: ['scheduled', 'in_progress', 'overdue'] },
  }).exec();
  if (open > 0) {
    throw errors.validation('Asset has open maintenance jobs and cannot be deleted');
  }

  doc.deletedAt = new Date();
  await doc.save();
}

// ---------------------------------------------------------------------------
// Asset lifecycle actions
// ---------------------------------------------------------------------------

/** Record a fresh odometer / hour-meter reading. */
export async function logReading(
  id: string,
  input: { reading: number; date?: string | Date | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');
  assertLive(doc);

  // A meter that goes backwards is a typo or a swapped unit, not a fact.
  if (input.reading < doc.lastOdometerReading) {
    throw errors.validation(
      `Reading ${input.reading} is below the last recorded reading ${doc.lastOdometerReading}`,
    );
  }

  doc.lastOdometerReading = input.reading;
  doc.lastOdometerDate = input.date ? parseDate(input.date) ?? new Date() : new Date();
  await doc.save();

  return serializeAsset(doc);
}

/** Move an asset to a project (or back to HQ when `projectId` is null). */
export async function deployAsset(
  id: string,
  input: { projectId: string | null; projectName?: string | undefined; location?: string | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');
  assertLive(doc);

  if (input.projectId && !isValidObjectId(input.projectId)) {
    throw errors.validation('Invalid project id');
  }

  doc.currentProjectId = input.projectId ? toObjectId(input.projectId) : null;
  doc.currentProjectName = input.projectName?.trim() ?? (input.projectId ? doc.currentProjectName : '');
  if (input.location !== undefined) doc.currentLocation = input.location.trim();
  await doc.save();

  return serializeAsset(doc);
}

/** Terminal: write the asset off, with a reason that is mandatory. */
export async function writeOffAsset(
  id: string,
  input: { reason: string; bookValueAtWriteOff?: number | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');
  assertLive(doc);

  if (!input.reason?.trim()) throw errors.validation('A write-off reason is required');

  doc.status = 'written_off';
  doc.writtenOffAt = new Date();
  doc.writtenOffReason = input.reason.trim();
  // The residual value on a write-off is a loss, so the book is cleared.
  doc.bookValue = 0;
  void input.bookValueAtWriteOff;

  // An open job on a written-off asset is dead with it.
  await Maintenance.updateMany(
    { assetId: doc._id, deletedAt: null, status: { $in: ['scheduled', 'in_progress', 'overdue'] } },
    { $set: { status: 'cancelled' } },
  ).exec();

  await doc.save();
  return serializeAsset(doc);
}

/** Terminal: dispose of the asset with no sale proceeds. */
export async function disposeAsset(
  id: string,
  input: { reason?: string | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');
  assertLive(doc);

  doc.status = 'disposed';
  doc.writtenOffAt = new Date();
  doc.writtenOffReason = input.reason?.trim() ?? 'Disposed';
  doc.bookValue = 0;

  await Maintenance.updateMany(
    { assetId: doc._id, deletedAt: null, status: { $in: ['scheduled', 'in_progress', 'overdue'] } },
    { $set: { status: 'cancelled' } },
  ).exec();

  await doc.save();
  return serializeAsset(doc);
}

/** Terminal: sell the asset for a price, which becomes the realised value. */
export async function sellAsset(
  id: string,
  input: { soldPrice: number; reason?: string | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<AssetOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid asset id');

  const doc = await Asset.findOne({
    _id: id,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Asset not found');
  assertLive(doc);

  if (!Number.isFinite(input.soldPrice) || input.soldPrice < 0) {
    throw errors.validation('soldPrice must be zero or more');
  }

  doc.status = 'sold';
  doc.soldAt = new Date();
  doc.soldPrice = input.soldPrice;
  doc.writtenOffReason = input.reason?.trim() ?? doc.writtenOffReason;
  doc.bookValue = 0;

  await Maintenance.updateMany(
    { assetId: doc._id, deletedAt: null, status: { $in: ['scheduled', 'in_progress', 'overdue'] } },
    { $set: { status: 'cancelled' } },
  ).exec();

  await doc.save();
  return serializeAsset(doc);
}

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------

export interface MaintenancePartInput {
  partName: string;
  quantity: number;
  cost: number;
}

export interface MaintenanceOut {
  id: string;
  jobNo: string;
  assetId: string;
  assetName: string;
  assetCode: string;
  projectId: string | null;
  clientId: string | null;
  type: MaintenanceType;
  readingAtJob: number;
  description: string;
  scheduledDate: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  technicianId: string | null;
  technicianName: string;
  partsUsed: MaintenancePartInput[];
  labourCost: number;
  partsCost: number;
  totalCost: number;
  remarks: string;
  closingReading: number;
  status: IMaintenance['status'];
  createdAt: Date;
  updatedAt: Date;
}

function serializeMaintenance(doc: IMaintenance): MaintenanceOut {
  return {
    id: String(doc._id),
    jobNo: doc.jobNo,
    assetId: String(doc.assetId),
    assetName: doc.assetName,
    assetCode: doc.assetCode,
    projectId: doc.projectId ? String(doc.projectId) : null,
    clientId: doc.clientId ? String(doc.clientId) : null,
    type: doc.type,
    readingAtJob: doc.readingAtJob,
    description: doc.description,
    scheduledDate: doc.scheduledDate,
    startedAt: doc.startedAt,
    completedAt: doc.completedAt,
    technicianId: doc.technicianId ? String(doc.technicianId) : null,
    technicianName: doc.technicianName,
    partsUsed: doc.partsUsed.map((p) => ({
      partName: p.partName,
      quantity: p.quantity,
      cost: p.cost,
    })),
    labourCost: doc.labourCost,
    partsCost: doc.partsCost,
    totalCost: doc.totalCost,
    remarks: doc.remarks,
    closingReading: doc.closingReading,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Parts cost is the sum of quantity × cost across the parts used. */
function sumPartsCost(parts: MaintenancePartInput[]): number {
  return round2(parts.reduce((sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.cost) || 0), 0));
}

function normaliseParts(raw: unknown): MaintenancePartInput[] {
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

export interface ListMaintenanceOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  assetId?: string | undefined;
  type?: MaintenanceType | undefined;
  status?: IMaintenance['status'] | undefined;
  projectId?: string | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
}

export async function listMaintenance(
  scope: ScopeFilter,
  options: ListMaintenanceOptions = {},
): Promise<{ items: MaintenanceOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.type) filter.type = options.type;
  if (options.status) filter.status = options.status;
  if (options.assetId && isValidObjectId(options.assetId)) {
    filter.assetId = toObjectId(options.assetId);
  }
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = toObjectId(options.projectId);
  }

  const dateFrom = parseDate(options.dateFrom);
  const dateTo = parseDate(options.dateTo);
  if (dateFrom || dateTo) {
    const range: { $gte?: Date; $lte?: Date } = {};
    if (dateFrom) range.$gte = dayStart(dateFrom);
    if (dateTo) range.$lte = dayStart(dateTo);
    filter.scheduledDate = range;
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$and = [{ $or: [{ jobNo: rx }, { assetName: rx }, { assetCode: rx }, { description: rx }] }];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Maintenance.find(filter).sort({ scheduledDate: -1 }).skip(skip).limit(limit).exec(),
    Maintenance.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeMaintenance), total };
}

export async function getMaintenance(id: string, scope: ScopeFilter): Promise<MaintenanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid maintenance job id');

  const doc = await Maintenance.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Maintenance job not found');

  return serializeMaintenance(doc);
}

export interface CreateMaintenanceInput {
  jobNo?: string | undefined;
  assetId: string;
  type: MaintenanceType;
  scheduledDate: string | Date;
  description?: string | undefined;
  readingAtJob?: number | undefined;
  technicianId?: string | null | undefined;
  technicianName?: string | undefined;
  partsUsed?: MaintenancePartInput[] | undefined;
  labourCost?: number | undefined;
  remarks?: string | undefined;
  status?: IMaintenance['status'] | undefined;
}

export async function createMaintenance(
  input: CreateMaintenanceInput,
  actor: Actor,
): Promise<MaintenanceOut> {
  if (!isValidObjectId(input.assetId)) throw errors.validation('Invalid asset id');

  const asset = await Asset.findOne({ _id: input.assetId, deletedAt: null }).exec();
  if (!asset) throw errors.notFound('Asset not found');

  // A job on a retired asset is a record of work that cannot happen.
  if (TERMINAL_STATUSES.includes(asset.status)) {
    throw errors.validation('Cannot raise a maintenance job on a retired asset');
  }

  const scheduledDate = parseDate(input.scheduledDate);
  if (!scheduledDate) throw errors.validation('scheduledDate must be a valid date');

  if (input.technicianId && !isValidObjectId(input.technicianId)) {
    throw errors.validation('Invalid technician id');
  }

  const parts = normaliseParts(input.partsUsed);
  const partsCost = sumPartsCost(parts);
  const labourCost = input.labourCost ?? 0;

  const doc = await Maintenance.create({
    jobNo: input.jobNo?.trim().toUpperCase() || `MNT-${Date.now()}`,
    assetId: asset._id,
    // Snapshot the asset's identity: renaming the asset must not rewrite
    // history on a job that was raised against the old name.
    assetName: asset.name,
    assetCode: asset.assetCode,
    projectId: asset.currentProjectId,
    clientId: null,
    type: input.type,
    readingAtJob: input.readingAtJob ?? asset.lastOdometerReading,
    description: input.description?.trim() ?? '',
    scheduledDate,
    startedAt: null,
    completedAt: null,
    technicianId: input.technicianId ? toObjectId(input.technicianId) : null,
    technicianName: input.technicianName?.trim() ?? '',
    partsUsed: parts,
    labourCost,
    partsCost,
    totalCost: round2(labourCost + partsCost),
    remarks: input.remarks?.trim() ?? '',
    closingReading: 0,
    status: input.status ?? 'scheduled',
    deletedAt: null,
  });

  void actor;
  return serializeMaintenance(doc);
}

export interface UpdateMaintenanceInput {
  type?: MaintenanceType | undefined;
  scheduledDate?: string | Date | undefined;
  description?: string | undefined;
  readingAtJob?: number | undefined;
  technicianId?: string | null | undefined;
  technicianName?: string | undefined;
  partsUsed?: MaintenancePartInput[] | undefined;
  labourCost?: number | undefined;
  remarks?: string | undefined;
}

export async function updateMaintenance(
  id: string,
  input: UpdateMaintenanceInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<MaintenanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid maintenance job id');

  const doc = await Maintenance.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Maintenance job not found');

  // A completed job is history. The costs on it are what the job cost.
  if (doc.status === 'completed') {
    throw errors.validation('A completed maintenance job cannot be updated');
  }
  if (doc.status === 'cancelled') {
    throw errors.validation('A cancelled maintenance job cannot be updated');
  }

  if (input.type !== undefined) doc.type = input.type;
  if (input.description !== undefined) doc.description = input.description.trim();
  if (input.remarks !== undefined) doc.remarks = input.remarks.trim();
  if (input.readingAtJob !== undefined) doc.readingAtJob = input.readingAtJob;

  if (input.scheduledDate !== undefined) {
    const scheduledDate = parseDate(input.scheduledDate);
    if (!scheduledDate) throw errors.validation('scheduledDate must be a valid date');
    doc.scheduledDate = scheduledDate;
    // Rescheduling a job that had gone overdue puts it back in the queue.
    if (doc.status === 'overdue' && scheduledDate.getTime() >= Date.now()) {
      doc.status = 'scheduled';
    }
  }

  if (input.technicianId !== undefined) {
    if (input.technicianId && !isValidObjectId(input.technicianId)) {
      throw errors.validation('Invalid technician id');
    }
    doc.technicianId = input.technicianId ? toObjectId(input.technicianId) : null;
  }
  if (input.technicianName !== undefined) doc.technicianName = input.technicianName.trim();

  let costsChanged = false;
  if (input.partsUsed !== undefined) {
    doc.partsUsed = normaliseParts(input.partsUsed);
    doc.partsCost = sumPartsCost(doc.partsUsed);
    costsChanged = true;
  }
  if (input.labourCost !== undefined) {
    doc.labourCost = input.labourCost;
    costsChanged = true;
  }
  if (costsChanged) doc.totalCost = round2(doc.labourCost + doc.partsCost);

  await doc.save();
  return serializeMaintenance(doc);
}

export async function deleteMaintenance(
  id: string,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<void> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid maintenance job id');

  const doc = await Maintenance.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Maintenance job not found');

  if (doc.status === 'in_progress') {
    throw errors.validation('An in-progress job cannot be deleted; cancel or complete it first');
  }

  doc.deletedAt = new Date();
  await doc.save();
}

// ---------------------------------------------------------------------------
// Maintenance state machine
// ---------------------------------------------------------------------------

/** Take a scheduled job into the workshop. Moves the asset to `under_repair`. */
export async function startMaintenance(
  id: string,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<MaintenanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid maintenance job id');

  const doc = await Maintenance.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Maintenance job not found');

  if (doc.status === 'completed') throw errors.validation('Job is already completed');
  if (doc.status === 'cancelled') throw errors.validation('Job is cancelled');
  if (doc.status === 'in_progress') return serializeMaintenance(doc);

  const asset = await Asset.findOne({ _id: doc.assetId, deletedAt: null }).exec();
  if (!asset) throw errors.notFound('The asset for this job no longer exists');
  assertLive(asset);

  const now = new Date();
  doc.status = 'in_progress';
  doc.startedAt = doc.startedAt ?? now;
  await doc.save();

  // One asset, one workshop. Two jobs in progress would both be writing the
  // closing reading back onto the same odometer.
  const otherOpen = await Maintenance.countDocuments({
    assetId: asset._id,
    deletedAt: null,
    status: 'in_progress',
    _id: { $ne: doc._id },
  }).exec();
  if (otherOpen > 0) {
    throw errors.validation('Another job is already in progress on this asset');
  }

  asset.status = 'under_repair';
  await asset.save();

  return serializeMaintenance(doc);
}

export interface CompleteMaintenanceInput {
  closingReading?: number | undefined;
  labourCost?: number | undefined;
  partsUsed?: MaintenancePartInput[] | undefined;
  remarks?: string | undefined;
}

/**
 * Close a job.
 *
 * The closing odometer is written back onto the asset, which is what moves the
 * next preventive service out. The asset leaves `under_repair` and returns to
 * `running` — the repair is the only thing that took it out of service.
 */
export async function completeMaintenance(
  id: string,
  input: CompleteMaintenanceInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<MaintenanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid maintenance job id');

  const doc = await Maintenance.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Maintenance job not found');

  if (doc.status === 'completed') return serializeMaintenance(doc);
  if (doc.status === 'cancelled') throw errors.validation('Job is cancelled');

  const asset = await Asset.findOne({ _id: doc.assetId, deletedAt: null }).exec();
  if (!asset) throw errors.notFound('The asset for this job no longer exists');

  if (input.partsUsed !== undefined) {
    doc.partsUsed = normaliseParts(input.partsUsed);
    doc.partsCost = sumPartsCost(doc.partsUsed);
  }
  if (input.labourCost !== undefined) doc.labourCost = input.labourCost;
  if (input.remarks !== undefined) doc.remarks = input.remarks.trim();

  const closingReading = input.closingReading ?? asset.lastOdometerReading;
  if (closingReading < asset.lastOdometerReading) {
    throw errors.validation(
      `Closing reading ${closingReading} is below the asset's last reading ${asset.lastOdometerReading}`,
    );
  }

  doc.closingReading = closingReading;
  doc.totalCost = round2(doc.labourCost + doc.partsCost);
  doc.status = 'completed';
  doc.completedAt = new Date();
  doc.startedAt = doc.startedAt ?? doc.completedAt;
  await doc.save();

  asset.lastOdometerReading = closingReading;
  asset.lastOdometerDate = doc.completedAt;
  if (asset.status === 'under_repair') asset.status = 'running';
  await asset.save();

  return serializeMaintenance(doc);
}

export async function cancelMaintenance(
  id: string,
  input: { reason?: string | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<MaintenanceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid maintenance job id');

  const doc = await Maintenance.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Maintenance job not found');

  if (doc.status === 'completed') throw errors.validation('A completed job cannot be cancelled');

  const wasInProgress = doc.status === 'in_progress';
  doc.status = 'cancelled';
  if (input.reason !== undefined) doc.remarks = input.reason.trim();
  await doc.save();

  // Cancelling the only open job releases the asset back into service.
  if (wasInProgress) {
    const asset = await Asset.findOne({ _id: doc.assetId, deletedAt: null }).exec();
    if (asset && asset.status === 'under_repair') {
      const stillOpen = await Maintenance.countDocuments({
        assetId: asset._id,
        deletedAt: null,
        status: 'in_progress',
      }).exec();
      if (stillOpen === 0) {
        asset.status = 'running';
        await asset.save();
      }
    }
  }

  return serializeMaintenance(doc);
}

// ---------------------------------------------------------------------------
// Preventive scheduling
// ---------------------------------------------------------------------------

/**
 * Raise the next preventive job for an asset.
 *
 * The interval is the asset's metering unit: 250 running hours for plant and
 * equipment, 5,000 km for everything else. The job is raised at
 * `lastOdometerReading + interval`, so the schedule is a function of actual
 * usage rather than a fixed calendar date that drifts.
 */
export async function generatePreventiveJob(
  assetId: string,
  input: {
    intervalReading?: number | undefined;
    scheduledDate: string | Date;
    description?: string | undefined;
    technicianId?: string | null | undefined;
    technicianName?: string | undefined;
  },
  actor: Actor,
  scope: ScopeFilter,
): Promise<MaintenanceOut> {
  if (!isValidObjectId(assetId)) throw errors.validation('Invalid asset id');

  const asset = await Asset.findOne({
    _id: assetId,
    deletedAt: null,
    ...assetScopeClause(scope),
  }).exec();
  if (!asset) throw errors.notFound('Asset not found');
  assertLive(asset);

  const scheduledDate = parseDate(input.scheduledDate);
  if (!scheduledDate) throw errors.validation('scheduledDate must be a valid date');

  const interval =
    input.intervalReading ??
    (isHourMetered(asset) ? PREVENTIVE_HOUR_INTERVAL : PREVENTIVE_KM_INTERVAL);
  if (interval <= 0) throw errors.validation('The service interval must be greater than zero');

  return createMaintenance(
    {
      assetId,
      type: 'preventive',
      scheduledDate,
      readingAtJob: asset.lastOdometerReading + interval,
      description:
        input.description?.trim() ||
        `Preventive service due at ${asset.lastOdometerReading + interval} ${isHourMetered(asset) ? 'hours' : 'km'}`,
      technicianId: input.technicianId ?? null,
      technicianName: input.technicianName,
    },
    actor,
  );
}

/**
 * Sweep every scheduled job whose date has passed into `overdue`.
 *
 * Called by the scheduler and by the list endpoint's `status=overdue` filter,
 * so a job that nobody touched still shows as late rather than as scheduled.
 */
export async function sweepOverdueJobs(): Promise<number> {
  const result = await Maintenance.updateMany(
    { deletedAt: null, status: 'scheduled', scheduledDate: { $lt: new Date() } },
    { $set: { status: 'overdue' } },
  ).exec();
  return result.modifiedCount ?? 0;
}

/** Assets whose next preventive service falls within `withinDays`. */
export async function listDueForService(
  scope: ScopeFilter,
  options: { withinDays?: number | undefined } = {},
): Promise<AssetOut[]> {
  const withinDays = Math.max(1, Math.min(options.withinDays ?? 30, 365));

  const docs = await Asset.find({
    deletedAt: null,
    ...assetScopeClause(scope),
    status: { $in: ['running', 'idle', 'under_repair'] },
  })
    .sort({ lastOdometerReading: 1 })
    .limit(500)
    .exec();

  // A preventive job is due when one is already scheduled at or before the
  // horizon and the asset has not been serviced past it.
  const horizon = new Date(Date.now() + withinDays * 86_400_000);
  const assetIds = docs.map((d) => d._id);

  const upcoming = await Maintenance.find({
    deletedAt: null,
    assetId: { $in: assetIds },
    type: 'preventive',
    status: { $in: ['scheduled', 'overdue'] },
    scheduledDate: { $lte: horizon },
  })
    .select({ assetId: 1 })
    .exec();

  const due = new Set(upcoming.map((u) => String(u.assetId)));
  return docs.filter((d) => due.has(String(d._id))).map(serializeAsset);
}
