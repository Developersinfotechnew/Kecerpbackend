import type { Request, Response } from 'express';

import { Types } from 'mongoose';
import { errors } from '../../core/errors/index.js';
import { recordFromRequest } from '../admin/audit.service.js';
import { scopeProjects } from '../admin/authz.middleware.js';
import { ProjectTeam } from '../project/project-team.model.js';
import { MODULES, MODULE_SUITE } from '../admin/permissions.js';
import type { Actor } from './record.service.js';
import {
  createRecord,
  getRecordOrFail,
  getTypeByIdOrFail,
  getTypeOrFail,
  injectPlannerTask,
  listRecords,
  listTypes,
  softDeleteRecord,
  updateRecord,
} from './record.service.js';
import { FIELD_TYPES, REF_TARGETS } from './record-type.model.js';
import type { IRecordType } from './record-type.model.js';
import { startApprovalForRecord } from './approval-trigger.js';
import { notifyForRecord } from './notification-trigger.js';

/**
 * Record controllers.
 *
 * Two gates on every call, in this order:
 *   1. Permission. The type names a module; the action maps to view/create/
 *      update/delete. A user without `<module>:<action>` never reaches a service.
 *   2. Project scope. The service spreads the caller's scope into every query.
 *
 * A type is resolved once per request and passed down. Re-resolving it inside
 * the service would let a type change between the gate and the write.
 */

function actorOf(req: Request): Actor {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  // The role rides with the actor: the DSR freeze exception reads it to let
  // only the project manager correct an approved report.
  return { id: user.id, email: user.email, name: user.name, role: user.role };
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

/**
 * Throws unless a projectId belongs to the caller's project scope.
 *
 * Reads are already scoped by scopeClause, but create and update accepted any
 * projectId the caller chose. That let a scoped user write a row onto another
 * project: it stayed hidden from their own listing, yet persisted and became
 * visible to the project's real owner. Type permission is orthogonal — boq
 * module access does not mean you may book a line against a project you cannot
 * see.
 *
 * An absent projectId is fine and still means "not project-specific". Only an
 * id that resolves outside the scope is refused.
 */
async function assertProjectInScope(req: Request, projectId: unknown): Promise<void> {
  if (projectId === null || projectId === undefined || projectId === '') {
    return;
  }

  const user = req.user;
  if (!user) throw errors.unauthenticated();

  const scope = scopeProjects(user);
  if (scope.all) return;

  const id = String(projectId);
  if (scope.ids.includes(id)) return;

  // The form's project picker (and the approval queue's team gate) are driven
  // by team membership, not just the admin-assigned projectIds. A user who is
  // a team member of the project may write records on it even when it is not
  // in projectIds, so accept the project when a live team membership exists.
  if (Types.ObjectId.isValid(id)) {
    try {
      const members = await ProjectTeam.find({
        userId: user.id,
        projectId: id,
        deletedAt: null,
      })
        .limit(1)
        .exec();
      if (members.length > 0) return;
    } catch {
      // A membership-check failure must not silently broaden the scope; fall
      // through to the scope error below.
    }
  }

  throw errors.forbidden('Record project is outside your project scope');
}

/** The permission string a type requires for an action. */
function permFor(type: IRecordType, action: string): string {
  return `${type.permissionModule}:${action}`;
}

/** Throws unless the caller holds `<module>:<action>` for this type. */
function assertTypePerm(req: Request, type: IRecordType, action: string): void {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  const needed = permFor(type, action);
  if (!user.permissions.includes(needed)) {
    throw errors.forbidden(`Missing permission: ${needed}`);
  }
}

async function readScope(req: Request) {
  const user = req.user;
  if (!user) throw errors.unauthenticated();
  const scope = scopeProjects(user);
  if (scope.all) return scope;
  // A team member can see the records of their team projects even when those
  // projects are not in the admin-assigned projectIds; merge them in so the
  // write and read scopes stay consistent.
  let ids = scope.ids;
  try {
    const memberships = await ProjectTeam.find({ userId: user.id, deletedAt: null })
      .select('projectId')
      .exec();
    const teamIds = memberships.map((m) => String(m.projectId));
    const merged = new Set<string>([...ids, ...teamIds]);
    ids = [...merged];
  } catch {
    // Fall back to the assigned scope if the membership read fails.
  }
  return ids === scope.ids ? scope : { all: false, ids };
}

// ---------------------------------------------------------------------------
// Type catalogue
// ---------------------------------------------------------------------------

export async function listTypesController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) throw errors.unauthenticated();

  const suite = typeof req.query.suite === 'string' ? req.query.suite : undefined;
  const types = await listTypes(suite);

  // Only types the caller can view at all.
  const visible = types
    .filter((t) => user.permissions.includes(permFor(t, 'view')))
    .map((t) => ({
      id: String(t._id),
      key: t.key,
      label: t.label,
      description: t.description,
      suite: t.suite,
      icon: t.icon,
      permissionModule: t.permissionModule,
      refPrefix: t.refPrefix,
      titleField: t.titleField,
      fields: t.fields,
      isSystem: t.isSystem,
    }));

  res.json({ ok: true, data: visible });
}

