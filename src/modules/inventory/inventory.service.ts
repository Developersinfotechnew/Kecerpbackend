import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { Spare, type ISpare } from './spare.model.js';
import { Issue, type IIssue, type IIssueLine, type IssueStatus } from './issue.model.js';

/**
 * Inventory service layer for Spares and Issues.
 *
 * `stockOnHand` is the single source of truth for the store. The spare
 * master is adjusted through two paths:
 *
 *   - `adjust` — a physical stock take or correction, booked as an
 *     `adjustment` movement.
 *   - `markIssued` / `markReturned` — the issue flow. Issuing deducts stock
 *     and books the movement; returning adds it back. The movement is a
 *     ledger entry, so the balance is always recoverable from history.
 *
 * Mongo has no multi-document transactions here, so `markIssued` uses
 * compensation: if a line fails mid-way, the already-updated spares are
 * restored before the error is rethrown.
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

function scopeClause(scope: ScopeFilter): Record<string, unknown> {
  if (scope.all) return {};
  const ids = (scope.ids ?? [])
    .filter((id) => isValidObjectId(id))
    .map((id) => toObjectId(id));
  return { projectId: { $in: ids } };
}

/** Spares live at the company level, not the project level. */
function spareScopeClause(scope: ScopeFilter): Record<string, unknown> {
  void scope;
  return {};
}

// ---------------------------------------------------------------------------
// Spare
// ---------------------------------------------------------------------------

export interface SpareMovementOut {
  date: Date;
  type: ISpare['movements'][number]['type'];
  reference: string;
  quantity: number;
  balanceAfter: number;
  rate: number;
  amount: number;
  projectId: string | null;
  remarks: string;
}

export interface SpareOut {
  id: string;
  spareCode: string;
  name: string;
  description: string;
  category: string;
  unit: string;
  reorderLevel: number;
  eoq: number;
  stockOnHand: number;
  avgCost: number;
  movements: SpareMovementOut[];
  preferredSupplierId: string | null;
  preferredSupplierName: string;
  createdAt: Date;
  updatedAt: Date;
}

function serializeSpare(doc: ISpare): SpareOut {
  return {
    id: String(doc._id),
    spareCode: doc.spareCode,
    name: doc.name,
    description: doc.description,
    category: doc.category,
    unit: doc.unit,
    reorderLevel: doc.reorderLevel,
    eoq: doc.eoq,
    stockOnHand: doc.stockOnHand,
    avgCost: doc.avgCost,
    movements: doc.movements.map((m) => ({
      date: m.date,
      type: m.type,
      reference: m.reference,
      quantity: m.quantity,
      balanceAfter: m.balanceAfter,
      rate: m.rate,
      amount: m.amount,
      projectId: m.projectId ? String(m.projectId) : null,
      remarks: m.remarks,
    })),
    preferredSupplierId: doc.preferredSupplierId ? String(doc.preferredSupplierId) : null,
    preferredSupplierName: doc.preferredSupplierName,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export interface ListSparesOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  category?: string | undefined;
  /** Spares at or below their reorder level. */
  lowStock?: boolean | undefined;
}

export async function listSpares(
  scope: ScopeFilter,
  options: ListSparesOptions = {},
): Promise<{ items: SpareOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...spareScopeClause(scope) };

  if (options.category) filter.category = options.category;

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$and = [
      {
        $or: [
          { spareCode: rx },
          { name: rx },
          { category: rx },
          { preferredSupplierName: rx },
        ],
      },
    ];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Spare.find(filter).sort({ name: 1 }).skip(skip).limit(limit).exec(),
    Spare.countDocuments(filter).exec(),
  ]);

  let items = docs.map(serializeSpare);
  if (options.lowStock) {
    items = items.filter((s) => s.stockOnHand <= s.reorderLevel);
  }

  return { items, total };
}

export async function getSpare(id: string, scope: ScopeFilter): Promise<SpareOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid spare id');

  const doc = await Spare.findOne({ _id: id, deletedAt: null }).exec();
  if (!doc) throw errors.notFound('Spare not found');

  return serializeSpare(doc);
}

export interface CreateSpareInput {
  spareCode?: string | undefined;
  name: string;
  description?: string | undefined;
  category?: string | undefined;
  unit?: string | undefined;
  reorderLevel?: number | undefined;
  eoq?: number | undefined;
  stockOnHand?: number | undefined;
  avgCost?: number | undefined;
  preferredSupplierId?: string | null | undefined;
  preferredSupplierName?: string | undefined;
}

