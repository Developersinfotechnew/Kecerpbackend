import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import type { IRecord } from './record.model.js';
import { Counter, DataRecord } from './record.model.js';
import type { IRecordField, IRecordType } from './record-type.model.js';
import { RecordType } from './record-type.model.js';

/**
 * Record engine.
 *
 * Every read and write of the `records` collection goes through here. The gate
 * exists because the collection's shape is decided at runtime by an admin, and
 * Mongo can only enforce a schema fixed at boot. This file is that schema, for
 * as long as the type says so.
 *
 * Two guarantees it owes every caller:
 *   1. No value reaches `data` that does not match its field's declared type.
 *   2. No query returns a record outside the caller's project scope.
 */

export interface ScopeFilter {
  all: boolean;
  /** Project ids the caller may see. Ignored when `all` is true. */
  ids?: string[];
}

export interface Actor {
  id: string;
  email: string;
  name: string;
}

// ---------------------------------------------------------------------------
// Type lookup
// ---------------------------------------------------------------------------

export async function getTypeOrFail(key: string): Promise<IRecordType> {
  const type = await RecordType.findOne({ key, deletedAt: null, isActive: true }).exec();
  if (!type) throw errors.notFound(`No record type "${key}"`);
  return type;
}

export async function getTypeByIdOrFail(id: string): Promise<IRecordType> {
  if (!Types.ObjectId.isValid(id)) throw errors.validation('Invalid id');
  const type = await RecordType.findOne({ _id: id, deletedAt: null }).exec();
  if (!type) throw errors.notFound('Record type not found');
  return type;
}

export async function listTypes(suite?: string): Promise<IRecordType[]> {
  const filter: Record<string, unknown> = { deletedAt: null, isActive: true };
  if (suite) filter.suite = suite;
  return RecordType.find(filter).sort({ suite: 1, label: 1 }).exec();
}

// ---------------------------------------------------------------------------
// Data validation — the heart of the engine
// ---------------------------------------------------------------------------

/**
 * Validates a `data` payload against a type's field list and returns the
 * cleaned object.
 *
 * Unknown keys are dropped, not rejected. A screen that sends a stale field
 * after an admin removed it should keep working, minus that field.
 */
export function validateData(
  type: IRecordType,
  input: Record<string, unknown>,
  { partial }: { partial: boolean },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const problems: Record<string, string> = {};

  for (const field of type.fields) {
    const present = Object.prototype.hasOwnProperty.call(input, field.key);

    if (!present) {
      if (partial) continue;
      if (field.required) {
        problems[field.key] = `${field.label} is required`;
        continue;
      }
      out[field.key] = emptyValue(field);
      continue;
    }

    const parsed = coerce(field, input[field.key]);
    if (parsed.error) {
      problems[field.key] = parsed.error;
      continue;
    }

    if (parsed.value === null && field.required) {
      problems[field.key] = `${field.label} is required`;
      continue;
    }

    out[field.key] = parsed.value;
  }

  if (Object.keys(problems).length > 0) {
    throw errors.validation('Record failed validation', problems);
  }

  return out;
}

function emptyValue(field: IRecordField): unknown {
  switch (field.type) {
    case 'number':
    case 'currency':
    case 'percent':
      return 0;
    case 'boolean':
      return false;
    case 'status':
      return field.defaultValue || field.options[0] || '';
    case 'select':
      return field.defaultValue || '';
    default:
      return '';
  }
}

interface Coerced {
  value: unknown;
  error?: string;
}