export async function getTypeController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'view');

  res.json({ ok: true, data: type });
}

/** Field-type vocabulary for the admin type editor. */
export async function fieldVocabularyController(_req: Request, res: Response): Promise<void> {
  res.json({
    ok: true,
    data: {
      fieldTypes: FIELD_TYPES,
      refTargets: REF_TARGETS,
      modules: MODULES,
      // Derived, never listed by hand. A suite exists because a module claims
      // it in MODULE_SUITE, so the two cannot drift apart.
      suites: [...new Set(['shared', ...Object.values(MODULE_SUITE)])],
    },
  });
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/**
 * Global search: one query, every register the caller may view. The top-bar
 * search box feeds this — it is the only cross-register search endpoint, so
 * permission is enforced per type here (a user may only search registers they
 * already have view rights on, in their project scope). Results are capped
 * per type; the caller takes the head of the flat list.
 */
export async function searchRecordsController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) throw errors.unauthenticated();

  const q = String(req.query.q ?? '').trim();
  if (q === '') {
    res.json({ ok: true, data: { items: [] } });
    return;
  }

  const perType = clampInt(req.query.limit, 3, 1, 20);
  const scope = await readScope(req);
  const types = (await listTypes()).filter((t) => user.permissions.includes(permFor(t, 'view')));

  const per = await Promise.all(
    types.map(async (t) => {
      try {
        const page = await listRecords(t, scope, { search: q, limit: perType, skip: 0 });
        return page.items.map((r) => ({
          typeKey: t.key,
          typeLabel: t.label,
          ref: r.ref,
          title: t.titleField ? String(r.data[t.titleField] ?? '').trim() : '',
        }));
      } catch {
        // One slow or failing register must not sink the whole search.
        return [] as Array<{ typeKey: string; typeLabel: string; ref: string; title: string }>;
      }
    }),
  );

  res.json({ ok: true, data: { items: per.flat() } });
}

export async function listRecordsController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'view');

  const limit = clampInt(req.query.limit, 200, 1, 500);
  const skip = clampInt(req.query.skip, 0, 0, 100_000);

  const { items, total } = await listRecords(type, await readScope(req), {
    limit,
    skip,
    ...(typeof req.query.search === 'string' ? { search: req.query.search } : {}),
    ...(typeof req.query.projectId === 'string' ? { projectId: req.query.projectId } : {}),
    ...(typeof req.query.sort === 'string' ? { sortField: req.query.sort } : {}),
  });

  res.json({ ok: true, data: { items, total, limit, skip } });
}

export async function getRecordController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');
  const id = param(req, 'id');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'view');

  const record = await getRecordOrFail(type, id, await readScope(req));

  res.json({
    ok: true,
    data: {
      id: String(record._id),
      ref: record.ref,
      projectId: record.projectId ? String(record.projectId) : null,
      clientId: record.clientId ? String(record.clientId) : null,
      data: record.data,
      createdBy: record.createdBy,
      updatedBy: record.updatedBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    },
  });
}

/**
 * Bulk create: an Excel import of hundreds of rows must not be hundreds of
 * HTTP round-trips. The caller sends the whole sheet as rows[]. Every row
 * runs the exact same guards and validation as a single create; the first
 * bad row stops the run with its index, so a sheet never half-imports
 * silently. Chains do open for chain registers (same trigger, one call per
 * row) — but per-row register-event notifications are skipped on this path:
 * 800 emails for one import is not useful.
 */
