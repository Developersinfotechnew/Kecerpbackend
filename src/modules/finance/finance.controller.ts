import { Types } from 'mongoose';
import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { scopeProjects } from '../admin/authz.middleware.js';
import type { Actor, ListGrnsOptions, ListInvoicesOptions, ListPaymentsOptions } from './finance.service.js';
import {
  createGrn,
  createInvoice,
  createPayment,
  deleteGrn,
  getGrn,
  getInvoice,
  getPayment,
  listGrns,
  listInvoices,
  listPayments,
  updateGrn,
  updateInvoice,
  updatePayment,
} from './finance.service.js';
import type { IGRNLine } from './grn.model.js';

/**
 * Finance controllers.
 *
 * Thin controllers following the project/records pattern:
 *   1. Authenticate — req.user must exist
 *   2. Scope filter — from req.user via scopeProjects()
 *   3. Parse body/query — validated in the service layer
 *   4. Delegate to service
 *   5. Return { ok: true, data: ... }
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

/**
 * Coerces a raw request line into a GRN line.
 *
 * `amount` is derived here, never read from the body, so a client cannot
 * invoice for a quantity it did not accept. The rate is whatever the line
 * carried, converted to a number; the service stores the product.
 */
function toGRNLine(raw: Record<string, unknown>): Omit<IGRNLine, 'amount'> {
  const poId = String(raw.poId ?? '');
  if (!Types.ObjectId.isValid(poId)) throw errors.validation('Invalid PO reference on a line');

  return {
    poId: new Types.ObjectId(poId),
    poLineNo: Number(raw.poLineNo ?? 1),
    item: String(raw.item ?? ''),
    unit: String(raw.unit ?? ''),
    orderedQty: Number(raw.orderedQty ?? 0),
    receivedQty: Number(raw.receivedQty ?? 0),
    acceptedQty: Number(raw.acceptedQty ?? 0),
    rejectedQty: Number(raw.rejectedQty ?? 0),
    rate: Number(raw.rate ?? 0),
    rejectionReason: String(raw.rejectionReason ?? ''),
  };
}

function toGRNLines(raw: unknown): Omit<IGRNLine, 'amount'>[] {
  if (!Array.isArray(raw)) throw errors.validation('lines must be an array');
  return raw.map((l) => toGRNLine(l as Record<string, unknown>));
}

// ---------------------------------------------------------------------------
// GRN
// ---------------------------------------------------------------------------

export async function listGrnsController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListGrnsOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
  };

  const result = await listGrns(scope, options);
  res.json({ ok: true, data: result });
}

export async function getGrnController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const grn = await getGrn(param(req, 'id'), scope);
  res.json({ ok: true, data: grn });
}

export async function createGrnController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const grn = await createGrn(
    {
      grnNo: typeof body.grnNo === 'string' ? body.grnNo : undefined,
      projectId: String(body.projectId ?? ''),
      clientId: String(body.clientId ?? ''),
      supplierId: String(body.supplierId ?? ''),
      supplierName: String(body.supplierName ?? ''),
      poId: String(body.poId ?? ''),
      poNo: String(body.poNo ?? ''),
      receiptDate: (body.receiptDate ?? new Date()) as string | Date,
      challanNo: typeof body.challanNo === 'string' ? body.challanNo : undefined,
      invoiceNo: typeof body.invoiceNo === 'string' ? body.invoiceNo : undefined,
      lines: toGRNLines(body.lines),
      receivedBy: typeof body.receivedBy === 'string' ? body.receivedBy : undefined,
      inspectedBy: typeof body.inspectedBy === 'string' ? body.inspectedBy : undefined,
      status:
        typeof body.status === 'string'
          ? (body.status as 'draft' | 'inspected' | 'accepted' | 'rejected' | 'closed')
          : undefined,
    },
    actor,
  );

  res.status(201).json({ ok: true, data: grn });
}

export async function updateGrnController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const grn = await updateGrn(
    param(req, 'id'),
    {
      receiptDate: (body.receiptDate ?? undefined) as string | Date | undefined,
      challanNo: typeof body.challanNo === 'string' ? body.challanNo : undefined,
      invoiceNo: typeof body.invoiceNo === 'string' ? body.invoiceNo : undefined,
      lines: body.lines !== undefined ? toGRNLines(body.lines) : undefined,
      receivedBy: typeof body.receivedBy === 'string' ? body.receivedBy : undefined,
      inspectedBy: typeof body.inspectedBy === 'string' ? body.inspectedBy : undefined,
      status:
        typeof body.status === 'string'
          ? (body.status as 'draft' | 'inspected' | 'accepted' | 'rejected' | 'closed')
          : undefined,
    },
    actor,
    scope,
  );

  res.json({ ok: true, data: grn });
}

export async function deleteGrnController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const id = param(req, 'id');

  await deleteGrn(id, actor, scope);
  res.json({ ok: true, data: { id } });
}

// ---------------------------------------------------------------------------
// Payment
// ---------------------------------------------------------------------------

export async function listPaymentsController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListPaymentsOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    supplierId: typeof req.query.supplierId === 'string' ? req.query.supplierId : undefined,
  };

  const result = await listPayments(scope, options);
  res.json({ ok: true, data: result });
}

export async function getPaymentController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const payment = await getPayment(param(req, 'id'), scope);
  res.json({ ok: true, data: payment });
}