function coerce(field: IRecordField, raw: unknown): Coerced {
  // An explicit null or empty string clears an optional value.
  const blank =
    raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '');

  if (blank) {
    if (field.required) return { value: null, error: `${field.label} is required` };
    return { value: emptyValue(field) };
  }

  switch (field.type) {
    case 'number':
    case 'currency':
    case 'percent': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,₹\s]/g, ''));
      if (!Number.isFinite(n)) return { value: null, error: `${field.label} must be a number` };
      if (field.min !== undefined && n < field.min) {
        return { value: null, error: `${field.label} must be at least ${field.min}` };
      }
      if (field.max !== undefined && n > field.max) {
        return { value: null, error: `${field.label} must be at most ${field.max}` };
      }
      return { value: n };
    }

    case 'boolean':
      return { value: raw === true || raw === 'true' || raw === 1 || raw === '1' };

    case 'date': {
      const d = new Date(String(raw));
      if (Number.isNaN(d.getTime())) return { value: null, error: `${field.label} must be a date` };
      return { value: d };
    }

    case 'select':
    case 'status': {
      const s = String(raw);
      if (field.options.length > 0 && !field.options.includes(s)) {
        return { value: null, error: `${field.label} must be one of: ${field.options.join(', ')}` };
      }
      return { value: s };
    }

    case 'ref': {
      const s = String(raw);
      if (!Types.ObjectId.isValid(s)) {
        return { value: null, error: `${field.label} must be a valid reference` };
      }
      return { value: s };
    }

    case 'textarea': {
      const s = String(raw);
      if (field.maxLen !== undefined && s.length > field.maxLen) {
        return { value: null, error: `${field.label} exceeds ${field.maxLen} characters` };
      }
      return { value: s.slice(0, 20_000) };
    }

    // A file is stored as a small descriptor, not a path or bytes. The bytes
    // live on disk outside Mongo; only the token, name, size and type come here.
    //
    // A malformed descriptor is an error, like every other type's bad value.
    // Returning null here would let a client that sends a string where the
    // engine expects an object write a broken attachment and get a 201 back.
    case 'file': {
      const obj = raw as
        | { url?: unknown; name?: unknown; size?: unknown; mimetype?: unknown }
        | null;
      if (!obj || typeof obj !== 'object') {
        return { value: null, error: `${field.label} is not a valid file` };
      }
      const url = typeof obj.url === 'string' ? obj.url : '';
      return {
        value: {
          url,
          name: typeof obj.name === 'string' ? obj.name.slice(0, 200) : '',
          size: typeof obj.size === 'number' ? obj.size : 0,
          mimetype: typeof obj.mimetype === 'string' ? obj.mimetype.slice(0, 120) : '',
        },
      };
    }

    case 'text': {
      const s = String(raw);
      if (field.maxLen !== undefined && s.length > field.maxLen) {
        return { value: null, error: `${field.label} exceeds ${field.maxLen} characters` };
      }
      if (field.pattern !== undefined) {
        const re = new RegExp(field.pattern);
        if (!re.test(s)) {
          return { value: null, error: `${field.label} must match the required format` };
        }
      }
      return { value: s.slice(0, 1_000) };
    }
    default:
      return { value: String(raw).slice(0, 1_000) };
  }
}

// ---------------------------------------------------------------------------
// Reference allocation
// ---------------------------------------------------------------------------

/**
 * Reserves the next sequence number for a type.
 *
 * Atomic. Two concurrent creates get different numbers, so the unique index on
 * `ref` never fires a duplicate error at a user.
 */
async function nextSeq(typeKey: string): Promise<number> {
  const doc = await Counter.findByIdAndUpdate(
    typeKey,
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  ).exec();
  return doc.seq;
}

function formatRef(prefix: string, seq: number): string {
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

// ---------------------------------------------------------------------------
// Project scope
// ---------------------------------------------------------------------------

/**
 * The scope clause every record query must spread into its filter.
 *
 * A global record (projectId null) is visible to everyone. A project record is
 * visible only when the caller's scope covers it. Skipping this is an IDOR.
 */
function scopeClause(scope: ScopeFilter): Record<string, unknown> {
  const projectIds = (scope.ids ?? [])
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));

  return {
    $or: [{ projectId: null }, { projectId: { $in: projectIds } }],
  };
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export interface ListOptions {
  search?: string;
  projectId?: string;
  limit: number;
  skip: number;
  sortField?: string;
}

export interface ListedRecord {
  id: string;
  ref: string;
  projectId: string | null;
  data: Record<string, unknown>;
  createdBy: Actor;
  updatedBy: Actor;
  createdAt: Date;
  updatedAt: Date;
}

export async function listRecords(
  type: IRecordType,
  scope: ScopeFilter,
  options: ListOptions,
): Promise<{ items: ListedRecord[]; total: number }> {
  const filter: Record<string, unknown> = {
    typeKey: type.key,
    deletedAt: null,
  };

  // Scope is skipped only for a global type the caller may see in full. A
  // scoped caller still gets the project clause.
  if (!scope.all) {
    Object.assign(filter, scopeClause(scope));
  }

  if (options.projectId && Types.ObjectId.isValid(options.projectId)) {
    filter.projectId = new Types.ObjectId(options.projectId);
  }

  if (options.search && options.search.trim() !== '') {
    // Search covers the reference and every text-like field. A regex on a
    // whole-document scan is fine at register scale; a text index replaces it
    // when a register passes a few hundred thousand rows.
    const term = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(term, 'i');
    const textKeys = type.fields
      .filter((f) => f.type === 'text' || f.type === 'textarea' || f.type === 'select' || f.type === 'status')
      .map((f) => `data.${f.key}`);
    filter.$and = [
      {
        $or: [
          { ref: rx },
          ...textKeys.map((k) => ({ [k]: rx })),
        ],
      },
    ];
  }

  const sort: Record<string, 1 | -1> =
    options.sortField && type.fields.some((f) => f.key === options.sortField)
      ? { [`data.${options.sortField}`]: 1 }
      : { createdAt: -1 };

  const [docs, total] = await Promise.all([
    DataRecord.find(filter)
      .sort(sort)
      .skip(options.skip)
      .limit(options.limit)
      .exec(),
    DataRecord.countDocuments(filter).exec(),
  ]);

  return { items: docs.map(toListed), total };
}