export async function createRecordsBulkController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'create');

  const body = req.body as { projectId?: unknown; rows?: unknown };
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) throw errors.validation('rows must be a non-empty array');
  if (rows.length > 500) throw errors.validation('At most 500 rows per bulk import; split the sheet into smaller chunks');

  await assertProjectInScope(req, body.projectId);

  const actor = actorOf(req);
  const created: Array<{ ref: string; data: Record<string, unknown> }> = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i] as Record<string, unknown>;
    const isObj = typeof row === 'object' && row !== null && !Array.isArray(row);
    // Two row shapes reach this route. The planner sends `{ data: {...} }`
    // (the single-create shape). Every other caller — the QUOTE grid, the
    // BOQ sample loader, the Excel importer — sends the field map flat:
    // `{ rfqRef, boqRef, vendor, ... }`. `createRecord` reads `input.data`,
    // so a flat row was validated as an empty payload and every required
    // field failed with "Record failed validation". Wrap the flat shape
    // (and only that one) in `data` so both spellings work.
    const payload = isObj && 'data' in row && typeof row.data === 'object' && row.data !== null
      ? { ...row, projectId: body.projectId }
      : { data: isObj ? row : {}, projectId: body.projectId };
    let record;
    try {
      record = await createRecord(type, payload, actor);
    } catch (err) {
      // Name the offending row so the operator can go to it in the sheet.
      if (err && typeof err === 'object' && (err as { details?: unknown }).details) {
        const d = (err as { details?: Record<string, unknown> }).details as Record<string, unknown>;
        if (typeof d === 'object' && d !== null && !Array.isArray(d)) {
          const named = { ...d, row: `Row ${i + 1}` };
          const e = err as { details?: unknown };
          e.details = named;
        }
      }
      throw err;
    }
    const approvalId = await startApprovalForRecord(record, type.key, actor.id, actor.email);
    if (approvalId) {
      record.data.approvalId = approvalId;
      record.updatedBy = actor;
      await record.save();
    }
    created.push({ ref: record.ref, data: record.data });
  }

  await recordFromRequest(req, {
    action: 'record.bulk-create',
    entity: `Record:${type.key}`,
    entityId: `${rows.length} rows`,
    after: { count: rows.length },
  });

  res.status(201).json({ ok: true, data: { created: created.length, refs: created.map((c) => c.ref) } });
}

export async function createRecordController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'create');

  const body = req.body as Record<string, unknown>;
  await assertProjectInScope(req, body.projectId);

  const actor = actorOf(req);
  const record = await createRecord(type, body, actor);

  // If this record type opens an approval chain, start it now. The instance id
  // is stored on the record so the UI and the queue both know which chain the
  // row is waiting on. '' when no chain applies or it auto-approved.
  const approvalId = await startApprovalForRecord(record, type.key, actor.id, actor.email);
  if (approvalId) {
    record.data.approvalId = approvalId;
    // A PR with a live chain is now awaiting the first approver. Reflect it on
    // the stage so the procure dashboard counts it without a separate query.
    if (type.key === 'purchase_requirements') {
      record.data.stage = 'Commercial approval';
    }
    record.updatedBy = actor;
    await record.save();
  }

  await recordFromRequest(req, {
    action: 'record.create',
    entity: `Record:${type.key}`,
    entityId: record.ref,
    after: record.data,
  });

  // Register-event notification (NCR opened, claim raised, DSR submitted).
  // Never blocks the response: the fire-and-forget inside the trigger is
  // already wrapped in a try/catch so a DB hiccup does not 500 the create.
  void notifyForRecord({ record, action: 'record.create' });

  res.status(201).json({
    ok: true,
    data: {
      id: String(record._id),
      ref: record.ref,
      approvalId: approvalId || null,
      awaitingApproval: Boolean(approvalId),
    },
  });
}

export async function updateRecordController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');
  const id = param(req, 'id');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'update');

  const record = await getRecordOrFail(type, id, await readScope(req));
  const before = { ...(record.data as Record<string, unknown>) };

  // The body can reassign projectId. A row the caller legitimately owns can
  // otherwise be moved onto a project outside their scope, so the target id
  // needs the same check as create. Absent means "leave as it is", which is
  // already covered by the read scope above.
  const body = req.body as Record<string, unknown>;
  if (body.projectId !== undefined) {
    await assertProjectInScope(req, body.projectId);
  }

  await updateRecord(type, record, body, actorOf(req));

  await recordFromRequest(req, {
    action: 'record.update',
    entity: `Record:${type.key}`,
    entityId: record.ref,
    before,
    after: record.data as Record<string, unknown>,
  });

  // Register-event notification on update (NCR → Overdue, claim → In negotiation, DSR → Submitted).
  void notifyForRecord({ record, before, action: 'record.update' });

  res.json({ ok: true, data: { id: String(record._id), ref: record.ref } });
}