export async function createPaymentController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const payment = await createPayment(
    {
      paymentNo: typeof body.paymentNo === 'string' ? body.paymentNo : undefined,
      projectId: String(body.projectId ?? ''),
      clientId: String(body.clientId ?? ''),
      supplierId: String(body.supplierId ?? ''),
      supplierName: String(body.supplierName ?? ''),
      poId: body.poId ? String(body.poId) : null,
      grnId: body.grnId ? String(body.grnId) : null,
      invoiceId: body.invoiceId ? String(body.invoiceId) : null,
      invoiceNo: String(body.invoiceNo ?? ''),
      invoiceDate: (body.invoiceDate ?? new Date()) as string | Date,
      invoiceAmount: Number(body.invoiceAmount ?? 0),
      amount: Number(body.amount ?? 0),
      retention: body.retention !== undefined ? Number(body.retention) : undefined,
      retentionReleased:
        body.retentionReleased !== undefined ? Number(body.retentionReleased) : undefined,
      paymentMode: typeof body.paymentMode === 'string' ? (body.paymentMode as never) : undefined,
      paymentRef: typeof body.paymentRef === 'string' ? body.paymentRef : undefined,
      paymentDate: (body.paymentDate ?? null) as string | Date | null,
      status: typeof body.status === 'string' ? (body.status as never) : undefined,
    },
    actor,
  );

  res.status(201).json({ ok: true, data: payment });
}

export async function updatePaymentController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const payment = await updatePayment(
    param(req, 'id'),
    {
      invoiceNo: typeof body.invoiceNo === 'string' ? body.invoiceNo : undefined,
      invoiceDate: (body.invoiceDate ?? undefined) as string | Date | undefined,
      invoiceAmount: body.invoiceAmount !== undefined ? Number(body.invoiceAmount) : undefined,
      amount: body.amount !== undefined ? Number(body.amount) : undefined,
      retention: body.retention !== undefined ? Number(body.retention) : undefined,
      retentionReleased:
        body.retentionReleased !== undefined ? Number(body.retentionReleased) : undefined,
      paymentMode: typeof body.paymentMode === 'string' ? (body.paymentMode as never) : undefined,
      paymentRef: typeof body.paymentRef === 'string' ? body.paymentRef : undefined,
      paymentDate: body.paymentDate !== undefined ? ((body.paymentDate ?? null) as string | Date | null) : undefined,
      approvedBy: typeof body.approvedBy === 'string' ? body.approvedBy : undefined,
      status: typeof body.status === 'string' ? (body.status as never) : undefined,
    },
    actor,
    scope,
  );

  res.json({ ok: true, data: payment });
}

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

export async function listInvoicesController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);

  const options: ListInvoicesOptions = {
    limit: clampInt(req.query.limit, 200, 1, 500),
    skip: clampInt(req.query.skip, 0, 0, 100_000),
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    kind:
      typeof req.query.kind === 'string'
        ? (req.query.kind as 'ra_bill' | 'milestone')
        : undefined,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    clientId: typeof req.query.clientId === 'string' ? req.query.clientId : undefined,
  };

  const result = await listInvoices(scope, options);
  res.json({ ok: true, data: result });
}

export async function getInvoiceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const invoice = await getInvoice(param(req, 'id'), scope);
  res.json({ ok: true, data: invoice });
}

export async function createInvoiceController(req: Request, res: Response): Promise<void> {
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const invoice = await createInvoice(
    {
      invoiceNo: typeof body.invoiceNo === 'string' ? body.invoiceNo : undefined,
      projectId: String(body.projectId ?? ''),
      clientId: String(body.clientId ?? ''),
      kind: typeof body.kind === 'string' ? (body.kind as 'ra_bill' | 'milestone') : undefined,
      raNo: typeof body.raNo === 'string' ? body.raNo : undefined,
      milestoneId: body.milestoneId ? String(body.milestoneId) : null,
      milestoneName: typeof body.milestoneName === 'string' ? body.milestoneName : undefined,
      invoiceDate: (body.invoiceDate ?? new Date()) as string | Date,
      dueDate: (body.dueDate ?? new Date()) as string | Date,
      grossAmount: Number(body.grossAmount ?? 0),
      retention: body.retention !== undefined ? Number(body.retention) : undefined,
      gstAmount: body.gstAmount !== undefined ? Number(body.gstAmount) : undefined,
      gstRate: body.gstRate !== undefined ? Number(body.gstRate) : undefined,
      otherDeduction:
        body.otherDeduction !== undefined ? Number(body.otherDeduction) : undefined,
      approvedBy: typeof body.approvedBy === 'string' ? body.approvedBy : undefined,
      status: typeof body.status === 'string' ? (body.status as never) : undefined,
    },
    actor,
  );

  res.status(201).json({ ok: true, data: invoice });
}

export async function updateInvoiceController(req: Request, res: Response): Promise<void> {
  const scope = readScope(req);
  const actor = actorOf(req);
  const body = req.body as Record<string, unknown>;

  const invoice = await updateInvoice(
    param(req, 'id'),
    {
      invoiceDate: (body.invoiceDate ?? undefined) as string | Date | undefined,
      dueDate: (body.dueDate ?? undefined) as string | Date | undefined,
      grossAmount: body.grossAmount !== undefined ? Number(body.grossAmount) : undefined,
      retention: body.retention !== undefined ? Number(body.retention) : undefined,
      gstAmount: body.gstAmount !== undefined ? Number(body.gstAmount) : undefined,
      gstRate: body.gstRate !== undefined ? Number(body.gstRate) : undefined,
      otherDeduction:
        body.otherDeduction !== undefined ? Number(body.otherDeduction) : undefined,
      paidAmount: body.paidAmount !== undefined ? Number(body.paidAmount) : undefined,
      approvedBy: typeof body.approvedBy === 'string' ? body.approvedBy : undefined,
      status: typeof body.status === 'string' ? (body.status as never) : undefined,
    },
    actor,
    scope,
  );

  res.json({ ok: true, data: invoice });
}