export async function createSpare(input: CreateSpareInput, _actor: Actor): Promise<SpareOut> {
  if (!input.name?.trim()) throw errors.validation('Spare name is required');
  if (!input.spareCode?.trim()) throw errors.validation('Spare code is required');

  if (input.preferredSupplierId && !isValidObjectId(input.preferredSupplierId)) {
    throw errors.validation('Invalid preferred supplier id');
  }

  const now = new Date();
  const stockOnHand = input.stockOnHand ?? 0;

  const doc = await Spare.create({
    spareCode: input.spareCode.trim().toUpperCase(),
    name: input.name.trim(),
    description: input.description?.trim() ?? '',
    category: input.category?.trim() ?? '',
    unit: input.unit?.trim() || 'each',
    reorderLevel: input.reorderLevel ?? 0,
    eoq: input.eoq ?? 0,
    stockOnHand,
    avgCost: input.avgCost ?? 0,
    movements:
      stockOnHand > 0
        ? [
            {
              date: now,
              type: 'adjustment' as const,
              reference: 'Opening balance',
              quantity: stockOnHand,
              balanceAfter: stockOnHand,
              rate: input.avgCost ?? 0,
              amount: stockOnHand * (input.avgCost ?? 0),
              projectId: null,
              remarks: 'Opening stock',
            },
          ]
        : [],
    preferredSupplierId: input.preferredSupplierId ? toObjectId(input.preferredSupplierId) : null,
    preferredSupplierName: input.preferredSupplierName?.trim() ?? '',
    deletedAt: null,
  });

  return serializeSpare(doc);
}

export interface UpdateSpareInput {
  description?: string | undefined;
  category?: string | undefined;
  unit?: string | undefined;
  reorderLevel?: number | undefined;
  eoq?: number | undefined;
  avgCost?: number | undefined;
  preferredSupplierId?: string | null | undefined;
  preferredSupplierName?: string | undefined;
}

export async function updateSpare(
  id: string,
  input: UpdateSpareInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<SpareOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid spare id');

  const doc = await Spare.findOne({ _id: id, deletedAt: null }).exec();
  if (!doc) throw errors.notFound('Spare not found');

  if (input.description !== undefined) doc.description = input.description.trim();
  if (input.category !== undefined) doc.category = input.category.trim();
  if (input.unit !== undefined) doc.unit = input.unit.trim() || 'each';
  if (input.reorderLevel !== undefined) doc.reorderLevel = input.reorderLevel;
  if (input.eoq !== undefined) doc.eoq = input.eoq;
  if (input.avgCost !== undefined) doc.avgCost = input.avgCost;

  if (input.preferredSupplierId !== undefined) {
    if (input.preferredSupplierId && !isValidObjectId(input.preferredSupplierId)) {
      throw errors.validation('Invalid preferred supplier id');
    }
    doc.preferredSupplierId = input.preferredSupplierId
      ? toObjectId(input.preferredSupplierId)
      : null;
  }
  if (input.preferredSupplierName !== undefined) {
    doc.preferredSupplierName = input.preferredSupplierName.trim();
  }

  await doc.save();
  return serializeSpare(doc);
}

/**
 * Book a physical adjustment to stock on hand.
 *
 * The adjustment is an absolute target, not a delta: the caller states what
 * the count shows, and the movement records the difference. The audit trail
 * is the movement entry itself.
 */
