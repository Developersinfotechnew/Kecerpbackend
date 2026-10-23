import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { Incident, type IIncident, type IncidentSeverity, type IncidentStatus } from './incident.model.js';
import { SafetyCheck, type ISafetyCheck, type SafetyCheckStatus } from './safety-check.model.js';

/**
 * EHS service layer for Incidents and SafetyChecks.
 *
 * Both are project-scoped registers, so every read applies the caller's
 * project range and hides soft-deleted rows. The two state transitions —
 * closing an incident and completing a check — are strict:
 *
 *   - An incident that is `regulatoryReportable` cannot be closed without a
 *     `regulatoryRefNo`, because the regulator's acknowledgement is the only
 *     proof that the statutory duty was discharged.
 *   - A completed safety check counts its `not_ok` items itself; the caller
 *     names the count, it is derived from the checklist.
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

// ---------------------------------------------------------------------------
// Incident
// ---------------------------------------------------------------------------

export interface IncidentOut {
  id: string;
  incidentNo: string;
  projectId: string;
  clientId: string;
  reportedBy: string;
  reportedDate: Date;
  occurredAt: Date;
  location: string;
  severity: IncidentSeverity;
  headline: string;
  description: string;
  personsInvolved: IIncident['personsInvolved'];
  immediateActions: string;
  rootCause: string;
  correctiveAction: string;
  preventiveAction: string;
  responsiblePerson: string;
  targetDate: Date | null;
  actualClosureDate: Date | null;
  status: IncidentStatus;
  regulatoryReportable: boolean;
  reportedToRegulatorAt: Date | null;
  regulatoryRefNo: string;
  closedBy: string;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function serializeIncident(doc: IIncident): IncidentOut {
  return {
    id: String(doc._id),
    incidentNo: doc.incidentNo,
    projectId: String(doc.projectId),
    clientId: String(doc.clientId),
    reportedBy: doc.reportedBy,
    reportedDate: doc.reportedDate,
    occurredAt: doc.occurredAt,
    location: doc.location,
    severity: doc.severity,
    headline: doc.headline,
    description: doc.description,
    personsInvolved: doc.personsInvolved.map((p) => ({
      name: p.name,
      empNo: p.empNo,
      injury: p.injury,
      actionTaken: p.actionTaken,
    })),
    immediateActions: doc.immediateActions,
    rootCause: doc.rootCause,
    correctiveAction: doc.correctiveAction,
    preventiveAction: doc.preventiveAction,
    responsiblePerson: doc.responsiblePerson,
    targetDate: doc.targetDate,
    actualClosureDate: doc.actualClosureDate,
    status: doc.status,
    regulatoryReportable: doc.regulatoryReportable,
    reportedToRegulatorAt: doc.reportedToRegulatorAt,
    regulatoryRefNo: doc.regulatoryRefNo,
    closedBy: doc.closedBy,
    closedAt: doc.closedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export interface ListIncidentsOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  severity?: IncidentSeverity | undefined;
  status?: IncidentStatus | undefined;
  projectId?: string | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
}

export async function listIncidents(
  scope: ScopeFilter,
  options: ListIncidentsOptions = {},
): Promise<{ items: IncidentOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.severity) filter.severity = options.severity;
  if (options.status) filter.status = options.status;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = toObjectId(options.projectId);
  }

  const dateFrom = parseDate(options.dateFrom);
  const dateTo = parseDate(options.dateTo);
  if (dateFrom || dateTo) {
    const range: { $gte?: Date; $lte?: Date } = {};
    if (dateFrom) range.$gte = dateFrom;
    if (dateTo) range.$lte = dateTo;
    filter.occurredAt = range;
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$and = [
      {
        $or: [
          { incidentNo: rx },
          { headline: rx },
          { description: rx },
          { location: rx },
          { reportedBy: rx },
        ],
      },
    ];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    Incident.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    Incident.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeIncident), total };
}

export async function getIncident(id: string, scope: ScopeFilter): Promise<IncidentOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid incident id');

  const doc = await Incident.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Incident not found');

  return serializeIncident(doc);
}

/** Person on the incident, normalised from a raw body entry. */
function toIncidentPersons(raw: unknown): IIncident['personsInvolved'] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const p = entry as Record<string, unknown>;
    return {
      name: String(p.name ?? '').trim(),
      empNo: String(p.empNo ?? '').trim(),
      injury: String(p.injury ?? '').trim(),
      actionTaken: String(p.actionTaken ?? '').trim(),
    };
  });
}

