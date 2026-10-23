import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { GRN, type IGRN, type IGRNLine } from './grn.model.js';
import { Invoice, type IInvoice, type InvoiceKind, type InvoiceStatus } from './invoice.model.js';
import { Payment, type IPayment } from './payment.model.js';

/**
 * Finance service.
 *
 * Typed service layer for GRN, Payment and Invoice. Each function is scoped to
 * the caller's project range via the `scope` filter. Functions throw AppError
 * for domain violations.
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

// ---------------------------------------------------------------------------
// Scope helpers
// ---------------------------------------------------------------------------

function scopeClause(scope: ScopeFilter): Record<string, unknown> {
  if (scope.all) return {};
  const ids = (scope.ids ?? [])
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));
  return { projectId: { $in: ids } };
}

function isValidObjectId(id: string): boolean {
  return /^[0-9a-fA-F]{24}$/.test(id.trim());
}

// ---------------------------------------------------------------------------
// GRN
// ---------------------------------------------------------------------------

export interface ListGrnsOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  status?: string | undefined;
  projectId?: string | undefined;
}

export interface GRNOut {
  id: string;
  grnNo: string;
  projectId: string;
  clientId: string;
  supplierId: string;
  supplierName: string;
  poId: string;
  poNo: string;
  receiptDate: Date;
  challanNo: string;
  invoiceNo: string;
  lines: IGRNLine[];
  totalAccepted: number;
  totalRejected: number;
  receivedBy: string;
  inspectedBy: string;
  status: IGRN['status'];
  createdAt: Date;
  updatedAt: Date;
}

function serializeGRN(doc: IGRN): GRNOut {
  return {
    id: String(doc._id),
    grnNo: doc.grnNo,
    projectId: String(doc.projectId),
    clientId: String(doc.clientId),
    supplierId: String(doc.supplierId),
    supplierName: doc.supplierName,
    poId: String(doc.poId),
    poNo: doc.poNo,
    receiptDate: doc.receiptDate,
    challanNo: doc.challanNo,
    invoiceNo: doc.invoiceNo,
    lines: doc.lines,
    totalAccepted: doc.totalAccepted,
    totalRejected: doc.totalRejected,
    receivedBy: doc.receivedBy,
    inspectedBy: doc.inspectedBy,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listGrns(
  scope: ScopeFilter,
  options: ListGrnsOptions = {},
): Promise<{ items: GRNOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$or = [{ grnNo: rx }, { supplierName: rx }, { poNo: rx }];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    GRN.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    GRN.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeGRN), total };
}

export async function getGrn(id: string, scope: ScopeFilter): Promise<GRNOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid GRN id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await GRN.findOne(filter).exec();
  if (!doc) throw errors.notFound('GRN not found');

  return serializeGRN(doc);
}

export interface CreateGRNInput {
  grnNo?: string | undefined;
  projectId: string;
  clientId: string;
  supplierId: string;
  supplierName: string;
  poId: string;
  poNo: string;
  receiptDate: string | Date;
  challanNo?: string | undefined;
  invoiceNo?: string | undefined;
  lines: Omit<IGRNLine, 'amount'>[];
  receivedBy?: string | undefined;
  inspectedBy?: string | undefined;
  status?: IGRN['status'] | undefined;
}

export interface UpdateGRNInput {
  receiptDate?: string | Date | undefined;
  challanNo?: string | undefined;
  invoiceNo?: string | undefined;
  lines?: Omit<IGRNLine, 'amount'>[] | undefined;
  receivedBy?: string | undefined;
  inspectedBy?: string | undefined;
  status?: IGRN['status'] | undefined;
}

export async function createGrn(input: CreateGRNInput, actor: Actor): Promise<GRNOut> {
  if (!isValidObjectId(input.projectId)) throw errors.validation('Invalid projectId');
  if (!isValidObjectId(input.clientId)) throw errors.validation('Invalid clientId');
  if (!isValidObjectId(input.supplierId)) throw errors.validation('Invalid supplierId');
  if (!isValidObjectId(input.poId)) throw errors.validation('Invalid poId');
  if (!input.lines || input.lines.length === 0) {
    throw errors.validation('At least one line item is required');
  }

  const doc = await GRN.create({
    grnNo: input.grnNo ?? `GRN-${Date.now()}`,
    projectId: new Types.ObjectId(input.projectId),
    clientId: new Types.ObjectId(input.clientId),
    supplierId: new Types.ObjectId(input.supplierId),
    supplierName: input.supplierName.trim(),
    poId: new Types.ObjectId(input.poId),
    poNo: input.poNo.trim(),
    receiptDate: new Date(input.receiptDate),
    challanNo: input.challanNo?.trim() ?? '',
    invoiceNo: input.invoiceNo?.trim() ?? '',
    lines: input.lines.map((l) => ({
      ...l,
      poId: new Types.ObjectId(l.poId),
      amount: l.acceptedQty * l.rate,
    })),
    totalAccepted: input.lines.reduce((sum, l) => sum + l.acceptedQty * l.rate, 0),
    totalRejected: input.lines.reduce((sum, l) => sum + l.rejectedQty * l.rate, 0),
    receivedBy: input.receivedBy?.trim() ?? '',
    inspectedBy: input.inspectedBy?.trim() ?? '',
    status: input.status ?? 'draft',
    deletedAt: null,
  });

  return serializeGRN(doc);
}

export async function updateGrn(
  id: string,
  input: UpdateGRNInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<GRNOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid GRN id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await GRN.findOne(filter).exec();
  if (!doc) throw errors.notFound('GRN not found');

  if (input.receiptDate !== undefined) doc.receiptDate = new Date(input.receiptDate);
  if (input.challanNo !== undefined) doc.challanNo = input.challanNo.trim();
  if (input.invoiceNo !== undefined) doc.invoiceNo = input.invoiceNo.trim();
  if (input.receivedBy !== undefined) doc.receivedBy = input.receivedBy.trim();
  if (input.inspectedBy !== undefined) doc.inspectedBy = input.inspectedBy.trim();
  if (input.status !== undefined) doc.status = input.status;

  if (input.lines !== undefined) {
    if (input.lines.length === 0) throw errors.validation('At least one line item is required');
    doc.lines = input.lines.map((l) => ({
      ...l,
      poId: new Types.ObjectId(l.poId),
      amount: l.acceptedQty * l.rate,
    }));
    doc.totalAccepted = input.lines.reduce((sum, l) => sum + l.acceptedQty * l.rate, 0);
    doc.totalRejected = input.lines.reduce((sum, l) => sum + l.rejectedQty * l.rate, 0);
  }

  await doc.save();
  return serializeGRN(doc);
}

export async function deleteGrn(id: string, _actor: Actor, scope: ScopeFilter): Promise<void> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid GRN id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await GRN.findOne(filter).exec();
  if (!doc) throw errors.notFound('GRN not found');

  doc.deletedAt = new Date();
  await doc.save();
}

// ---------------------------------------------------------------------------
// Payment
// ---------------------------------------------------------------------------

export interface ListPaymentsOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  status?: string | undefined;
  projectId?: string | undefined;
  supplierId?: string | undefined;
}

export interface PaymentOut {
  id: string;
  paymentNo: string;
  projectId: string;
  clientId: string;
  supplierId: string;
  supplierName: string;
  poId: string | null;
  grnId: string | null;
  invoiceId: string | null;
  invoiceNo: string;
  invoiceDate: Date;
  invoiceAmount: number;
  amount: number;
  retention: number;
  retentionReleased: number;
  paymentMode: IPayment['paymentMode'];
  paymentRef: string;
  paymentDate: Date | null;
  daysToPay: number;
  approvedBy: string;
  approvedAt: Date | null;
  status: IPayment['status'];
  createdAt: Date;
  updatedAt: Date;
}

function serializePayment(doc: IPayment): PaymentOut {
  return {
    id: String(doc._id),
    paymentNo: doc.paymentNo,
    projectId: String(doc.projectId),
    clientId: String(doc.clientId),
    supplierId: String(doc.supplierId),
    supplierName: doc.supplierName,
    poId: doc.poId ? String(doc.poId) : null,
    grnId: doc.grnId ? String(doc.grnId) : null,
    invoiceId: doc.invoiceId ? String(doc.invoiceId) : null,
    invoiceNo: doc.invoiceNo,
    invoiceDate: doc.invoiceDate,
    invoiceAmount: doc.invoiceAmount,
    amount: doc.amount,
    retention: doc.retention,
    retentionReleased: doc.retentionReleased,
    paymentMode: doc.paymentMode,
    paymentRef: doc.paymentRef,
    paymentDate: doc.paymentDate,
    daysToPay: doc.daysToPay,
    approvedBy: doc.approvedBy,
    approvedAt: doc.approvedAt,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listPayments(
  scope: ScopeFilter,
  options: ListPaymentsOptions = {},
): Promise<{ items: PaymentOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }
  if (options.supplierId && isValidObjectId(options.supplierId)) {
    filter.supplierId = new Types.ObjectId(options.supplierId);
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$or = [{ paymentNo: rx }, { supplierName: rx }, { invoiceNo: rx }];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Payment.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializePayment), total };
}

export async function getPayment(id: string, scope: ScopeFilter): Promise<PaymentOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid Payment id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Payment.findOne(filter).exec();
  if (!doc) throw errors.notFound('Payment not found');

  return serializePayment(doc);
}

export interface CreatePaymentInput {
  paymentNo?: string | undefined;
  projectId: string;
  clientId: string;
  supplierId: string;
  supplierName: string;
  poId?: string | null | undefined;
  grnId?: string | null | undefined;
  invoiceId?: string | null | undefined;
  invoiceNo: string;
  invoiceDate: string | Date;
  invoiceAmount: number;
  amount: number;
  retention?: number | undefined;
  retentionReleased?: number | undefined;
  paymentMode?: IPayment['paymentMode'] | undefined;
  paymentRef?: string | undefined;
  paymentDate?: string | Date | null | undefined;
  approvedBy?: string | undefined;
  status?: IPayment['status'] | undefined;
}

export async function createPayment(input: CreatePaymentInput, actor: Actor): Promise<PaymentOut> {
  if (!isValidObjectId(input.projectId)) throw errors.validation('Invalid projectId');
  if (!isValidObjectId(input.clientId)) throw errors.validation('Invalid clientId');
  if (!isValidObjectId(input.supplierId)) throw errors.validation('Invalid supplierId');

  const invoiceDate = new Date(input.invoiceDate);
  const paymentDate = input.paymentDate ? new Date(input.paymentDate) : null;
  const daysToPay = paymentDate
    ? Math.round((paymentDate.getTime() - invoiceDate.getTime()) / (1000 * 60 * 60 * 24))
    : 0;

  const doc = await Payment.create({
    paymentNo: input.paymentNo ?? `PAY-${Date.now()}`,
    projectId: new Types.ObjectId(input.projectId),
    clientId: new Types.ObjectId(input.clientId),
    supplierId: new Types.ObjectId(input.supplierId),
    supplierName: input.supplierName.trim(),
    poId: input.poId ? new Types.ObjectId(input.poId) : null,
    grnId: input.grnId ? new Types.ObjectId(input.grnId) : null,
    invoiceId: input.invoiceId ? new Types.ObjectId(input.invoiceId) : null,
    invoiceNo: input.invoiceNo.trim(),
    invoiceDate,
    invoiceAmount: input.invoiceAmount,
    amount: input.amount,
    retention: input.retention ?? 0,
    retentionReleased: input.retentionReleased ?? 0,
    paymentMode: input.paymentMode ?? 'neft',
    paymentRef: input.paymentRef?.trim() ?? '',
    paymentDate,
    daysToPay,
    approvedBy: input.approvedBy?.trim() ?? actor.name,
    approvedAt: input.status === 'approved' ? new Date() : null,
    status: input.status ?? 'draft',
    deletedAt: null,
  });

  return serializePayment(doc);
}

export interface UpdatePaymentInput {
  invoiceNo?: string | undefined;
  invoiceDate?: string | Date | undefined;
  invoiceAmount?: number | undefined;
  amount?: number | undefined;
  retention?: number | undefined;
  retentionReleased?: number | undefined;
  paymentMode?: IPayment['paymentMode'] | undefined;
  paymentRef?: string | undefined;
  paymentDate?: string | Date | null | undefined;
  approvedBy?: string | undefined;
  status?: IPayment['status'] | undefined;
}

export async function updatePayment(
  id: string,
  input: UpdatePaymentInput,
  actor: Actor,
  scope: ScopeFilter,
): Promise<PaymentOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid Payment id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Payment.findOne(filter).exec();
  if (!doc) throw errors.notFound('Payment not found');

  if (input.invoiceNo !== undefined) doc.invoiceNo = input.invoiceNo.trim();
  if (input.invoiceDate !== undefined) doc.invoiceDate = new Date(input.invoiceDate);
  if (input.invoiceAmount !== undefined) doc.invoiceAmount = input.invoiceAmount;
  if (input.amount !== undefined) doc.amount = input.amount;
  if (input.retention !== undefined) doc.retention = input.retention;
  if (input.retentionReleased !== undefined) doc.retentionReleased = input.retentionReleased;
  if (input.paymentMode !== undefined) doc.paymentMode = input.paymentMode;
  if (input.paymentRef !== undefined) doc.paymentRef = input.paymentRef.trim();
  if (input.approvedBy !== undefined) doc.approvedBy = input.approvedBy.trim();

  if (input.paymentDate !== undefined) {
    doc.paymentDate = input.paymentDate ? new Date(input.paymentDate) : null;
    doc.daysToPay = doc.paymentDate
      ? Math.round((doc.paymentDate.getTime() - doc.invoiceDate.getTime()) / (1000 * 60 * 60 * 24))
      : 0;
  }

  if (input.status !== undefined) {
    doc.status = input.status;
    if (input.status === 'approved' && !doc.approvedAt) {
      doc.approvedAt = new Date();
    }
    if (input.status === 'approved' && !doc.approvedBy) {
      doc.approvedBy = actor.name;
    }
  }

  await doc.save();
  return serializePayment(doc);
}

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

export interface ListInvoicesOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  status?: string | undefined;
  kind?: InvoiceKind | undefined;
  projectId?: string | undefined;
  clientId?: string | undefined;
}

export interface InvoiceOut {
  id: string;
  invoiceNo: string;
  projectId: string;
  clientId: string;
  kind: InvoiceKind;
  raNo: string;
  milestoneId: string | null;
  milestoneName: string;
  invoiceDate: Date;
  dueDate: Date;
  grossAmount: number;
  retention: number;
  gstAmount: number;
  gstRate: number;
  otherDeduction: number;
  netAmount: number;
  paidAmount: number;
  balance: number;
  status: InvoiceStatus;
  approvedBy: string;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function serializeInvoice(doc: IInvoice): InvoiceOut {
  return {
    id: String(doc._id),
    invoiceNo: doc.invoiceNo,
    projectId: String(doc.projectId),
    clientId: String(doc.clientId),
    kind: doc.kind,
    raNo: doc.raNo,
    milestoneId: doc.milestoneId ? String(doc.milestoneId) : null,
    milestoneName: doc.milestoneName,
    invoiceDate: doc.invoiceDate,
    dueDate: doc.dueDate,
    grossAmount: doc.grossAmount,
    retention: doc.retention,
    gstAmount: doc.gstAmount,
    gstRate: doc.gstRate,
    otherDeduction: doc.otherDeduction,
    netAmount: doc.netAmount,
    paidAmount: doc.paidAmount,
    balance: doc.balance,
    status: doc.status,
    approvedBy: doc.approvedBy,
    approvedAt: doc.approvedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function listInvoices(
  scope: ScopeFilter,
  options: ListInvoicesOptions = {},
): Promise<{ items: InvoiceOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.status) filter.status = options.status;
  if (options.kind) filter.kind = options.kind;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }
  if (options.clientId && isValidObjectId(options.clientId)) {
    filter.clientId = new Types.ObjectId(options.clientId);
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$or = [{ invoiceNo: rx }, { raNo: rx }, { milestoneName: rx }];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Invoice.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Invoice.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeInvoice), total };
}

export async function getInvoice(id: string, scope: ScopeFilter): Promise<InvoiceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid Invoice id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Invoice.findOne(filter).exec();
  if (!doc) throw errors.notFound('Invoice not found');

  return serializeInvoice(doc);
}

export interface CreateInvoiceInput {
  invoiceNo?: string | undefined;
  projectId: string;
  clientId: string;
  kind?: InvoiceKind | undefined;
  raNo?: string | undefined;
  milestoneId?: string | null | undefined;
  milestoneName?: string | undefined;
  invoiceDate: string | Date;
  dueDate: string | Date;
  grossAmount: number;
  retention?: number | undefined;
  gstAmount?: number | undefined;
  gstRate?: number | undefined;
  otherDeduction?: number | undefined;
  approvedBy?: string | undefined;
  status?: InvoiceStatus | undefined;
}

export async function createInvoice(input: CreateInvoiceInput, actor: Actor): Promise<InvoiceOut> {
  if (!isValidObjectId(input.projectId)) throw errors.validation('Invalid projectId');
  if (!isValidObjectId(input.clientId)) throw errors.validation('Invalid clientId');

  const grossAmount = input.grossAmount;
  const retention = input.retention ?? 0;
  const gstAmount = input.gstAmount ?? 0;
  const otherDeduction = input.otherDeduction ?? 0;
  const netAmount = grossAmount - retention - otherDeduction + gstAmount;

  const doc = await Invoice.create({
    invoiceNo: input.invoiceNo ?? `INV-${Date.now()}`,
    projectId: new Types.ObjectId(input.projectId),
    clientId: new Types.ObjectId(input.clientId),
    kind: input.kind ?? 'ra_bill',
    raNo: input.raNo?.trim() ?? '',
    milestoneId: input.milestoneId ? new Types.ObjectId(input.milestoneId) : null,
    milestoneName: input.milestoneName?.trim() ?? '',
    invoiceDate: new Date(input.invoiceDate),
    dueDate: new Date(input.dueDate),
    grossAmount,
    retention,
    gstAmount,
    gstRate: input.gstRate ?? 0,
    otherDeduction,
    netAmount,
    paidAmount: 0,
    balance: netAmount,
    approvedBy: input.approvedBy?.trim() ?? actor.name,
    approvedAt: input.status === 'approved' ? new Date() : null,
    status: input.status ?? 'draft',
    deletedAt: null,
  });

  return serializeInvoice(doc);
}

export interface UpdateInvoiceInput {
  invoiceDate?: string | Date | undefined;
  dueDate?: string | Date | undefined;
  grossAmount?: number | undefined;
  retention?: number | undefined;
  gstAmount?: number | undefined;
  gstRate?: number | undefined;
  otherDeduction?: number | undefined;
  paidAmount?: number | undefined;
  approvedBy?: string | undefined;
  status?: InvoiceStatus | undefined;
}

export async function updateInvoice(
  id: string,
  input: UpdateInvoiceInput,
  actor: Actor,
  scope: ScopeFilter,
): Promise<InvoiceOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid Invoice id');

  const filter: Record<string, unknown> = { _id: id, deletedAt: null, ...scopeClause(scope) };
  const doc = await Invoice.findOne(filter).exec();
  if (!doc) throw errors.notFound('Invoice not found');

  if (input.invoiceDate !== undefined) doc.invoiceDate = new Date(input.invoiceDate);
  if (input.dueDate !== undefined) doc.dueDate = new Date(input.dueDate);
  if (input.grossAmount !== undefined) doc.grossAmount = input.grossAmount;
  if (input.retention !== undefined) doc.retention = input.retention;
  if (input.gstAmount !== undefined) doc.gstAmount = input.gstAmount;
  if (input.gstRate !== undefined) doc.gstRate = input.gstRate;
  if (input.otherDeduction !== undefined) doc.otherDeduction = input.otherDeduction;
  if (input.paidAmount !== undefined) doc.paidAmount = input.paidAmount;
  if (input.approvedBy !== undefined) doc.approvedBy = input.approvedBy.trim();

  // Recalculate net and balance when amounts change
  if (
    input.grossAmount !== undefined ||
    input.retention !== undefined ||
    input.gstAmount !== undefined ||
    input.otherDeduction !== undefined ||
    input.paidAmount !== undefined
  ) {
    doc.netAmount = doc.grossAmount - doc.retention - doc.otherDeduction + doc.gstAmount;
    doc.balance = doc.netAmount - doc.paidAmount;
  }

  if (input.status !== undefined) {
    doc.status = input.status;
    if (input.status === 'approved' && !doc.approvedAt) {
      doc.approvedAt = new Date();
    }
    if (input.status === 'approved' && !doc.approvedBy) {
      doc.approvedBy = actor.name;
    }
  }

  await doc.save();
  return serializeInvoice(doc);
}