export async function adjustSpare(
  id: string,
  input: { adjustedQty: number; remarks?: string | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<SpareOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid spare id');
  if (!Number.isFinite(input.adjustedQty) || input.adjustedQty < 0) {
    throw errors.validation('adjustedQty must be zero or more');
  }

  const doc = await Spare.findOne({ _id: id, deletedAt: null }).exec();
  if (!doc) throw errors.notFound('Spare not found');

  const delta = input.adjustedQty - doc.stockOnHand;
  if (delta === 0) return serializeSpare(doc);

  doc.stockOnHand = input.adjustedQty;
  doc.movements.push({
    date: new Date(),
    type: 'adjustment',
    reference: '',
    quantity: delta,
    balanceAfter: input.adjustedQty,
    rate: doc.avgCost,
    amount: delta * doc.avgCost,
    projectId: null,
    remarks: input.remarks?.trim() || 'Stock adjustment',
  });
  await doc.save();

  return serializeSpare(doc);
}

// ---------------------------------------------------------------------------
// Issue
// ---------------------------------------------------------------------------

export interface IssueLineOut {
  spareId: string;
  spareName: string;
  spareCode: string;
  unit: string;
  requestedQty: number;
  issuedQty: number;
  returnedQty: number;
  rate: number;
  amount: number;
}

export interface IssueOut {
  id: string;
  issueNo: string;
  projectId: string | null;
  clientId: string | null;
  maintenanceJobId: string | null;
  requestedBy: string;
  issuedBy: string;
  issuedAt: Date | null;
  lines: IssueLineOut[];
  totalAmount: number;
  status: IssueStatus;
  createdAt: Date;
  updatedAt: Date;
}

function serializeIssue(doc: IIssue): IssueOut {
  return {
    id: String(doc._id),
    issueNo: doc.issueNo,
    projectId: doc.projectId ? String(doc.projectId) : null,
    clientId: doc.clientId ? String(doc.clientId) : null,
    maintenanceJobId: doc.maintenanceJobId ? String(doc.maintenanceJobId) : null,
    requestedBy: doc.requestedBy,
    issuedBy: doc.issuedBy,
    issuedAt: doc.issuedAt,
    lines: doc.lines.map((l) => ({
      spareId: String(l.spareId),
      spareName: l.spareName,
      spareCode: l.spareCode,
      unit: l.unit,
      requestedQty: l.requestedQty,
      issuedQty: l.issuedQty,
      returnedQty: l.returnedQty,
      rate: l.rate,
      amount: l.amount,
    })),
    totalAmount: doc.totalAmount,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export interface ListIssuesOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  status?: IssueStatus | undefined;
  projectId?: string | undefined;
  maintenanceJobId?: string | undefined;
}

export async function listIssues(
  scope: ScopeFilter,
  options: ListIssuesOptions = {},
): Promise<{ items: IssueOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.maintenanceJobId && isValidObjectId(options.maintenanceJobId)) {
    filter.maintenanceJobId = toObjectId(options.maintenanceJobId);
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$and = [
      {
        $or: [
          { issueNo: rx },
          { requestedBy: rx },
          { issuedBy: rx },
          { 'lines.spareName': rx },
          { 'lines.spareCode': rx },
        ],
      },
    ];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Issue.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Issue.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeIssue), total };
}

export async function getIssue(id: string, scope: ScopeFilter): Promise<IssueOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid issue id');

  const doc = await Issue.findOne({ _id: id, deletedAt: null, ...scopeClause(scope) }).exec();
  if (!doc) throw errors.notFound('Issue not found');

  return serializeIssue(doc);
}

/**
 * Issue line input. The spare's identity is resolved from the spare master,
 * so a caller cannot issue against a phantom item.
 */
export interface IssueLineInput {
  spareId: string;
  requestedQty: number;
  issuedQty?: number | undefined;
  rate?: number | undefined;
}

export interface CreateIssueInput {
  issueNo?: string | undefined;
  projectId?: string | null | undefined;
  clientId?: string | null | undefined;
  maintenanceJobId?: string | null | undefined;
  requestedBy?: string | undefined;
  lines: IssueLineInput[];
}

function normaliseLines(raw: unknown): IssueLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw errors.validation('An issue needs at least one line');
  }
  return raw.map((entry) => {
    const l = entry as Record<string, unknown>;
    const spareId = String(l.spareId ?? '');
    if (!isValidObjectId(spareId)) throw errors.validation('Invalid spare id on a line');
    return {
      spareId,
      requestedQty: Number(l.requestedQty ?? 0),
      issuedQty: l.issuedQty !== undefined ? Number(l.issuedQty) : undefined,
      rate: l.rate !== undefined ? Number(l.rate) : undefined,
    };
  });
}