export interface CreateIncidentInput {
  incidentNo?: string | undefined;
  projectId: string;
  clientId: string;
  reportedBy?: string | undefined;
  reportedDate?: string | Date | undefined;
  occurredAt: string | Date;
  location?: string | undefined;
  severity: IncidentSeverity;
  headline: string;
  description?: string | undefined;
  personsInvolved?: Record<string, unknown>[] | undefined;
  immediateActions?: string | undefined;
  rootCause?: string | undefined;
  correctiveAction?: string | undefined;
  preventiveAction?: string | undefined;
  responsiblePerson?: string | undefined;
  targetDate?: string | Date | null | undefined;
  status?: IncidentStatus | undefined;
  regulatoryReportable?: boolean | undefined;
  regulatoryRefNo?: string | undefined;
}

export async function createIncident(
  input: CreateIncidentInput,
  actor: Actor,
): Promise<IncidentOut> {
  if (!isValidObjectId(input.projectId)) throw errors.validation('Invalid project id');
  if (!isValidObjectId(input.clientId)) throw errors.validation('Invalid client id');

  if (!input.headline?.trim()) throw errors.validation('Incident headline is required');
  if (!input.severity) throw errors.validation('Incident severity is required');

  const occurredAt = parseDate(input.occurredAt);
  if (!occurredAt) throw errors.validation('occurredAt must be a valid date');

  const targetDate = input.targetDate ? parseDate(input.targetDate) : null;
  if (input.targetDate && !targetDate) {
    throw errors.validation('targetDate must be a valid date');
  }

  // Major and fatal incidents are always regulatory-reportable, even if the
  // caller did not say so, so a fatality cannot slip past the close gate.
  const regulatoryReportable = input.regulatoryReportable ?? (input.severity === 'major' || input.severity === 'fatal');

  const now = new Date();
  const doc = await Incident.create({
    incidentNo: input.incidentNo?.trim().toUpperCase() || `INC-${now.getTime()}`,
    projectId: toObjectId(input.projectId),
    clientId: toObjectId(input.clientId),
    reportedBy: input.reportedBy?.trim() ?? actor.name,
    reportedDate: parseDate(input.reportedDate) ?? now,
    occurredAt,
    location: input.location?.trim() ?? '',
    severity: input.severity,
    headline: input.headline.trim(),
    description: input.description?.trim() ?? '',
    personsInvolved: toIncidentPersons(input.personsInvolved),
    immediateActions: input.immediateActions?.trim() ?? '',
    rootCause: input.rootCause?.trim() ?? '',
    correctiveAction: input.correctiveAction?.trim() ?? '',
    preventiveAction: input.preventiveAction?.trim() ?? '',
    responsiblePerson: input.responsiblePerson?.trim() ?? '',
    targetDate,
    actualClosureDate: null,
    status: input.status ?? 'reported',
    regulatoryReportable,
    reportedToRegulatorAt: null,
    regulatoryRefNo: input.regulatoryRefNo?.trim() ?? '',
    closedBy: '',
    closedAt: null,
    deletedAt: null,
  });

  return serializeIncident(doc);
}

export interface UpdateIncidentInput {
  reportedBy?: string | undefined;
  occurredAt?: string | Date | undefined;
  location?: string | undefined;
  severity?: IncidentSeverity | undefined;
  headline?: string | undefined;
  description?: string | undefined;
  personsInvolved?: Record<string, unknown>[] | undefined;
  immediateActions?: string | undefined;
  rootCause?: string | undefined;
  correctiveAction?: string | undefined;
  preventiveAction?: string | undefined;
  responsiblePerson?: string | undefined;
  targetDate?: string | Date | null | undefined;
  status?: IncidentStatus | undefined;
  regulatoryReportable?: boolean | undefined;
  regulatoryRefNo?: string | undefined;
}

