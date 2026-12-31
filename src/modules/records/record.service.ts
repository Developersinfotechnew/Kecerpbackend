import { Types } from 'mongoose';

import { ApprovalInstance } from '../workflow/approval-instance.model.js';

import { logger } from '../../core/logger/index.js';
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
  /** The caller's role name. Optional: not every write path has one, and
   * only the DSR unfreeze rule reads it. */
  role?: string;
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
    case 'table':
      return [];
    case 'files':
      return [];
    case 'status':
      return field.defaultValue || field.options[0] || '';
    case 'select':
      return field.defaultValue || '';
    case 'multiSelect':
      return [];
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
      // A create-only word (createOptions) is a legitimate entry value even
      // though it is not a stored status word — createRecord rewrites it to
      // the field's default below. Accept it here so the add form's single
      // path ("Submit for approval") validates, not 400s.
      const allowed = [...field.options, ...(field.createOptions ?? [])];
      if (allowed.length > 0 && !allowed.includes(s)) {
        return { value: null, error: `${field.label} must be one of: ${allowed.join(', ')}` };
      }
      return { value: s };
    }

    case 'multiSelect': {
      // A multi-pick stores its words as an array. Legacy single-string
      // rows (and a comma-separated Excel import cell) read back as a
      // one-item list, so old data never 400s on the new type.
      const list = Array.isArray(raw)
        ? raw.map((m) => String(m).trim()).filter(Boolean)
        : String(raw).split(',').map((s) => s.trim()).filter(Boolean);
      if (field.required && list.length === 0) {
        return { value: null, error: `${field.label} is required` };
      }
      const allowed = [...field.options, ...(field.createOptions ?? [])];
      if (allowed.length > 0) {
        for (const m of list) {
          if (!allowed.includes(m)) {
            return { value: null, error: `${field.label} must be one of: ${allowed.join(', ')}` };
          }
        }
      }
      return { value: [...new Set(list)] };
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
      // A field that declares its own cap (e.g. the planner's JSON tree sets
      // a large maxLen) is stored whole up to that cap. Only the uncapped
      // free-text notes keep the 20k guard, which is what silently truncated
      // a large plan JSON into a broken, un-loadable string before.
      if (field.maxLen !== undefined) {
        if (s.length > field.maxLen) {
          return { value: null, error: `${field.label} exceeds ${field.maxLen} characters` };
        }
        return { value: s };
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

    // Several documents / images: an array of the same small descriptor a
    // `file` field stores. A legacy single descriptor is normalised to a
    // one-item array so an old row still reads. Each member is validated;
    // one bad member fails the field, not silently dropped.
    case 'files': {
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const members = list.map((m) => {
        const obj = m as { url?: unknown; name?: unknown; size?: unknown; mimetype?: unknown } | null;
        if (!obj || typeof obj !== 'object') {
          return null;
        }
        return {
          url: typeof obj.url === 'string' ? obj.url : '',
          name: typeof obj.name === 'string' ? obj.name.slice(0, 200) : '',
          size: typeof obj.size === 'number' ? obj.size : 0,
          mimetype: typeof obj.mimetype === 'string' ? obj.mimetype.slice(0, 120) : '',
        };
      });
      if (members.some((m) => m === null)) {
        return { value: null, error: `${field.label} is not a valid file list` };
      }
      return { value: members };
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
    case 'table': {
      // CR-11: an inline table is an array of plain row objects. Rows are
      // stored as-is; the field's tableColumns declare the expected keys, so
      // the shape is a contract, not enforced cell-by-cell. A non-array value
      // is a broken form, and required tables must not be empty.
      if (!Array.isArray(raw)) {
        return { value: null, error: `${field.label} must be a list of rows` };
      }
      for (const row of raw) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          return { value: null, error: `${field.label} rows must be objects` };
        }
      }
      if (field.required && raw.length === 0) {
        return { value: null, error: `${field.label} is required` };
      }
      return { value: raw };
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

  // Company-wide reference registers list in full even for scoped callers:
  // their rows feed optionsFrom datalists on every project's forms, so a
  // project clause would empty the vendor pick list for any user whose
  // projectIds do not cover the vendor row's project. Create/update of these
  // rows still goes through the normal guards.
  const GLOBAL_LIST_KEYS = new Set(['vendor_master']);

  // Scope is skipped only for a global type the caller may see in full. A
  // scoped caller still gets the project clause.
  if (!scope.all && !GLOBAL_LIST_KEYS.has(type.key)) {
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
// CR-08: source-register status sync + decision lock
// ---------------------------------------------------------------------------

/**
 * CR-08: when a client_approvals row records a decision, flip the source
 * register's row status to a value its own option list actually carries.
 *
 * The register keeps its own vocabulary ("Paid" on payment milestones,
 * "Passed" on commissioning tests), so the sync maps into that vocabulary and
 * refuses to write a value the register does not define — the record engine
 * validates on every write, and a bogus status would make the next list read
 * 500 at the UI. A failed sync is a data inconsistency we log, not a reason
 * to roll back the decision itself.
 */
const DECISION_STATUS_MAP: Record<string, Record<string, string[]>> = {
  drawing_register: {
    approved: ['Approved'],
    'approved_with_comments': ['Approved'],
    returned: ['Pending'],
    rejected: ['Rejected'],
  },
  dci_documents: {
    approved: ['Approved', 'IFC', 'AFC'],
    'approved_with_comments': ['Approved', 'IFC', 'AFC'],
    returned: ['Returned'],
    rejected: ['Rejected'],
  },
  as_built: {
    approved: ['Client accepted'],
    'approved_with_comments': ['Client accepted'],
    returned: ['In progress'],
    rejected: ['In progress'],
  },
  boq_register: {
    approved: ['Approved'],
    'approved_with_comments': ['Approved'],
    returned: ['Pending approval'],
    rejected: ['Pending approval'],
  },
  'schedule_milestones': {
    approved: ['Client certified'],
    'approved_with_comments': ['Client certified'],
    returned: ['Returned by client'],
    rejected: ['Returned by client'],
  },
  'payment_milestones': {
    approved: ['Client certified'],
    'approved_with_comments': ['Client certified'],
    returned: ['Completion claimed'],
    rejected: ['Not due'],
  },
  'ra_bills': {
    approved: ['Certified'],
    'approved_with_comments': ['Certified'],
    returned: ['Awaiting certification'],
    rejected: ['Awaiting certification'],
  },
  'itp_plans': {
    approved: ['Passed'],
    'approved_with_comments': ['Passed'],
    returned: ['Open'],
    rejected: ['Failed'],
  },
  'commissioning_tests': {
    approved: ['Passed'],
    'approved_with_comments': ['Passed'],
    returned: ['In progress'],
    rejected: ['Failed'],
  },
  // CR-28: the client's decision on an AVL recommendation. Returned means
  // the client wants the entry revised, so it goes back to Under review.
  'avl_register': {
    approved: ['Client approved'],
    'approved_with_comments': ['Client approved'],
    returned: ['Under review'],
    rejected: ['Client rejected'],
  },
  'performance_tests': {
    approved: ['Achieved'],
    'approved_with_comments': ['Achieved'],
    returned: ['In progress'],
    rejected: ['Not achieved'],
  },
  'handover_acceptance': {
    approved: ['Accepted'],
    'approved_with_comments': ['Accepted with comments'],
    returned: ['Ready for acceptance'],
    rejected: ['Rejected'],
  },
  'warranty_calls': {
    approved: ['Rectified'],
    'approved_with_comments': ['Rectified'],
    returned: ['In progress'],
    rejected: ['Open'],
  },
};

function normaliseDecision(decision: unknown): string | null {
  const d = String(decision ?? '').toLowerCase();
  if (d === 'pending') return null;
  if (d === 'approved with comments') return 'approved_with_comments';
  if (d === 'approved') return 'approved';
  if (d === 'returned') return 'returned';
  if (d === 'rejected') return 'rejected';
  return null;
}

async function syncSourceRegisterStatus(
  record: IRecord,
  decision: unknown,
): Promise<void> {
  const outcome = normaliseDecision(decision);
  if (!outcome) return;

  const data = record.data as Record<string, unknown>;
  const registerKey =
    (typeof data.sourceRegister === 'string' && data.sourceRegister) || '';
  const ref = typeof data.linkedRef === 'string' ? data.linkedRef : '';
  if (!registerKey || !ref || !ref.trim()) return;

  const map = DECISION_STATUS_MAP[registerKey];
  if (!map) return;
  const targetStatuses = map[outcome];
  if (!targetStatuses) return;

  const source = await DataRecord.findOne({
    typeKey: registerKey,
    ref: ref.trim(),
    deletedAt: null,
  })
    .select('data')
    .exec();
  if (!source) return;

  // The decision must be expressible in the source register's own status
  // vocabulary. A register that renamed its statuses must not get a value
  // the engine would reject on the next write.
  const allowed = String(source.data?.status ?? '');
  const target = targetStatuses.find(
    (s) => s === allowed || s === targetStatuses[0],
  );
  if (!target) return;

  try {
    await DataRecord.updateOne(
      { _id: source._id },
      { $set: { 'data.status': target } },
    ).exec();
  } catch (err) {
    logger.warn(
      {
        clientApproval: record.ref,
        sourceRegister: registerKey,
        ref: ref,
        err: String(err),
      },
      'source register status sync failed',
    );
  }
}

/**
 * CR-08 lock: once a decision is recorded on a client_approvals row, the row
 * is read-only. Corrections are a new row that references this one — the audit
 * log keeps both. `clientApprovals:update` is deliberately not a bypass, so
 * even an admin cannot rewrite history here.
 */
const LOCKED_DECISIONS = new Set(['Approved', 'Approved with comments', 'Returned', 'Rejected']);

/**
 * The material-section close loop. A GRN raised against a PO carries the PO
 * reference; when the GRN inspects good, its received quantity rolls up into
 * the PO's `receivedQty` and the PO closes once every unit of the material is
 * accounted for.
 *
 * The roll-up is idempotent: `receivedQty` is recomputed as the sum of every
 * non-rejected GRN quantity against that PO, never incremented per save. A
 * GRN edited or a second partial receipt lands without double-counting. A
 * Rejected GRN books nothing. The PO flips to Closed when its quantity is
 * fully received; a shortfall leaves it open for the balance to be received
 * or the PO to be closed manually.
 */
export async function syncPoFromGrn(record: IRecord): Promise<void> {
  const data = record.data as Record<string, unknown>;
  const poRef = String(data.poRef ?? '').trim();
  if (!poRef) return;

  // All GRN rows against this PO that inspected good, this one included —
  // every receipt word in the GRN's own project, so a GRN saved under the
  // PO's picker label (its item) still lands in the PO's total.
  const receipts = await DataRecord.find({
    typeKey: 'goods_receipts',
    'data.poRef': { $ne: '' },
    ...(record.projectId ? { projectId: record.projectId } : {}),
    deletedAt: null,
    'data.status': { $in: ['Accepted', 'Part accepted'] },
  })
    .select('data')
    .exec();
  const words = new Map<string, number>();
  for (const r of receipts) {
    const w = String(r.data?.poRef ?? '').trim();
    if (w) words.set(w, (words.get(w) ?? 0) + Number(r.data?.quantity ?? 0));
  }

  // The CR order behind the word: its register ref, series number, or — for
  // a GRN saved under the PO's picker label — the item text itself.
  const po = await DataRecord.findOne({
    typeKey: 'raise_po',
    deletedAt: null,
    $or: [{ 'data.poNo': poRef }, { ref: poRef }, { 'data.item': poRef }],
  })
    .select('data')
    .exec();
  if (!po) {
    logger.warn({ grn: record.ref, poRef }, 'GRN PO roll-up: PO not found, skipped');
    return;
  }

  const receivedTotal =
    words.get(poRef) ??
    words.get(po.ref) ??
    words.get(String(po.data?.item ?? '').trim()) ??
    words.get(String(po.data?.poNo ?? '').trim()) ??
    0;
  if (!po) {
    logger.warn({ grn: record.ref, poRef }, 'GRN PO roll-up: PO not found, skipped');
    return;
  }

  const poQty = Number(po.data?.quantity ?? 0);
  const patch: Record<string, unknown> = { 'data.receivedQty': receivedTotal };
  // Closed for the material when the PO quantity is fully received.
  if (poQty > 0 && receivedTotal >= poQty) patch['data.status'] = 'Closed';

  try {
    await DataRecord.updateOne({ _id: po._id }, { $set: patch }).exec();
  } catch (err) {
    logger.warn({ grn: record.ref, poRef, err: String(err) }, 'GRN PO roll-up failed');
  }
}

/**
 * The next process after a PO is raised: the order's delivery moves into
 * the expediting log. This opens that row — one per PO, idempotent — and
 * stamps the link back on the PO, so the expediting register and the order
 * stay one record of the delivery. A hand-opened expediting row against the
 * PO is reused, not duplicated. Best-effort: a failure logs, and the
 * expediting row is still openable by hand.
 *
 * Two triggers open it: the PO's approval chain clearing (the primary one —
 * an approved order is in the delivery process, vendor word or not) and the
 * vendor's 'Accepted' acknowledgement (the secondary one, which still fires
 * for an order that was approved before this behaviour existed — the
 * expeditingRef stamp keeps both triggers a one-shot).
 */
export async function openExpeditingForPo(record: IRecord, actor: Actor): Promise<void> {
  const data = record.data as Record<string, unknown>;

  // Idempotent: a PO already stamped with its expediting link is done.
  if (String(data.expeditingRef ?? '').trim() !== '') return;

  try {
    const expType = await RecordType.findOne({ key: 'expediting_logs', deletedAt: null }).exec();
    if (!expType) {
      logger.warn({ po: record.ref }, 'expediting_logs register missing, no expediting row opened');
      return;
    }

    const poRef = record.ref;
    const item = String(data.item ?? '').trim() || poRef;
    const serviceLine = String(data.serviceLine ?? '').trim() || 'EPC';
    const expData: Record<string, unknown> = {
      poRef,
      serviceLine,
      item,
      vendor: String(data.vendor ?? ''),
      status: 'On track',
    };
    // The promise/expected dates ride from the PO so the log starts honest.
    const promised = data.promised;
    if (promised !== undefined && promised !== null && String(promised).trim() !== '') expData.promisedDate = promised;
    const delivery = data.deliveryDate;
    if (delivery !== undefined && delivery !== null && String(delivery).trim() !== '') expData.expectedDate = delivery;

    // A hand-opened expediting row against this PO is reused, not duplicated.
    const existing = await DataRecord.findOne({
      typeKey: 'expediting_logs',
      'data.poRef': poRef,
      deletedAt: null,
    }).exec();

    let expRow: IRecord;
    if (existing) {
      const ed = existing.data as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (String(ed.vendor ?? '').trim() === '') patch.vendor = expData.vendor;
      if (String(ed.item ?? '').trim() === '') patch.item = item;
      if (Object.keys(patch).length > 0) {
        await DataRecord.updateOne({ _id: existing._id }, { $set: patch }).exec();
      }
      expRow = existing;
    } else {
      const seq = await nextSeq(expType.key);
      expRow = await DataRecord.create({
        typeKey: expType.key,
        seq,
        ref: formatRef(expType.refPrefix, seq),
        projectId: record.projectId,
        clientId: record.clientId,
        data: expData,
        createdBy: actor,
        updatedBy: actor,
      });
    }

    // Stamp the link back on the PO so the register and the log agree.
    data.expeditingRef = expRow.ref;
    record.markModified('data');
    await record.save();

    logger.info({ po: poRef, exp: expRow.ref }, 'expediting row opened from PO vendor acceptance');
  } catch (err) {
    logger.warn({ po: record.ref, err: String(err) }, 'expediting row auto-open from PO acceptance failed');
  }
}

/**
 * The delivery side of the GRN roll-up: syncPoFromGrn books received
 * quantity onto the raise_po register; this one covers the two live
 * registers the acknowledgement tab runs on. A GRN accepted against a PO
 * moves that order's received percentage and delivery word forward — and
 * stamps the arrival and the receipt link onto the PO's expediting row — so
 * the "Received" bar, the Delivered word and the delivery tracker all follow
 * the goods. Idempotent: the totals recompute from every accepted GRN row,
 * so an edit or a re-save settles to the same state. Best-effort like the
 * GRN roll-up itself: a failure logs, never fails the GRN save.
 */
/**
 * Resolve the GRN's PO reference word to the live purchase_orders row.
 *
 * The GRN's PO picker is live and project-scoped: it offers the purchase-order
 * rows and stores the row's picker label — the PO's item, its titleField.
 * Old receipts carry the register ref or the series number instead. Every
 * matcher therefore accepts all three words and returns the aliases that
 * receipt-grouping queries need.
 */
export async function resolveGrnPoAliases(
  grnPoRef: string,
  projectId?: string,
): Promise<{ po: IRecord | null; aliases: string[] }> {
  const word = grnPoRef.trim();
  const or: Array<Record<string, unknown>> = [
    { ref: word },
    { 'data.poNo': word },
    { 'data.item': word },
  ];
  if (projectId) or.push({ projectId });
  const po = await DataRecord.findOne({
    typeKey: 'purchase_orders',
    $or: or,
    deletedAt: null,
  })
    .select('ref data')
    .exec() as unknown as IRecord | null;
  if (!po) return { po: null, aliases: [word] };
  const aliases = new Set<string>([word, po.ref]);
  const series = String(po.data.poNo ?? '').trim();
  if (series) aliases.add(series);
  return { po, aliases: [...aliases] };
}

export async function syncPoRegistersFromGrn(record: IRecord): Promise<void> {
  const data = record.data as Record<string, unknown>;
  const grnPoRef = String(data.poRef ?? '').trim();
  if (!grnPoRef) return;

  try {
    // The live order behind this GRN: by its picker label (item), its
    // register ref, or its series number.
    const { po, aliases } = await resolveGrnPoAliases(
      grnPoRef,
      record.projectId ? String(record.projectId) : undefined,
    );

    const keys = new Set<string>([grnPoRef]);
    if (po) {
      for (const a of aliases) keys.add(a);
    }

    // Everything received for this PO, this GRN included.
    const receipts = await DataRecord.find({
      typeKey: 'goods_receipts',
      'data.poRef': { $in: [...keys] },
      'data.status': { $in: ['Accepted', 'Part accepted'] },
      deletedAt: null,
    })
      .select('ref data')
      .exec();
    if (receipts.length === 0) return;
    const receivedTotal = receipts.reduce((sum, r) => sum + Number(r.data?.quantity ?? 0), 0);

    if (po) {
      const poData = po.data as Record<string, unknown>;
      const poQty = Number(poData.qty ?? 0);
      const patch: Record<string, unknown> = {
        'data.receivedPct': poQty > 0 ? Math.min(100, Math.round((receivedTotal / poQty) * 100)) : 0,
      };
      // Delivery words follow the goods; the order-state words (draft, in
      // approval, cancelled) do not — only an in-flight delivery state moves.
      const status = String(poData.status ?? '');
      const IN_PROGRESS = new Set(['In production', 'Part received', 'On track', 'Delayed']);
      if (IN_PROGRESS.has(status) || status === '') {
        patch['data.status'] = poQty > 0 && receivedTotal >= poQty ? 'Delivered' : 'Part received';
      }
      await DataRecord.updateOne({ _id: po._id }, { $set: patch }).exec();
    }

    // The delivery tracker: the PO's expediting row books the arrival and the
    // receipt link, and moves to Delivered only when the order is fully
    // received — a partial landing keeps the delivery's own word. An
    // escalation keeps its word too: goods landing does not clear a delay
    // that was escalated.
    const fullyReceived =
      po !== null && Number((po.data as Record<string, unknown>).qty ?? 0) > 0 &&
      receivedTotal >= Number((po.data as Record<string, unknown>).qty ?? 0);
    const arrival = data.receivedOn;
    const expPatch: Record<string, unknown> = { 'data.grnRef': record.ref };
    if (arrival !== undefined && arrival !== null && String(arrival).trim() !== '') {
      expPatch['data.actualArrival'] = arrival;
    }
    if (fullyReceived) expPatch['data.status'] = 'Delivered';
    await DataRecord.updateMany(
      {
        typeKey: 'expediting_logs',
        'data.poRef': { $in: po ? aliases : [grnPoRef] },
        'data.status': { $in: ['On track', 'Dispatched', 'Delayed'] },
        deletedAt: null,
      },
      { $set: expPatch },
    ).exec();
  } catch (err) {
    logger.warn({ grn: record.ref, poRef: grnPoRef, err: String(err) }, 'GRN delivery roll-up failed');
  }
}

/**
 * The payment side of the delivery chain: a GRN that verified goods —
 * accepted, or part-accepted as a progress delivery — is what a vendor
 * payment is released against. This opens the vendor payment release row
 * (one per GRN, idempotent) with the PO, vendor and receipt linked, and
 * starts its approval chain so the register reads Under approval at a
 * glance. The release then rides the normal matrix: Commercial/Finance
 * clears, PMD or CEO sanctions by band. Best-effort like the delivery
 * roll-up: a failure logs and leaves the GRN intact, so the payment row is
 * still raisable by hand.
 *
 * The chain open is a deferred import: the approval bridge sits upstream of
 * this module in the import graph (approval-trigger -> workflow.service ->
 * record.service), so a static require would cycle; a dynamic one resolves
 * after this module is fully evaluated.
 */
export async function openVendorPaymentFromGrn(record: IRecord, actor: Actor): Promise<void> {
  const data = record.data as Record<string, unknown>;
  const status = String(data.status ?? '');
  if (status !== 'Accepted' && status !== 'Part accepted') return;
  const grnPoRef = String(data.poRef ?? '').trim();
  if (!grnPoRef) return;

  try {
    // One release per receipt: a GRN already with a payment row is done, no
    // matter the row's own state (a rejected one is resubmitted, not
    // re-raised). The receipt may be linked by its register ref (auto rows)
    // or by its picker label — its item, what the live GRN picker stores —
    // so the guard matches both words.
    const grnWords = [record.ref];
    const grnLabel = String(data.item ?? '').trim();
    if (grnLabel) grnWords.push(grnLabel);
    const existing = await DataRecord.findOne({
      typeKey: 'vendor_payments',
      'data.grnRef': { $in: grnWords },
      deletedAt: null,
    }).exec();
    if (existing) return;

    const { po } = await resolveGrnPoAliases(
      grnPoRef,
      record.projectId ? String(record.projectId) : undefined,
    );
    const vendor = po ? String(po.data.vendor ?? '') : '';

    const payType = await RecordType.findOne({ key: 'vendor_payments', deletedAt: null }).exec();
    if (!payType) {
      logger.warn({ grn: record.ref }, 'vendor_payments register missing, no payment row opened');
      return;
    }

    // The payment row carries the PO's register ref when the order resolves,
    // so its own register reads PO-####; otherwise it keeps the GRN's word.
    const payData: Record<string, unknown> = {
      poRef: po?.ref ?? grnPoRef,
      vendor,
      amount: Number(data.amount ?? 0) || 0,
      basis: 'GRN verified',
      grnRef: record.ref,
      status: 'Raised',
    };
    const seq = await nextSeq(payType.key);
    const created = await DataRecord.create({
      typeKey: payType.key,
      seq,
      ref: formatRef(payType.refPrefix, seq),
      projectId: record.projectId,
      clientId: record.clientId,
      data: payData,
      createdBy: actor,
      updatedBy: actor,
    });

    // Open its release chain now. A failure leaves the row 'Raised' — the
    // boot backfill (or the register's Send for approval) opens it later.
    try {
      const { startApprovalForRecord } = await import('./approval-trigger.js');
      const approvalId = await startApprovalForRecord(created, payType.key, actor.id, actor.email);
      if (approvalId) {
        created.data = { ...(created.data as Record<string, unknown>), approvalId };
        created.markModified('data');
        await created.save();
        // A GRN-verified release is already verified: clear the chain's own
        // verification step so it lands with Commercial / Finance directly,
        // not parked at step 1 waiting for a human to re-sign the receipt.
        const { clearGrnVerificationStep } = await import('../workflow/workflow.service.js');
        await clearGrnVerificationStep(approvalId, {
          id: actor.id,
          email: actor.email,
          name: actor.name,
        });
      }
    } catch (chainErr) {
      logger.warn(
        { grn: record.ref, pay: created.ref, err: String(chainErr) },
        'vendor payment chain open failed — row left Raised for the backfill',
      );
    }

    logger.info({ grn: record.ref, pay: created.ref, poRef: grnPoRef }, 'vendor payment release opened from GRN verification');
  } catch (err) {
    logger.warn({ grn: record.ref, poRef: grnPoRef, err: String(err) }, 'vendor payment row auto-open from GRN failed');
  }
}

function assertClientApprovalEditable(record: IRecord, typeKey: string): void {
  if (typeKey !== 'client_approvals') return;
  const decision = String((record.data as Record<string, unknown>).decision ?? '');
  if (LOCKED_DECISIONS.has(decision)) {
    throw errors.forbidden(
      'This client approval row is locked. Its decision has been recorded; a correction is a new row with the reason, not an edit of this one.',
    );
  }
}

/**
 * The task list is editable after it is saved until the PM finally approves it.
 * A task at 'Approved by PM' is locked: the only legal move out of the lock is
 * a status-only change to 'Reopened'. No other field may change while locked,
 * and a locked task cannot be deleted — reopen it first.
 */
/**
 * Client log: an NCR/CAR closes only with its corrective actions recorded.
 * The three fields — Correction (immediate fix), Corrective action,
 * Preventive action — are the record of what was learned, and they must
 * stay on the row once it closes. A CAPA-blank closure is the exact gap the
 * log calls out. A Defer row is exempt: a deferral carries its own reason,
 * not the three actions.
 */
function assertNcrCapaComplete(typeKey: string, data: Record<string, unknown>): void {
  if (typeKey !== 'ncr_register') return;
  if (String(data.status ?? '') !== 'Closed') return;
  if (String(data.type ?? 'NCR') === 'Defer') return;
  const missing: string[] = [];
  const pairs: Array<[string, string]> = [
    ['correction', 'Correction (immediate fix)'],
    ['correctiveAction', 'Corrective action'],
    ['preventiveAction', 'Preventive action'],
  ];
  for (const [key, label] of pairs) {
    if (!String(data[key] ?? '').trim()) missing.push(label);
  }
  if (missing.length === 0) return;
  throw errors.validation(
    `The NCR cannot be closed without its corrective actions. Record: ${missing.join(', ')}.`,
  );
}

/**
 * An approved record is frozen. The approval chain is the record's
 * lifecycle: once the chain resolves to `approved`, the row is a settled
 * fact — nobody edits or deletes it, on any screen, by any user. A
 * correction is a new record (a new row, its own chain), not a rewrite.
 * Pending, rejected and cancelled records stay editable: they are still
 * moving through the chain.
 */
/**
 * W5 (CR-33): the preventive-maintenance loop.
 *
 * The equipment master owns the frequency; the maintenance schedule owns
 * the work. Two edges close the circle:
 *
 * 1. An asset that gets a PM frequency (create or edit) auto-generates
 *    its first preventive work order on the schedule, due one cycle out,
 *    and keeps the asset's "Next PM due" honest.
 * 2. Completing a preventive work order that carries the asset ref rolls
 *    the clock forward by one cycle and books the next order — a PM can
 *    never slip unnoticed because the previous one was done.
 *
 * Work orders the operator raises by hand (no asset ref) are untouched;
 * the loop only drives orders it creates itself.
 */
const PM_FREQUENCY_DAYS: Record<string, number> = {
  Monthly: 30,
  Quarterly: 91,
  'Six-monthly': 182,
  Yearly: 365,
};

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function scheduleFirstPm(asset: IRecord): Promise<void> {
  const data = asset.data as Record<string, unknown>;
  const freq = String(data.pmFrequency ?? 'None');
  const days = PM_FREQUENCY_DAYS[freq];
  if (!days) return;

  // First occurrence: a date the operator set, else one cycle from today.
  const base =
    typeof data.nextPmDate === 'string' && data.nextPmDate
      ? data.nextPmDate
      : addDays(new Date().toISOString().slice(0, 10), days);

  const open = await DataRecord.findOne({
    typeKey: 'maintenance_schedule',
    'data.assetRef': asset.ref,
    'data.type': 'Preventive',
    'data.status': { $in: ['Scheduled', 'In progress'] },
    deletedAt: null,
  }).exec();
  if (open) return; // a PM is already queued for this asset

  // Register rows mint their own ref through the type's counter, so the
  // auto order carries one too — a missing ref would break the backfill's
  // dedupe key and the register's display.
  const msType = await RecordType.findOne({ key: 'maintenance_schedule', deletedAt: null }).exec();
  const seq = await nextSeq('maintenance_schedule');
  const ref = formatRef(msType?.refPrefix ?? 'MS', seq);
  const row = await DataRecord.create({
    typeKey: 'maintenance_schedule',
    seq,
    ref,
    projectId: asset.projectId ?? undefined,
    data: {
      assetName: String(data.name ?? asset.ref),
      assetRef: asset.ref,
      type: 'Preventive',
      scheduledDate: base,
      status: 'Scheduled',
    },
    createdBy: asset.createdBy ?? asset.updatedBy,
    updatedBy: asset.updatedBy ?? asset.createdBy,
  });
  try {
    await DataRecord.updateOne(
      { _id: asset._id },
      { $set: { 'data.nextPmDate': base } },
    ).exec();
    logger.info({ asset: asset.ref, pmRow: row.ref, due: base }, 'auto-scheduled first PM work order');
  } catch (err) {
    logger.warn({ asset: asset.ref, err: String(err) }, 'auto PM scheduling failed');
  }
}

async function rollNextPm(scheduleRow: IRecord): Promise<void> {
  const data = scheduleRow.data as Record<string, unknown>;
  const assetRef = String(data.assetRef ?? '').trim();
  if (!assetRef || String(data.type ?? '') !== 'Preventive') return;
  if (String(data.status ?? '') !== 'Completed') return;

  const asset = await DataRecord.findOne({
    typeKey: 'assets_register',
    ref: assetRef,
    deletedAt: null,
  }).exec();
  if (!asset) return;
  const adata = asset.data as Record<string, unknown>;
  const days = PM_FREQUENCY_DAYS[String(adata.pmFrequency ?? 'None')];
  if (!days) return;

  // Roll the asset clock from its current due date (fallback: today), and
  // book the next preventive order — only if none is open yet.
  const anchor =
    typeof adata.nextPmDate === 'string' && adata.nextPmDate
      ? adata.nextPmDate
      : new Date().toISOString().slice(0, 10);
  const nextDue = addDays(anchor, days);

  const open = await DataRecord.findOne({
    typeKey: 'maintenance_schedule',
    'data.assetRef': assetRef,
    'data.type': 'Preventive',
    'data.status': { $in: ['Scheduled', 'In progress'] },
    deletedAt: null,
  }).exec();
  if (!open) {
    const msType = await RecordType.findOne({ key: 'maintenance_schedule', deletedAt: null }).exec();
    const seq = await nextSeq('maintenance_schedule');
    const ref = formatRef(msType?.refPrefix ?? 'MS', seq);
    await DataRecord.create({
      typeKey: 'maintenance_schedule',
      seq,
      ref,
      projectId: asset.projectId ?? undefined,
      data: {
        assetName: String(adata.name ?? assetRef),
        assetRef,
        type: 'Preventive',
        scheduledDate: nextDue,
        status: 'Scheduled',
      },
      createdBy: scheduleRow.createdBy ?? scheduleRow.updatedBy,
      updatedBy: scheduleRow.updatedBy ?? scheduleRow.createdBy,
    }).catch((err: unknown) =>
      logger.warn({ assetRef, err: String(err) }, 'auto next-PM creation failed'),
    );
  }
  await DataRecord.updateOne(
    { _id: asset._id },
    { $set: { 'data.nextPmDate': nextDue } },
  ).exec();
  logger.info({ assetRef, nextDue, queued: !open }, 'PM loop rolled to next occurrence');
}

async function assertRecordNotApproved(
  typeKey: string,
  record: IRecord,
  actorRole?: string,
  incoming?: Record<string, unknown>,
): Promise<void> {
  const inst = await ApprovalInstance.findOne({
    entity: typeKey,
    entityId: record.ref,
    status: 'approved',
    deletedAt: null,
  })
    .select('id')
    .exec();
  if (!inst) return;
  // Client DSR log (item 5): once the chain approves a daily site report the
  // row is frozen — but the project manager is the one correction path. The
  // PM alone may still edit or delete the report; every other role,
  // including the project engineer who signed it off, is locked out.
  if (typeKey === 'dsr_entries' && actorRole === 'projectmanager') return;
  // Vendor acknowledgement: a cleared PO row is frozen against commercial
  // edits, but the commercial desk still tracks the vendor's side of the
  // order — did it arrive, get reviewed, accepted or rejected. The only
  // permitted write on a frozen PO touches exactly the three ack fields;
  // anything more rewrites the approved order and stays forbidden.
  if (typeKey === 'purchase_orders' && incoming) {
    const ACK_KEYS = new Set(['vendorAck', 'vendorAckOn', 'vendorAckNote']);
    const changed = Object.keys(incoming).filter((k) => ACK_KEYS.has(k));
    if (changed.length > 0 && changed.length === Object.keys(incoming).length) return;
  }
  // An indent the chain approved is a settled fact, but the commercial desk
  // still runs the next process on it: marking it Ordered the moment the PO
  // is raised. The one permitted write is the status word alone, to
  // Ordered — any other field is still an approved-fact rewrite.
  if (typeKey === 'boq_indents' && incoming) {
    const keys = Object.keys(incoming);
    if (keys.length === 1 && keys[0] === 'status' && String(incoming.status) === 'Ordered') return;
  }
  // RFQ rows: no approval chain anymore — the register's own status
  // dropdown is the only lifecycle. If a row still carries a settled
  // instance from the old chain (frozen for everyone), the dropdown's
  // status word is the one move it may make; item rewrites stay forbidden.
  if (typeKey === 'rfq_registers' && incoming) {
    const keys = Object.keys(incoming);
    const STATUS_WORDS = new Set(['Draft', 'Ready to issue', 'Issued', 'Cancelled']);
    if (keys.length === 1 && keys[0] === 'status' && STATUS_WORDS.has(String(incoming.status))) return;
  }
  throw errors.forbidden(
    `This record has been approved and is frozen. Editing or deleting it would rewrite an approved fact — a correction is a new record, not a change to this one.`,
  );
}

function assertTaskEditable(record: IRecord, typeKey: string, input: Record<string, unknown>): void {
  if (typeKey !== 'tasks') return;
  const status = String((record.data as Record<string, unknown>).status ?? '');
  if (status !== 'Approved by PM') return;
  const incoming = input.data as Record<string, unknown> | undefined;
  const nextStatus = incoming ? String(incoming.status ?? '') : '';
  const statusOnly =
    incoming !== undefined &&
    Object.keys(incoming).length === 1 &&
    'status' in incoming;
  if (!(nextStatus === 'Reopened' && statusOnly)) {
    throw errors.forbidden(
      'This task is approved by the PM and locked. To change it, reopen it first (status to Reopened), then edit.',
    );
  }
}

/**
 * CR-13: an approved or published daily progress report is locked.
 *
 * A "Published to client" row is frozen completely — the client has it, so
 * changing it silently would rewrite what they saw. A correction is a new
 * revision row with a reason. An "Approved" row allows exactly one move: the
 * publish act, which flips the status to "Published to client". No other
 * field may change on either locked state.
 */
function assertDprEditable(record: IRecord, partial: Record<string, unknown>): void {
  const status = String((record.data as Record<string, unknown>).status ?? '');
  if (status !== 'Approved' && status !== 'Published to client') return;

  if (status === 'Published to client') {
    throw errors.forbidden(
      'This daily progress report is published to the client and locked. A correction is a new revision with a reason, not an edit of this one.',
    );
  }

  // Approved: the only permitted change is the publish act. The form sends
  // a full payload, so diff incoming values against the stored row: every
  // unchanged key is noise, the publish act is the one differing key whose
  // value is "Published to client". Anything else is a forbidden edit.
  const stored = record.data as Record<string, unknown>;
  const changedKeys = Object.keys(partial).filter(
    (k) => JSON.stringify(partial[k]) !== JSON.stringify(stored[k]),
  );
  const isPublish =
    changedKeys.length === 1 &&
    changedKeys[0] === 'status' &&
    partial.status === 'Published to client';
  if (!isPublish) {
    throw errors.forbidden(
      'This daily progress report is approved and locked. Only the publish act is permitted; a correction is a new revision with a reason.',
    );
  }
}

/**
 * RFQ indent-quantity check (backend mirror of the frontend's
 * `checkRfqIndentQty` in `RfqFormBody.tsx`): an RFQ row's lines may not ask
 * for more than its linked indent's outstanding quantity.
 *
 * Outstanding = original indent quantity (the `boq_indents` row's lines)
 * minus the total quantity the OTHER active RFQs against the same indent
 * already ask for. `Closed` is the register's terminal/cancel word, so a
 * closed RFQ released its quantity back to the indent and does not count as
 * coverage. Derived live on every write: creating an RFQ lowers what is
 * left, and closing one — or reducing its lines — frees it again.
 */
/** One quantity claim on an indent's outstanding: which indent (`ref`), the
 *  BOQ item it covers (`boqRef`, the cap's key) and how much the RFQ asks. */
interface IndentClaim {
  ref: string;
  boqRef: string;
  qty: number;
}

/** The indent-sourced quantity claims an RFQ row carries. Two shapes, both
 *  honoured so a redesign row and a legacy row cap identically:
 *  - legacy: the head `prRef` links one indent; every `lines` row draws it.
 *  - redesigned: the per-item `rfqItems` table, where each row's own
 *    `source === 'indent'` names the indent (`sourceRef`) it draws from, and
 *    `itemCode` is the BOQ ref the item covers (the cap's key). */
function rfqIndentClaims(data: Record<string, unknown>): IndentClaim[] {
  const out: IndentClaim[] = [];
  const headRef = String(data.prRef ?? '').trim();
  if (headRef !== '' && Array.isArray(data.lines)) {
    for (const r of data.lines) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const row = r as Record<string, unknown>;
      const boqRef = String(row.boqRef ?? '').trim();
      if (boqRef === '') continue;
      out.push({ ref: headRef, boqRef, qty: Number(row.qty) || 0 });
    }
  }
  if (Array.isArray(data.rfqItems)) {
    for (const r of data.rfqItems) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const row = r as Record<string, unknown>;
      if (String(row.source ?? '').trim() !== 'indent') continue;
      const indentRef = String(row.sourceRef ?? '').trim();
      if (indentRef === '') continue; // no indent named: not a cap claim
      const boqRef = String(row.itemCode ?? '').trim();
      out.push({ ref: indentRef, boqRef, qty: Number(row.qty) || 0 });
    }
  }
  return out;
}

async function assertRfqIndentQty(selfId: unknown, data: Record<string, unknown>): Promise<void> {
  const claims = rfqIndentClaims(data);
  if (claims.length === 0) return;
  const linesOf = (d: Record<string, unknown>): Array<{ boqRef: string; qty: number }> =>
    Array.isArray(d.lines)
      ? d.lines
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r))
          .map((r) => ({ boqRef: String(r.boqRef ?? '').trim(), qty: Number(r.qty) || 0 }))
          .filter((l) => l.boqRef !== '')
      : [];
  // One claim entry per RFQ row: its own lines AND its per-item indent claims,
  // both keyed to the indent that row is linked to.
  const claimsOf = (d: Record<string, unknown>): Array<{ ref: string; boqRef: string; qty: number }> => {
    const legacy = linesOf(d);
    const headRef = String(d.prRef ?? '').trim();
    const out: Array<{ ref: string; boqRef: string; qty: number }> =
      headRef !== '' ? legacy.map((l) => ({ ref: headRef, ...l })) : [];
    if (Array.isArray(d.rfqItems)) {
      for (const r of d.rfqItems) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
        const row = r as Record<string, unknown>;
        if (String(row.source ?? '').trim() !== 'indent') continue;
        const indentRef = String(row.sourceRef ?? '').trim();
        if (indentRef === '') continue;
        out.push({ ref: indentRef, boqRef: String(row.itemCode ?? '').trim(), qty: Number(row.qty) || 0 });
      }
    }
    return out;
  };
  // The check must see every indent / RFQ in the register — the same live,
  // unscoped set `records.list` returns.
  const [indents, rfqs] = await Promise.all([
    DataRecord.find({ typeKey: 'boq_indents', deletedAt: null, isActive: true }).exec(),
    DataRecord.find({ typeKey: 'rfq_registers', deletedAt: null, isActive: true }).exec(),
  ]);
  const id = String(selfId ?? '');
  // One pass per distinct indent this row draws from.
  for (const ref of [...new Set(claims.map((c) => c.ref))]) {
    const indent =
      indents.find((i) => i.ref === ref) ??
      indents.find((i) => String((i.data as Record<string, unknown>).prNo ?? '').trim() === ref) ??
      null;
    if (!indent) continue; // no live indent behind the ref: nothing to cap to
    const original = new Map<string, number>();
    for (const l of linesOf(indent.data as Record<string, unknown>)) {
      original.set(l.boqRef, (original.get(l.boqRef) ?? 0) + l.qty);
    }
    if (original.size === 0) continue; // the indent carries no items: uncapped
    // What the OTHER active RFQs already ask of this indent, per item — from
    // either row shape. `Closed` / `Cancelled` rows released their quantity.
    const covered = new Map<string, number>();
    for (const r of rfqs) {
      if (id !== '' && String(r._id.toString()) === id) continue; // an edit gives its own claims back
      const st = String(r.data.status ?? '');
      if (st === 'Closed' || st === 'Cancelled') continue;
      for (const c of claimsOf(r.data as Record<string, unknown>)) {
        if (c.ref !== ref) continue;
        if (!original.has(c.boqRef)) continue;
        covered.set(c.boqRef, (covered.get(c.boqRef) ?? 0) + c.qty);
      }
    }
    for (const c of claims.filter((x) => x.ref === ref)) {
      if (!original.has(c.boqRef)) continue; // item not on this indent: not capped
      const outstanding = Math.max(0, (original.get(c.boqRef) ?? 0) - (covered.get(c.boqRef) ?? 0));
      if (c.qty > outstanding + 1e-9) {
        const cov = covered.get(c.boqRef) ?? 0;
        throw errors.validation(
          `Item ${c.boqRef}: RFQ qty ${c.qty} exceeds the outstanding indent qty of ${outstanding} (indent ${ref}: original ${outstanding + cov}, already ${cov} in other active RFQs).`,
        );
      }
    }
  }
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

  // The three CR-31 KYC registers link on a normalized org-name key, not on
  // the raw spelling: recompute it from this row's orgName on every write so
  // "7.2 TPD Org" and "7.2TPD Org" stay linked to the same files.
  applyKycOrgKey(type.key, data);

  // Client DSR log (item 6): the add form's single entry word, "Submit for
  // approval", is a verb, not a stored status. The row is born in the
  // register's own pre-chain word and the chain stamps it in flight, so the
  // stored vocabulary never carries the form's phrasing.
  if (type.key === 'dsr_entries' && data.status === 'Submit for approval') {
    data.status = 'WIP';
  }

  // Client log: an NCR/CAR cannot be closed with its CAPA blank.
  assertNcrCapaComplete(type.key, data);

  // An RFQ's lines may not over-commit the quantity of the indent it is
  // raised against (see assertRfqIndentQty).
  if (type.key === 'rfq_registers') await assertRfqIndentQty(null, data);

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

  // Material section: a GRN raised against a PO books its received quantity
  // onto the PO and closes the PO for that material once fully received.
  if (type.key === 'goods_receipts') {
    await syncPoFromGrn(created);
    // The live registers behind the acknowledgement tab get the same goods:
    // the order's received % and the delivery tracker's arrival and GRN link.
    await syncPoRegistersFromGrn(created);
    // A verified receipt is what a payment is released against: open the
    // vendor payment release row and its chain.
    await openVendorPaymentFromGrn(created, actor);
  }

  // Secondary trigger: a PO created already carrying the vendor's 'Accepted'
  // word opens its delivery row the same way an approval does. The approval
  // path is the primary trigger; this covers the rare case of a row born
  // accepted. Gated so a plain create does not open expediting.
  if (type.key === 'purchase_orders' && String(created.data.vendorAck ?? '') === 'Accepted') {
    await openExpeditingForPo(created, actor);
  }

  // W5: an equipment row raised with a PM frequency books its first
  // preventive work order straight onto the maintenance schedule.
  if (type.key === 'assets_register') await scheduleFirstPm(created);

  // CR-31: adding a KYC onboarding file opens its organization document set
  // so the next process (GST, firm PAN, deed uploads) happens on that row,
  // and the bank details row that follows the organization set — all three
  // registers line up on one save, not just at the next boot.
  if (type.key === 'client_onboarding') {
    const org = await autoCreateLinkedOrgKyc(created, actor);
    if (org) await autoCreateLinkedBankKyc(org, actor);
  }

  // CR-31: the bank details file is the next process after the organization
  // document set. A hand-created org row that already lands complete must
  // not leave that process missing, so run the same check on create.
  if (type.key === 'client_org_kyc') await autoCreateLinkedBankKyc(created, actor);

  return created;
}