export async function createIssue(input: CreateIssueInput, actor: Actor): Promise<IssueOut> {
  const lines = normaliseLines(input.lines);

  const now = new Date();
  const doc = await Issue.create({
    issueNo: input.issueNo?.trim().toUpperCase() || `SI-${now.getTime()}`,
    projectId: input.projectId ? toObjectId(input.projectId) : null,
    clientId: input.clientId ? toObjectId(input.clientId) : null,
    maintenanceJobId: input.maintenanceJobId ? toObjectId(input.maintenanceJobId) : null,
    requestedBy: input.requestedBy?.trim() ?? actor.name,
    issuedBy: '',
    issuedAt: null,
    lines: [],
    totalAmount: 0,
    status: 'draft',
    deletedAt: null,
  });

  // Load spares and attach the snapshot lines. The stock check happens at
  // issue time, not at draft time, so a draft can be raised against stock
  // that arrives later.
  const builtLines = await buildLines(
    lines.map((l) => ({ ...l, requestedQty: l.requestedQty || 1 })),
  );
  doc.lines = builtLines;
  doc.totalAmount =
    Math.round(builtLines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;
  await doc.save();

  return serializeIssue(doc);
}

/**
 * Snapshot the spare master onto a draft's lines: code, name, unit and rate
 * (falling back to the spare's average cost when the line did not carry one).
 */
async function buildLines(lines: IssueLineInput[]): Promise<IIssueLine[]> {
  const results: IIssueLine[] = [];
  for (const line of lines) {
    const spare = await Spare.findOne({ _id: line.spareId, deletedAt: null }).exec();
    if (!spare) throw errors.notFound(`Spare ${line.spareId} not found`);

    const rate = line.rate ?? spare.avgCost;
    const amount = Math.round(line.requestedQty * rate * 100) / 100;
    results.push({
      spareId: spare._id,
      spareName: spare.name,
      spareCode: spare.spareCode,
      unit: spare.unit,
      requestedQty: line.requestedQty,
      issuedQty: line.issuedQty ?? line.requestedQty,
      returnedQty: 0,
      rate,
      amount,
    });
  }
  return results;
}

export interface UpdateIssueInput {
  projectId?: string | null | undefined;
  clientId?: string | null | undefined;
  maintenanceJobId?: string | null | undefined;
  requestedBy?: string | undefined;
  lines?: IssueLineInput[] | undefined;
}

export async function updateIssue(
  id: string,
  input: UpdateIssueInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<IssueOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid issue id');

  const doc = await Issue.findOne({ _id: id, deletedAt: null, ...scopeClause(scope) }).exec();
  if (!doc) throw errors.notFound('Issue not found');

  // Lines and totals are only editable on a draft. Once issued, the line
  // quantities are history.
  if (doc.status !== 'draft' && doc.status !== 'cancelled') {
    if (input.lines !== undefined) {
      throw errors.validation('Lines on an issued issue cannot be changed');
    }
  }

  if (input.requestedBy !== undefined) doc.requestedBy = input.requestedBy.trim();

  if (input.projectId !== undefined) {
    if (input.projectId && !isValidObjectId(input.projectId)) {
      throw errors.validation('Invalid project id');
    }
    doc.projectId = input.projectId ? toObjectId(input.projectId) : null;
  }
  if (input.clientId !== undefined) {
    if (input.clientId && !isValidObjectId(input.clientId)) {
      throw errors.validation('Invalid client id');
    }
    doc.clientId = input.clientId ? toObjectId(input.clientId) : null;
  }
  if (input.maintenanceJobId !== undefined) {
    if (input.maintenanceJobId && !isValidObjectId(input.maintenanceJobId)) {
      throw errors.validation('Invalid maintenance job id');
    }
    doc.maintenanceJobId = input.maintenanceJobId ? toObjectId(input.maintenanceJobId) : null;
  }

  if (input.lines !== undefined) {
    const lines = normaliseLines(input.lines);
    const builtLines = await buildLines(
      lines.map((l) => ({ ...l, requestedQty: l.requestedQty || 1 })),
    );
    doc.lines = builtLines;
    doc.totalAmount =
      Math.round(builtLines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;
  }

  await doc.save();
  return serializeIssue(doc);
}

/**
 * Issue a draft.
 *
 * Stock is checked line by line against `stockOnHand`. If any line exceeds
 * what is on hand, nothing is written and the issue stays a draft. The
 * deduct-and-book runs in a single pass, so a partial failure (a stock read
 * that is right but a subsequent write that throws) is compensated by
 * restoring every spare already updated.
 */
export async function markIssued(
  id: string,
  actor: Actor,
  scope: ScopeFilter,
): Promise<IssueOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid issue id');

  const doc = await Issue.findOne({ _id: id, deletedAt: null, ...scopeClause(scope) }).exec();
  if (!doc) throw errors.notFound('Issue not found');

  if (doc.status === 'issued') throw errors.validation('Issue is already issued');
  if (doc.status === 'returned') throw errors.validation('Issue has been returned and cannot be re-issued');
  if (doc.status === 'cancelled') throw errors.validation('Issue is cancelled');

  if (doc.lines.length === 0) {
    throw errors.validation('An issue needs at least one line to be issued');
  }

  // Load all spares first and verify the whole issue fits before touching
  // anything, so a failure is clean: no stock has moved.
  const spareIds = doc.lines.map((l) => l.spareId);
  const spares = await Promise.all(
    spareIds.map((spareId) =>
      Spare.findOne({ _id: spareId, deletedAt: null }).exec(),
    ),
  );

  // The stock check and the deduction share the loaded spares. `spares`
  // holds `ISpare | null`, but the check below proves every slot is filled,
  // so the deduction loop is typed on the non-null view.
  const loaded = spares as ISpare[];
  const lineList = doc.lines;
  for (let i = 0; i < lineList.length; i++) {
    const line = lineList[i]!;
    const spare = spares[i];
    if (!spare) throw errors.notFound(`Spare ${line.spareCode} no longer exists`);
    if (line.issuedQty > spare.stockOnHand) {
      throw errors.validation(
        `Not enough stock for ${spare.name}: ${line.issuedQty} requested, ${spare.stockOnHand} on hand`,
      );
    }
  }

  // Deduct and book each movement. Compensation list in case a later write
  // fails.
  const applied: { spare: ISpare; previous: number }[] = [];
  try {
    for (let i = 0; i < lineList.length; i++) {
      const line = lineList[i]!;
      const spare = loaded[i]!;
      const previous = spare.stockOnHand;

      spare.stockOnHand = previous - line.issuedQty;
      spare.movements.push({
        date: new Date(),
        type: 'issue',
        reference: doc.issueNo,
        quantity: -line.issuedQty,
        balanceAfter: spare.stockOnHand,
        rate: line.rate,
        amount: line.issuedQty * line.rate,
        projectId: doc.projectId,
        remarks: `Issued against ${doc.issueNo}`,
      });
      await spare.save();
      applied.push({ spare, previous });
    }
  } catch (err) {
    // Roll back the spares already updated so the store is not left
    // understated for an issue that did not complete.
    for (const entry of applied) {
      entry.spare.stockOnHand = entry.previous;
      entry.spare.movements.pop();
      await entry.spare.save();
    }
    throw err;
  }

  doc.issuedBy = actor.name;
  doc.issuedAt = new Date();
  doc.totalAmount =
    Math.round(doc.lines.reduce((sum, l) => sum + l.issuedQty * l.rate, 0) * 100) / 100;
  doc.status = 'issued';
  await doc.save();

  return serializeIssue(doc);
}

/**
 * Return issued stock.
 *
 * Each line carries its own `returnedQty`; the sum per spare is added back
 * to `stockOnHand` and booked as a `return` movement. The issue becomes
 * `returned` — a terminal state, because a returned set of goods does not
 * go back into the shelf of a live issue.
 */
export async function markReturned(
  id: string,
  input: { lines?: { spareId: string; returnedQty: number }[] | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<IssueOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid issue id');

  const doc = await Issue.findOne({ _id: id, deletedAt: null, ...scopeClause(scope) }).exec();
  if (!doc) throw errors.notFound('Issue not found');

  if (doc.status !== 'issued') {
    throw errors.validation('Only an issued issue can be returned');
  }

  const returnsBySpare = new Map<string, number>();
  if (Array.isArray(input?.lines)) {
    for (const line of input.lines) {
      const qty = Number(line.returnedQty ?? 0);
      if (!isValidObjectId(line.spareId)) throw errors.validation('Invalid spare id on a return line');
      if (qty < 0) throw errors.validation('returnedQty must be zero or more');
      returnsBySpare.set(line.spareId, (returnsBySpare.get(line.spareId) ?? 0) + qty);
    }
  } else {
    // No lines given: return the full issued quantity on every line.
    for (const line of doc.lines) {
      returnsBySpare.set(
        String(line.spareId),
        (returnsBySpare.get(String(line.spareId)) ?? 0) + line.issuedQty,
      );
    }
  }

  // Deduct from the line records.
  for (const line of doc.lines) {
    const key = String(line.spareId);
    const ret = returnsBySpare.get(key) ?? 0;
    if (ret > line.issuedQty) {
      throw errors.validation(
        `Cannot return more than was issued for ${line.spareName}: ${ret} > ${line.issuedQty}`,
      );
    }
    line.returnedQty = ret;
  }

  // Add stock back and book the movement.
  for (const [spareId, qty] of returnsBySpare.entries()) {
    if (qty === 0) continue;
    const spare = await Spare.findOne({ _id: spareId, deletedAt: null }).exec();
    if (!spare) throw errors.notFound(`Spare ${spareId} no longer exists`);

    spare.stockOnHand += qty;
    const line = doc.lines.find((l) => String(l.spareId) === spareId);
    spare.movements.push({
      date: new Date(),
      type: 'return',
      reference: doc.issueNo,
      quantity: qty,
      balanceAfter: spare.stockOnHand,
      rate: line?.rate ?? 0,
      amount: qty * (line?.rate ?? 0),
      projectId: doc.projectId,
      remarks: `Returned against ${doc.issueNo}`,
    });
    await spare.save();
  }

  doc.status = 'returned';
  await doc.save();

  return serializeIssue(doc);
}