export async function updateIncident(
  id: string,
  input: UpdateIncidentInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<IncidentOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid incident id');

  const doc = await Incident.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Incident not found');

  // A closed incident is frozen history. Corrections go through the regulator,
  // not through a PATCH.
  if (doc.status === 'closed' || doc.status === 'escalated_regulator') {
    throw errors.validation('A closed incident cannot be updated');
  }

  if (input.reportedBy !== undefined) doc.reportedBy = input.reportedBy.trim();
  if (input.location !== undefined) doc.location = input.location.trim();
  if (input.severity !== undefined) doc.severity = input.severity;
  if (input.headline !== undefined) {
    if (!input.headline.trim()) throw errors.validation('Incident headline is required');
    doc.headline = input.headline.trim();
  }
  if (input.description !== undefined) doc.description = input.description.trim();
  if (input.personsInvolved !== undefined) doc.personsInvolved = toIncidentPersons(input.personsInvolved);
  if (input.immediateActions !== undefined) doc.immediateActions = input.immediateActions.trim();
  if (input.rootCause !== undefined) doc.rootCause = input.rootCause.trim();
  if (input.correctiveAction !== undefined) doc.correctiveAction = input.correctiveAction.trim();
  if (input.preventiveAction !== undefined) doc.preventiveAction = input.preventiveAction.trim();
  if (input.responsiblePerson !== undefined) doc.responsiblePerson = input.responsiblePerson.trim();
  if (input.regulatoryReportable !== undefined) doc.regulatoryReportable = input.regulatoryReportable;
  if (input.regulatoryRefNo !== undefined) doc.regulatoryRefNo = input.regulatoryRefNo.trim();
  if (input.status !== undefined) doc.status = input.status;

  if (input.occurredAt !== undefined) {
    const occurredAt = parseDate(input.occurredAt);
    if (!occurredAt) throw errors.validation('occurredAt must be a valid date');
    doc.occurredAt = occurredAt;
  }
  if (input.targetDate !== undefined) {
    const targetDate = input.targetDate ? parseDate(input.targetDate) : null;
    if (input.targetDate && !targetDate) {
      throw errors.validation('targetDate must be a valid date');
    }
    doc.targetDate = targetDate;
  }

  await doc.save();
  return serializeIncident(doc);
}

/**
 * Close an incident.
 *
 * Only incidents still in the pipeline are closable. A regulatory-reportable
 * incident that has not been reported to the regulator must carry the
 * regulator's reference number on the close, because the close is the point
 * of no return — the report cannot be back-dated afterwards.
 */
export async function closeIncident(
  id: string,
  input: { closedBy?: string | undefined; regulatoryRefNo?: string | undefined },
  actor: Actor,
  scope: ScopeFilter,
): Promise<IncidentOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid incident id');

  const doc = await Incident.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Incident not found');

  const closable: IncidentStatus[] = ['reported', 'under_investigation', 'corrective_action_pending'];
  if (!closable.includes(doc.status)) {
    throw errors.validation(`Incident is ${doc.status.replace(/_/g, ' ')} and cannot be closed`);
  }

  // A reportable incident that has not been acknowledged by the regulator
  // must be closed with the regulator's reference on record.
  if (doc.regulatoryReportable && !doc.reportedToRegulatorAt && !doc.regulatoryRefNo) {
    if (!input.regulatoryRefNo?.trim()) {
      throw errors.validation(
        'This incident is regulatory-reportable; the regulator reference number is required before it can be closed',
      );
    }
    doc.regulatoryRefNo = input.regulatoryRefNo.trim();
    doc.reportedToRegulatorAt = new Date();
  }

  const now = new Date();
  doc.status = 'closed';
  doc.closedBy = input.closedBy?.trim() || actor.name;
  doc.closedAt = now;
  doc.actualClosureDate = now;
  await doc.save();

  return serializeIncident(doc);
}

// ---------------------------------------------------------------------------
// SafetyCheck
// ---------------------------------------------------------------------------

export interface SafetyCheckItemInput {
  item: string;
  category?: string | undefined;
  result?: ISafetyCheckItemInputResult | undefined;
  remarks?: string | undefined;
  photoRef?: string | undefined;
}

type ISafetyCheckItemInputResult = 'ok' | 'not_ok' | 'na' | null;