export async function deleteRecordController(req: Request, res: Response): Promise<void> {
  const key = param(req, 'key');
  const id = param(req, 'id');

  const type = await getTypeOrFail(key);
  assertTypePerm(req, type, 'delete');

  const record = await getRecordOrFail(type, id, await readScope(req));
  await softDeleteRecord(record, actorOf(req));

  await recordFromRequest(req, {
    action: 'record.delete',
    entity: `Record:${type.key}`,
    entityId: record.ref,
  });

  res.json({ ok: true, data: { id: String(record._id) } });
}

/**
 * Inject a new task into the project's latest plan. Called from the DSR form
 * when the engineer picks "Others" and submits a new task name. The new task
 * is appended to the plan tree at the requested parent (null = root) and the
 * updated plan JSON is saved back to the project_planner register. Gated on
 * engineering:create.
 */
export async function injectPlannerTaskController(req: Request, res: Response): Promise<void> {
  const projectId = String(req.body.projectId ?? '');
  const name = String(req.body.name ?? '').trim();
  const parentId = req.body.parentId != null ? Number(req.body.parentId) : null;

  if (!projectId) {
    res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'projectId is required' } });
    return;
  }

  // Gate: engineering create (same perm that writes the WBS register).
  const type = await getTypeOrFail('wbs_register');
  assertTypePerm(req, type, 'create');

  const result = await injectPlannerTask(projectId, name, parentId);

  res.json({ ok: true, data: result });
}

// ---------------------------------------------------------------------------
// Admin: manage the types themselves
// ---------------------------------------------------------------------------

export async function createTypeController(req: Request, res: Response): Promise<void> {
  const { RecordType } = await import('./record-type.model.js');
  const body = req.body as Partial<IRecordType>;

  const type = await RecordType.create({
    key: body.key,
    label: body.label,
    description: body.description ?? '',
    permissionModule: body.permissionModule,
    suite: body.suite ?? 'shared',
    icon: body.icon ?? 'list',
    refPrefix: body.refPrefix,
    fields: body.fields ?? [],
    titleField: body.titleField ?? '',
  });

  await recordFromRequest(req, {
    action: 'recordtype.create',
    entity: 'RecordType',
    entityId: type.key,
    after: { key: type.key, label: type.label },
  });

  res.status(201).json({ ok: true, data: { id: String(type._id), key: type.key } });
}

export async function updateTypeController(req: Request, res: Response): Promise<void> {
  const id = param(req, 'id');

  const type = await getTypeByIdOrFail(id);

  if (type.isSystem) {
    const body = req.body as Partial<IRecordType>;
    // A system type's key and module are load-bearing: seeded screens and
    // permissions reference them. Labels and fields stay editable.
    if (body.key && body.key !== type.key) {
      throw errors.forbidden('The key of a system record type cannot be changed');
    }
  }

  const body = req.body as Partial<IRecordType>;
  if (body.label !== undefined) type.label = body.label;
  if (body.description !== undefined) type.description = body.description;
  if (body.icon !== undefined) type.icon = body.icon;
  if (body.suite !== undefined) type.suite = body.suite;
  if (body.refPrefix !== undefined) type.refPrefix = body.refPrefix;
  if (body.fields !== undefined) type.fields = body.fields;
  if (body.titleField !== undefined) type.titleField = body.titleField;
  if (body.isActive !== undefined) type.isActive = body.isActive;

  await type.save();

  await recordFromRequest(req, {
    action: 'recordtype.update',
    entity: 'RecordType',
    entityId: type.key,
  });

  res.json({ ok: true, data: { id: String(type._id), key: type.key } });
}

export async function deleteTypeController(req: Request, res: Response): Promise<void> {
  const id = param(req, 'id');

  const type = await getTypeByIdOrFail(id);

  if (type.isSystem) {
    throw errors.forbidden('A system record type cannot be deleted, only deactivated');
  }

  type.deletedAt = new Date();
  type.isActive = false;
  await type.save();

  await recordFromRequest(req, {
    action: 'recordtype.delete',
    entity: 'RecordType',
    entityId: type.key,
  });

  res.json({ ok: true, data: { id: String(type._id) } });
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'string') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}