/**
 * The three CR-31 KYC registers describe one organization, so every row of
 * them carries a normalized key of its orgName — "7.2 TPD Org" and
 * "7.2TPD Org" key identically. The link lookups and the boot backfill match
 * on this key, not on the raw spelling the operator typed, which is why the
 * registers could never line up when each register's name was typed
 * slightly differently.
 */
const KYC_LINK_KEYS = new Set(['client_onboarding', 'client_org_kyc', 'client_bank_kyc']);

function normalizeOrgKey(orgName: string): string {
  return orgName.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Stamps (or moves) a KYC row's orgNameKey from its current orgName. */
function applyKycOrgKey(typeKey: string, data: Record<string, unknown>): void {
  if (!KYC_LINK_KEYS.has(typeKey)) return;
  const key = normalizeOrgKey(String(data.orgName ?? '').trim());
  if (key) data.orgNameKey = key;
}

/**
 * Auto-open the organization KYC file when a client onboarding file is added.
 *
 * The onboarding register is the header: the organization-level document set
 * (GST, firm PAN, deed / incorporation documents) lives in client_org_kyc,
 * one row per onboarding file. Creating the header opens the document row
 * with its organization name and the link back to the onboarding file
 * (client_org_kyc.linkedOnboarding). The onboarding header itself no longer
 * carries a reverse link — the linkedOrgKyc field was dropped from the seed.
 *
 * Never throws into the create path: a failure logs and leaves the onboarding
 * row intact, so a missing catalogue or counter race cannot block the KYC
 * header. The org row is still creatable by hand later — auto-creation is a
 * convenience, not the source of truth.
 */
async function autoCreateLinkedOrgKyc(
  onboarding: IRecord,
  actor: Actor,
): Promise<IRecord | null> {
  try {
    const d = onboarding.data as Record<string, unknown>;

    const orgType = await RecordType.findOne({ key: 'client_org_kyc', deletedAt: null }).exec();
    if (!orgType) {
      logger.warn({ ref: onboarding.ref }, 'client_org_kyc register missing, no org KYC auto-created');
      return null;
    }

    const orgName = String(d.orgName ?? '').trim();
    const clientName = String(d.clientName ?? '').trim();
    if (!orgName) return null;
    const key = normalizeOrgKey(orgName);

    // Link by the normalized org-name key: one org holds one document set, so
    // the match key is this file's organization, not its client name, and
    // "7.2 TPD Org" reuses the file opened for "7.2TPD Org". Two onboarding
    // headers for the same org reuse one org KYC file.
    const existing = await DataRecord.findOne({
      typeKey: 'client_org_kyc',
      $or: [{ 'data.orgNameKey': key }, { 'data.orgName': orgName }],
      deletedAt: null,
    }).exec();
    if (existing) {
      // A reused file may still carry a stale "Linked onboarding file" value
      // (opened by hand, or before the onboarding lookup landed): repair it.
      if (clientName && existing.data !== undefined) {
        const od = existing.data as Record<string, unknown>;
        if (String(od.linkedOnboarding ?? '') !== clientName) {
          od.linkedOnboarding = clientName;
          if (!existing.data.orgNameKey) existing.data.orgNameKey = key;
          existing.markModified('data');
          await existing.save();
        }
      }
      logger.info(
        { onboarding: onboarding.ref, orgKyc: existing.ref },
        'onboarding add reused existing org KYC file',
      );
      return existing;
    }

    // The linkedOnboarding select on the org side offers the onboarding
    // register's title values (its titleField is clientName), so it stores
    // the client name, not the ref — the same value the datalist would save.
    // Run the type's validator so every absent required field (GST, firm
    // PAN, deed statuses…) lands with its default word instead of blank.
    // The non-partial validator rejects missing required fields, so seed
    // each absent key with its empty value first — for the required status
    // selects that is the field's default word ("Not attached").
    const payload: Record<string, unknown> = { orgName, orgNameKey: key, linkedOnboarding: clientName };
    for (const field of orgType.fields) {
      if (Object.prototype.hasOwnProperty.call(payload, field.key)) continue;
      payload[field.key] = emptyValue(field);
    }
    const orgData = validateData(orgType, payload, { partial: false });
    // orgNameKey is code state, not a declared field: the validator drops it
    // from the payload, so stamp it after validation and let Mongo keep it.
    orgData.orgNameKey = key;
    const seq = await nextSeq(orgType.key);
    const created = await DataRecord.create({
      typeKey: orgType.key,
      seq,
      ref: formatRef(orgType.refPrefix, seq),
      projectId: onboarding.projectId,
      clientId: onboarding.clientId,
      data: orgData,
      createdBy: actor,
      updatedBy: actor,
    });

    logger.info(
      { onboarding: onboarding.ref, orgKyc: created.ref },
      'org KYC auto-created from onboarding add',
    );
    return created;
  } catch (err) {
    logger.warn(
      { ref: onboarding.ref, err: String(err) },
      'org KYC auto-creation from onboarding add failed',
    );
    return null;
  }
}

/**
 * Auto-open the bank details file when an organization KYC file is finished.
 *
 * Bank details (client_bank_kyc) is the process after the organization
 * document set: the row is opened with the client's organization name and the
 * linked onboarding file already filled in, so the operator only edits the
 * row to add the banking evidence. The two required text fields
 * (bank name, account number) are left blank on purpose — partial
 * validation, not the full validator, so a required-text blank cannot
 * block the auto-create.
 *
 * Idempotent: one bank file per organization, looked up by its title
 * (orgName). Never throws into the record path — a failure logs and leaves
 * the org row intact; the bank row is still creatable by hand.
 */
async function autoCreateLinkedBankKyc(orgKyc: IRecord, actor: Actor): Promise<IRecord | null> {
  try {
    const d = orgKyc.data as Record<string, unknown>;

    const bankType = await RecordType.findOne({ key: 'client_bank_kyc', deletedAt: null }).exec();
    if (!bankType) {
      logger.warn({ ref: orgKyc.ref }, 'client_bank_kyc register missing, no bank details auto-created');
      return null;
    }

    const orgName = String(d.orgName ?? '').trim();
    if (!orgName) return null;
    const key = normalizeOrgKey(orgName);

    // The linked onboarding file is the client name (the onboarding register's
    // title value). Resolve it from the onboarding row that matches this
    // organization's normalized key — the three registers link on that key,
    // not on the raw spelling; the org row's own copy is the fallback for
    // rows opened before the onboarding lookup existed.
    let clientName = String(d.linkedOnboarding ?? '').trim();
    const onboardingMatch = await DataRecord.findOne({
      typeKey: 'client_onboarding',
      $or: [{ 'data.orgNameKey': key }, { 'data.orgName': orgName }],
      deletedAt: null,
    }).exec();
    if (onboardingMatch) {
      clientName =
        String((onboardingMatch.data as Record<string, unknown>).clientName ?? '').trim() || clientName;
    }

    const existing = await DataRecord.findOne({
      typeKey: 'client_bank_kyc',
      $or: [{ 'data.orgNameKey': key }, { 'data.orgName': orgName }],
      deletedAt: null,
    }).exec();
    if (existing) {
      // A reused file may still carry a stale "Linked onboarding file" value
      // (opened by hand, or before the onboarding lookup landed): repair it.
      const bd = existing.data as Record<string, unknown>;
      if (clientName && String(bd.linkedOnboarding ?? '') !== clientName) {
        bd.linkedOnboarding = clientName;
        if (!bd.orgNameKey) bd.orgNameKey = key;
        existing.markModified('data');
        await existing.save();
      }
      logger.info(
        { orgKyc: orgKyc.ref, bankKyc: existing.ref },
        'org KYC reused existing bank details file',
      );
      return existing;
    }

    const payload: Record<string, unknown> = { orgName, orgNameKey: key };
    if (clientName) payload.linkedOnboarding = clientName;
    // Seed defaults for the status / select fields so the row is complete
    // except for what the operator must type: required text fields without a
    // default stay absent and stay blank until edited.
    for (const field of bankType.fields) {
      if (Object.prototype.hasOwnProperty.call(payload, field.key)) continue;
      if (field.required && !field.defaultValue) continue;
      payload[field.key] = emptyValue(field);
    }
    const bankData = validateData(bankType, payload, { partial: true });
    // Same as the org row: the key is code state, not a declared field.
    bankData.orgNameKey = key;
    const seq = await nextSeq(bankType.key);
    const created = await DataRecord.create({
      typeKey: bankType.key,
      seq,
      ref: formatRef(bankType.refPrefix, seq),
      projectId: orgKyc.projectId,
      clientId: orgKyc.clientId,
      data: bankData,
      createdBy: actor,
      updatedBy: actor,
    });

    logger.info(
      { orgKyc: orgKyc.ref, bankKyc: created.ref },
      'bank details auto-created from org KYC',
    );
    return created;
  } catch (err) {
    logger.warn(
      { ref: orgKyc.ref, err: String(err) },
      'bank KYC auto-creation from org KYC failed',
    );
    return null;
  }
}

/**
 * Boot-time backfill for the CR-31 KYC chain.
 *
 * Three passes, all idempotent:
 *  1. Stamp `orgNameKey` on every existing row of the three KYC registers —
 *     the live write path does it on every save, but rows created before the
 *     key existed carry no key and would not match the link lookups.
 *  2. Open the missing links: each onboarding file gets its organization file
 *     (and its "Linked onboarding file" pointer is repaired if stale), and
 *     that organization file gets its bank details row.
 *  3. Every pre-existing organization file that still has no bank row gets
 *     one (covers org files opened by hand before the bank hook shipped).
 * A re-run on the next boot changes nothing.
 */
export async function backfillKycLinks(actor: Actor): Promise<void> {
  let stamped = 0;
  for (const typeKey of KYC_LINK_KEYS) {
    const rows = await DataRecord.find({ typeKey, deletedAt: null }).exec();
    for (const row of rows) {
      const d = row.data as Record<string, unknown>;
      const key = normalizeOrgKey(String(d.orgName ?? '').trim());
      if (!key) continue;
      if (String(d.orgNameKey ?? '') !== key) {
        d.orgNameKey = key;
        row.markModified('data');
        await row.save();
        stamped += 1;
      }
    }
  }

  let linked = 0;
  let banked = 0;
  const onboardingRows = await DataRecord.find({ typeKey: 'client_onboarding', deletedAt: null }).exec();
  for (const row of onboardingRows) {
    const org = await autoCreateLinkedOrgKyc(row, actor);
    if (org) {
      linked += 1;
      const bank = await autoCreateLinkedBankKyc(org, actor);
      if (bank) banked += 1;
    }
  }

  // Pre-existing org files not reached through an onboarding file (opened by
  // hand before the org hook shipped) still need their bank row.
  const orgRows = await DataRecord.find({ typeKey: 'client_org_kyc', deletedAt: null }).exec();
  for (const row of orgRows) {
    const bank = await autoCreateLinkedBankKyc(row, actor);
    if (bank) banked += 1;
  }

  if (stamped > 0) logger.info({ stamped }, 'KYC link backfill stamped orgNameKey on existing rows');
  if (linked > 0) logger.info({ linked }, 'KYC link backfill opened missing org files from onboarding');
  if (banked > 0) logger.info({ banked }, 'KYC link backfill opened missing bank files from org KYC');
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
  // CR-08: the decision lock is enforced here, not at the route, so no
  // caller — client portal, admin UI or API client — can rewrite a row whose
  // decision is already recorded.
  assertClientApprovalEditable(record, type.key);

  // Client log: a task the PM has finally approved is locked; only the
  // status-only move to 'Reopened' may leave the lock.
  assertTaskEditable(record, type.key, input);

  // CR-13: the approved/published DPR lock, same place, same reason — no
  // route or UI can edit a locked report.
  if (type.key === 'pm_daily_progress' && 'data' in input && input.data !== undefined) {
    assertDprEditable(record, input.data as Record<string, unknown>);
  }

  if ('data' in input && input.data !== undefined) {
    const partial = validateData(type, input.data as Record<string, unknown>, { partial: true });
    record.data = { ...record.data, ...partial };
    applyKycOrgKey(type.key, record.data as Record<string, unknown>);
    record.markModified('data');
  }

  // Client log: a closed NCR/CAR keeps its CAPA — a closure attempt with
  // blank corrective actions is rejected, not written.
  assertNcrCapaComplete(type.key, record.data as Record<string, unknown>);

  // Indent cap on quantity edits: inflating an RFQ's lines or re-pointing its
  // prRef is checked against the live outstanding quantity. A status-only save
  // — including a cancel that flips the row to `Closed` — passes freely: a
  // closed row stops counting as coverage, so the cancel releases the indent's
  // quantity back instead of deadlocking on a pre-existing over-commit.
  if (type.key === 'rfq_registers') {
    const incoming = (input.data ?? {}) as Record<string, unknown>;
    if ('lines' in incoming || 'prRef' in incoming || 'rfqItems' in incoming) {
      await assertRfqIndentQty(record._id, record.data as Record<string, unknown>);
    }
  }

  if ('projectId' in input) record.projectId = normaliseId(input.projectId);
  if ('clientId' in input) record.clientId = normaliseId(input.clientId);

  // An approved chain freezes the row for every user, on every route. The
  // DSR is the exception: the project manager may still correct a report.
  // The PO is the other: a cleared order still carries the vendor's
  // acknowledgement, and that write touches only the three ack fields.
  await assertRecordNotApproved(
    type.key,
    record,
    actor.role,
    'data' in input && input.data !== undefined ? (input.data as Record<string, unknown>) : undefined,
  );

  record.updatedBy = actor;
  await record.save();

  // CR-08: when the client decision lands, flip the source register's row to a
  // matching status. Runs after the decision is persisted so the audit trail
  // records the decision even if the source sync fails (which only logs).
  if (type.key === 'client_approvals') {
    await syncSourceRegisterStatus(record, (record.data as Record<string, unknown>).decision);
  }

  // A GRN edited after save re-runs the (idempotent) roll-up, so the PO's
  // received quantity and closed state stay truthful to the current GRN rows.
  if (type.key === 'goods_receipts') {
    await syncPoFromGrn(record);
    await syncPoRegistersFromGrn(record);
    // An edit that verifies the receipt (Accepted / Part accepted) opens the
    // payment release; the idempotent guard makes no-op re-saves harmless.
    await openVendorPaymentFromGrn(record, actor);
  }

  // W5: the PM loop runs on both edges of the circle. Editing the asset's
  // frequency (re)schedules its first open order; completing a preventive
  // order carries the asset's next-due date forward and books the next one.
  if (type.key === 'assets_register') await scheduleFirstPm(record);
  if (type.key === 'maintenance_schedule') await rollNextPm(record);

  // CR-31: finishing an organization KYC file (an edit) opens the next
  // process — its bank details row — with the client already on it.
  // Idempotent, so it is safe to run on every org-KYC save.
  if (type.key === 'client_org_kyc') await autoCreateLinkedBankKyc(record, actor);

  // CR-31: editing an onboarding header re-runs the org link so a changed
  // organization name (or a first save before the create-time hook existed)
  // still lands the org + bank files, and repairs their link values.
  if (type.key === 'client_onboarding') await autoCreateLinkedOrgKyc(record, actor);

  // Secondary trigger: the vendor's 'Accepted' word opens the delivery's
  // expediting row and stamps the link back on the PO. Approval is the primary
  // trigger; this covers a vendor confirmation that lands before (or on) an
  // already-approved order. Gated on the word, idempotent, best-effort
  // (logs, never fails the ack save).
  if (type.key === 'purchase_orders' && String(record.data.vendorAck ?? '') === 'Accepted') {
    await openExpeditingForPo(record, actor);
  }

  return record;
}

export async function softDeleteRecord(record: IRecord, actor: Actor): Promise<void> {
  // A task the PM has approved is locked; reopen it before it can be deleted.
  if (record.typeKey === 'tasks') {
    assertTaskEditable(record, 'tasks', {});
  }
  // An approved record is frozen: deletion would rewrite an approved fact.
  // Same DSR exception as the edit path — the PM alone may delete it.
  await assertRecordNotApproved(record.typeKey, record, actor.role);
  record.deletedAt = new Date();
  record.updatedBy = actor;
  await record.save();
}

/**
 * Inject a new task into the project's latest saved plan JSON. Used when an
 * engineer picks "Others" in the DSR form to add a task on the fly — the new
 * task lands in the plan and is mirrored to the WBS register on next save.
 *
 * `parentId` is the node that will become the new task's parent.
 * Pass `null` to add a new root (phase).
 *
 * Returns the assigned task name (which may differ from the input when a
 * duplicate already exists).
 */
export async function injectPlannerTask(
  projectId: string,
  name: string,
  parentId: number | null,
): Promise<{ name: string; id: number }> {
  if (!name.trim()) throw errors.validation('Task name is required');

  // Load the latest plan row for this project.
  const plans = await DataRecord.find({
    typeKey: 'project_planner',
    projectId: new Types.ObjectId(projectId),
    deletedAt: null,
    isActive: true,
  })
    .sort({ updatedAt: -1 })
    .limit(1)
    .exec();

  if (plans.length === 0) {
    // No plan saved yet: nothing to inject into.
    throw errors.validation(
      'No saved plan found for this project. Save a plan in Planning & Tasks first.',
    );
  }

  const plan = plans[0];
  if (!plan) throw errors.validation('No saved plan found for this project. Save a plan in Planning & Tasks first.');
  const planData = plan.data as Record<string, unknown>;
  let planJson = String(planData.plan ?? '');
  if (!planJson) {
    throw errors.validation('The saved plan is empty. Re-import or create tasks in Planning & Tasks first.');
  }

  let nodes: Array<{ id: number; p: number | null; name: string }>;
  try {
    nodes = JSON.parse(planJson);
  } catch {
    throw errors.validation('The saved plan is corrupted and cannot be edited.');
  }

  const byId = new Map<number, (typeof nodes)[number]>();
  for (const n of nodes) byId.set(n.id, n);

  const trimmed = name.trim();

  // Check for exact duplicate under the same parent.
  const dup = nodes.find((n) => {
    const nameMatch = String(n.name ?? '').trim() === trimmed;
    if (!nameMatch) return false;
    if (parentId === null) return n.p === null || !byId.has(n.p);
    return n.p === parentId;
  });
  if (dup) {
    return { name: trimmed, id: dup.id };
  }

  // Assign a fresh id higher than any existing one.
  const maxId = nodes.reduce((m, n) => Math.max(m, n.id), 0);
  const newNode = { id: maxId + 1, p: parentId, name: trimmed, dur: 1, pct: 0, pred: [], open: true, rem: '', as: '', ae: '', off: 0 };
  nodes.push(newNode);

  // Persist the updated plan JSON.
  planData.plan = JSON.stringify(nodes);
  plan.markModified('data');
  await plan.save();

  // Mirror the injected task into wbs_register so the Planning & Tasks Gantt
  // chart (which reads from wbs_register, not the raw plan JSON) shows it
  // without requiring a manual planner save.
  try {
    const byId = new Map<number, { id: number; p: number | null; name: string }>();
    for (const n of nodes) byId.set(n.id, n);
    const isPhase = newNode.p === null || !byId.has(newNode.p);
    // Assign a simple sequential WBS code. The planner's own sync on next
    // save will re-number everything from the engine result; we just need a
    // stable code that won't clash.
    const siblings = nodes.filter((n) => {
      if (isPhase) return n.p === null || !byId.has(n.p);
      const pn = newNode.p !== null ? byId.get(newNode.p) : null;
      return n.p !== null && pn !== null && n.p === newNode.p;
    });
    const idx = siblings.indexOf(newNode);
    const wbsCode = isPhase ? `WBS-T${idx + 1}` : `WBS-T${idx + 1}`;
    await DataRecord.create({
      typeKey: 'wbs_register',
      projectId: new Types.ObjectId(projectId),
      ref: '',
      data: {
        wbsCode,
        description: trimmed,
        level: isPhase ? 'Phase' : 'Task',
        parentCode: isPhase ? '' : (newNode.p !== null ? byId.get(newNode.p)?.name ?? '' : ''),
        status: 'Baseline',
        progress: 0,
        source: 'planner',
      },
      isActive: true,
    });
  } catch {
    // Best-effort: the plan already saved. A failed mirror means the Gantt
    // won't show the new task until the next planner save, but the DSR
    // dropdown picks it up because it reads the plan JSON directly.
  }

  return { name: trimmed, id: newNode.id };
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