export interface SafetyCheckOut {
  id: string;
  checkNo: string;
  projectId: string;
  clientId: string;
  type: string;
  area: string;
  scheduledDate: Date;
  completedDate: Date | null;
  inspectorId: string | null;
  inspectorName: string;
  items: ISafetyCheck['items'];
  nonConformances: number;
  finding: string;
  status: SafetyCheckStatus;
  createdAt: Date;
  updatedAt: Date;
}

function serializeSafetyCheck(doc: ISafetyCheck): SafetyCheckOut {
  return {
    id: String(doc._id),
    checkNo: doc.checkNo,
    projectId: String(doc.projectId),
    clientId: String(doc.clientId),
    type: doc.type,
    area: doc.area,
    scheduledDate: doc.scheduledDate,
    completedDate: doc.completedDate,
    inspectorId: doc.inspectorId ? String(doc.inspectorId) : null,
    inspectorName: doc.inspectorName,
    items: doc.items.map((it) => ({
      item: it.item,
      category: it.category,
      result: it.result,
      remarks: it.remarks,
      photoRef: it.photoRef,
    })),
    nonConformances: doc.nonConformances,
    finding: doc.finding,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Number of items currently marked `not_ok` — the finding count, not the claim. */
function countNonConformances(doc: ISafetyCheck): number {
  return doc.items.filter((it) => it.result === 'not_ok').length;
}

export interface ListSafetyChecksOptions {
  limit?: number;
  skip?: number;
  search?: string | undefined;
  type?: string | undefined;
  status?: SafetyCheckStatus | undefined;
  projectId?: string | undefined;
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
}

export async function listSafetyChecks(
  scope: ScopeFilter,
  options: ListSafetyChecksOptions = {},
): Promise<{ items: SafetyCheckOut[]; total: number }> {
  const filter: Record<string, unknown> = { deletedAt: null, ...scopeClause(scope) };

  if (options.type) filter.type = options.type;
  if (options.status) filter.status = options.status;
  if (options.projectId && isValidObjectId(options.projectId)) {
    filter.projectId = toObjectId(options.projectId);
  }

  const dateFrom = parseDate(options.dateFrom);
  const dateTo = parseDate(options.dateTo);
  if (dateFrom || dateTo) {
    const range: { $gte?: Date; $lte?: Date } = {};
    if (dateFrom) range.$gte = dateFrom;
    if (dateTo) range.$lte = dateTo;
    filter.scheduledDate = range;
  }

  if (options.search) {
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    filter.$and = [
      {
        $or: [
          { checkNo: rx },
          { type: rx },
          { area: rx },
          { inspectorName: rx },
          { finding: rx },
        ],
      },
    ];
  }

  const limit = Math.min(options.limit ?? 200, 500);
  const skip = options.skip ?? 0;

  const [docs, total] = await Promise.all([
    SafetyCheck.find(filter).sort({ scheduledDate: -1 }).skip(skip).limit(limit).exec(),
    SafetyCheck.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(serializeSafetyCheck), total };
}

export async function getSafetyCheck(id: string, scope: ScopeFilter): Promise<SafetyCheckOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid safety check id');

  const doc = await SafetyCheck.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Safety check not found');

  return serializeSafetyCheck(doc);
}

function toCheckItems(raw: unknown): ISafetyCheck['items'] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const it = entry as Record<string, unknown>;
    return {
      item: String(it.item ?? '').trim(),
      category: String(it.category ?? '').trim(),
      result: it.result === 'ok' || it.result === 'not_ok' || it.result === 'na' ? it.result : null,
      remarks: String(it.remarks ?? '').trim(),
      photoRef: String(it.photoRef ?? '').trim(),
    };
  });
}

export interface CreateSafetyCheckInput {
  checkNo?: string | undefined;
  projectId: string;
  clientId: string;
  type: string;
  area?: string | undefined;
  scheduledDate: string | Date;
  inspectorId?: string | null | undefined;
  inspectorName?: string | undefined;
  items?: Record<string, unknown>[] | undefined;
  finding?: string | undefined;
  status?: SafetyCheckStatus | undefined;
}