export async function getRecordOrFail(
  type: IRecordType,
  id: string,
  scope: ScopeFilter,
): Promise<IRecord> {
  if (!Types.ObjectId.isValid(id)) throw errors.validation('Invalid record id');

  const filter: Record<string, unknown> = { _id: id, typeKey: type.key, deletedAt: null };
  if (!scope.all) Object.assign(filter, scopeClause(scope));

  const record = await DataRecord.findOne(filter).exec();
  if (!record) throw errors.notFound('Record not found');
  return record;
}

// ---------------------------------------------------------------------------
// Create / update / delete
// ---------------------------------------------------------------------------

export async function createRecord(
  type: IRecordType,
  input: Record<string, unknown>,
  actor: Actor,
): Promise<IRecord> {
  const rawData = (input.data ?? {}) as Record<string, unknown>;
  const data = validateData(type, rawData, { partial: false });

  const projectId = normaliseId(input.projectId);
  const clientId = normaliseId(input.clientId);

  const seq = await nextSeq(type.key);

  const created = await DataRecord.create({
    typeKey: type.key,
    seq,
    ref: formatRef(type.refPrefix, seq),
    projectId,
    clientId,
    data,
    createdBy: actor,
    updatedBy: actor,
  });

  await supersedeIfcRevision(type.key, created, data);
  await supersedeDocVersion(type.key, created, data);
  return created;
}

/**
 * IFC control rule: only one IFC revision is current per drawing.
 *
 * When a new `ifc_documents` row lands with status `IFC current`, any other
 * row for the same drawing that is also `IFC current` is flipped to
 * `Superseded`. That is the PDF's IFC control requirement, enforced so a
 * superseded revision can never read as the current approved-for-construction
 * document. Non-IFC types are a no-op.
 */
async function supersedeIfcRevision(
  typeKey: string,
  current: IRecord,
  data: Record<string, unknown>,
): Promise<void> {
  if (typeKey !== 'ifc_documents') return;
  if (data.status !== 'IFC current') return;
  const drawingNo = String(data.drawingNo ?? '').trim();
  if (!drawingNo) return;

  await DataRecord.updateMany(
    {
      typeKey: 'ifc_documents',
      _id: { $ne: current._id },
      projectId: current.projectId,
      'data.drawingNo': drawingNo,
      'data.status': 'IFC current',
      deletedAt: null,
    },
    { $set: { 'data.status': 'Superseded' } },
  ).exec();
}

/**
 * Document version control rule: only one version of a drawing is Current.
 *
 * Same shape as the IFC rule. When a `document_versions` row lands with
 * status `Current` and a `docNo`, any other `Current` row for the same
 * drawing in the same project is flipped to `Superseded`. This mirrors the
 * IFC control requirement: a superseded revision must never read as the
 * current document.
 */
async function supersedeDocVersion(
  typeKey: string,
  current: IRecord,
  data: Record<string, unknown>,
): Promise<void> {
  if (typeKey !== 'document_versions') return;
  if (data.status !== 'Current') return;
  const docNo = String(data.docNo ?? '').trim();
  if (!docNo) return;

  await DataRecord.updateMany(
    {
      typeKey: 'document_versions',
      _id: { $ne: current._id },
      projectId: current.projectId,
      'data.docNo': docNo,
      'data.status': 'Current',
      deletedAt: null,
    },
    { $set: { 'data.status': 'Superseded' } },
  ).exec();
}

export async function updateRecord(
  type: IRecordType,
  record: IRecord,
  input: Record<string, unknown>,
  actor: Actor,
): Promise<IRecord> {
  if ('data' in input && input.data !== undefined) {
    const partial = validateData(type, input.data as Record<string, unknown>, { partial: true });
    record.data = { ...record.data, ...partial };
    record.markModified('data');
  }

  if ('projectId' in input) record.projectId = normaliseId(input.projectId);
  if ('clientId' in input) record.clientId = normaliseId(input.clientId);

  record.updatedBy = actor;
  await record.save();
  return record;
}

export async function softDeleteRecord(record: IRecord, actor: Actor): Promise<void> {
  record.deletedAt = new Date();
  record.updatedBy = actor;
  await record.save();
}

function normaliseId(value: unknown): Types.ObjectId | null {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value);
  if (!Types.ObjectId.isValid(s)) {
    throw errors.validation('Invalid project or client reference', { value: s });
  }
  return new Types.ObjectId(s);
}

function toListed(doc: IRecord): ListedRecord {
  return {
    id: String(doc._id),
    ref: doc.ref,
    projectId: doc.projectId ? String(doc.projectId) : null,
    data: doc.data,
    createdBy: doc.createdBy,
    updatedBy: doc.updatedBy,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