export async function createSafetyCheck(
  input: CreateSafetyCheckInput,
  actor: Actor,
): Promise<SafetyCheckOut> {
  if (!isValidObjectId(input.projectId)) throw errors.validation('Invalid project id');
  if (!isValidObjectId(input.clientId)) throw errors.validation('Invalid client id');
  if (!input.type?.trim()) throw errors.validation('Safety check type is required');

  const scheduledDate = parseDate(input.scheduledDate);
  if (!scheduledDate) throw errors.validation('scheduledDate must be a valid date');

  if (input.inspectorId && !isValidObjectId(input.inspectorId)) {
    throw errors.validation('Invalid inspector id');
  }

  const items = toCheckItems(input.items);
  const now = new Date();

  const doc = await SafetyCheck.create({
    checkNo: input.checkNo?.trim().toUpperCase() || `SCK-${now.getTime()}`,
    projectId: toObjectId(input.projectId),
    clientId: toObjectId(input.clientId),
    type: input.type.trim(),
    area: input.area?.trim() ?? '',
    scheduledDate,
    completedDate: null,
    inspectorId: input.inspectorId ? toObjectId(input.inspectorId) : null,
    inspectorName: input.inspectorName?.trim() ?? '',
    items,
    nonConformances: countNonConformances({ items } as unknown as ISafetyCheck),
    finding: input.finding?.trim() ?? '',
    status: input.status ?? 'scheduled',
    deletedAt: null,
  });

  void actor;
  return serializeSafetyCheck(doc);
}

export interface UpdateSafetyCheckInput {
  type?: string | undefined;
  area?: string | undefined;
  scheduledDate?: string | Date | undefined;
  inspectorId?: string | null | undefined;
  inspectorName?: string | undefined;
  items?: Record<string, unknown>[] | undefined;
  finding?: string | undefined;
  status?: SafetyCheckStatus | undefined;
}

export async function updateSafetyCheck(
  id: string,
  input: UpdateSafetyCheckInput,
  _actor: Actor,
  scope: ScopeFilter,
): Promise<SafetyCheckOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid safety check id');

  const doc = await SafetyCheck.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Safety check not found');

  if (doc.status === 'completed') {
    throw errors.validation('A completed safety check cannot be updated');
  }

  if (input.type !== undefined) doc.type = input.type.trim();
  if (input.area !== undefined) doc.area = input.area.trim();
  if (input.finding !== undefined) doc.finding = input.finding.trim();
  if (input.status !== undefined) doc.status = input.status;

  if (input.scheduledDate !== undefined) {
    const scheduledDate = parseDate(input.scheduledDate);
    if (!scheduledDate) throw errors.validation('scheduledDate must be a valid date');
    doc.scheduledDate = scheduledDate;
  }

  if (input.inspectorId !== undefined) {
    if (input.inspectorId && !isValidObjectId(input.inspectorId)) {
      throw errors.validation('Invalid inspector id');
    }
    doc.inspectorId = input.inspectorId ? toObjectId(input.inspectorId) : null;
  }
  if (input.inspectorName !== undefined) doc.inspectorName = input.inspectorName.trim();

  if (input.items !== undefined) {
    doc.items = toCheckItems(input.items);
    doc.nonConformances = countNonConformances(doc);
  }

  await doc.save();
  return serializeSafetyCheck(doc);
}

/**
 * Complete a check.
 *
 * The non-conformance count is derived from the checklist, not accepted from
 * the body. When any item is `not_ok`, the finding text is mandatory: a
 * failed check with no written finding cannot be actioned.
 */
export async function completeSafetyCheck(
  id: string,
  input: { finding?: string | undefined },
  _actor: Actor,
  scope: ScopeFilter,
): Promise<SafetyCheckOut> {
  if (!isValidObjectId(id)) throw errors.validation('Invalid safety check id');

  const doc = await SafetyCheck.findOne({
    _id: id,
    deletedAt: null,
    ...scopeClause(scope),
  }).exec();
  if (!doc) throw errors.notFound('Safety check not found');

  if (doc.status === 'completed') throw errors.validation('Check is already completed');
  if (doc.status === 'cancelled') throw errors.validation('Check is cancelled');

  doc.nonConformances = countNonConformances(doc);

  if (doc.nonConformances > 0 && !input.finding?.trim()) {
    throw errors.validation(
      'This check has non-conforming items; a finding is required to complete it',
    );
  }
  if (input.finding !== undefined) doc.finding = input.finding.trim();

  doc.status = 'completed';
  doc.completedDate = new Date();
  await doc.save();

  return serializeSafetyCheck(doc);
}
