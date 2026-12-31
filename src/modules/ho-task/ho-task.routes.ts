import { Router, type Request } from 'express';

import { errors } from '../../core/errors/index.js';
import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm } from '../admin/authz.middleware.js';
import { User } from '../admin/user.model.js';
import { Project, type IProject } from '../project/project.model.js';
import {
  HO_TASK_CATEGORIES,
  HO_TASK_STATUSES,
  HoTask,
  type HoTaskStatus,
} from './ho-task.model.js';
import { Notification } from '../notifications/notification.model.js';

/**
 * Head Office Task Assign.
 *
 * Mounted at /api/admin/ho-tasks:
 *
 *   GET    /ho-tasks          the overview, optionally narrowed
 *   GET    /ho-tasks/users    the employee picker (active users)
 *   POST   /ho-tasks          assign a task (ho-task:create)
 *   PATCH  /ho-tasks/:id      update status / note (ho-task:update)
 *
 * Role shape:
 * - Assigning is a management act: `ho-task:create` lands on the superadmin
 *   and director roles (plus ceo).
 * - Updating is the employee's own task, or the assigner's. The middleware
 *   gate is `ho-task:update`; the route adds the ownership check, because a
 *   granted update must not let one employee rewrite another's task.
 *
 * The HoTask collection is shared with the KEC CRM (one database, see
 * core/db/shared-connection.ts). Ownership is decided by email — the
 * assigneeEmail / assignedByEmail stamped on the row — not by the local
 * user ObjectId, so a task assigned from the CRM is updatable here and
 * vice versa. The assignee picker and completion notification still
 * resolve against the ERP's own roster.
 */
export const hoTaskRouter = Router();

hoTaskRouter.use(authenticate);

function serialize(doc: {
  _id: unknown;
  title: string;
  description: string;
  assigneeId: unknown;
  assigneeName: string;
  assigneeEmail: string;
  assigneeRole: string;
  assignedById: unknown;
  assignedByName: string;
  assignedByEmail: string;
  category: string;
  department: string;
  projectId: unknown;
  projectName: string;
  linkedRef: string;
  progress: number;
  dueDate: Date | null;
  priority: string;
  status: string;
  updateNote: string;
  updatedAtBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}): Record<string, unknown> {
  return {
    id: String(doc._id),
    title: doc.title,
    description: doc.description,
    assignee: {
      id: String(doc.assigneeId),
      name: doc.assigneeName,
      email: doc.assigneeEmail,
      role: doc.assigneeRole,
    },
    assignedBy: {
      id: String(doc.assignedById),
      name: doc.assignedByName,
      email: doc.assignedByEmail,
    },
    category: doc.category,
    department: doc.department,
    project: doc.projectId ? { id: String(doc.projectId), name: doc.projectName } : null,
    linkedRef: doc.linkedRef,
    progress: doc.progress,
    dueDate: doc.dueDate,
    priority: doc.priority,
    status: doc.status,
    updateNote: doc.updateNote,
    updatedAtBy: doc.updatedAtBy,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

// ---- Employee picker -------------------------------------------------------
// Active users only; locked and deactivated accounts are not assignable.
hoTaskRouter.get(
  '/users',
  requirePerm('ho-task:view'),
  asyncHandler(async (_req, res) => {
    const users = await User.find({ isActive: true, deletedAt: null })
      .sort({ name: 1 })
      .exec();
    res.json({
      ok: true,
      data: users.map((u) => ({
        id: String(u._id),
        name: u.name,
        email: u.email,
        role: u.roleName,
      })),
    });
  }),
);

// ---- Per-assignee summary for the assigner's dashboard -----------------------
// Returns one row per person the caller has assigned tasks to, plus overall
// totals. Every count is live from the current task list.
hoTaskRouter.get(
  '/summary',
  requirePerm('ho-task:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) throw errors.unauthenticated();

    // The shared row is written by either app; the caller's email is the
    // join key back to tasks they assigned from the CRM as well as here.
    const tasks = await HoTask.find({ assignedByEmail: user.email.toLowerCase() }).exec();
    const byAssignee = new Map<string, { name: string; total: number; completed: number; pending: number; progressSum: number }>();
    for (const t of tasks) {
      // Key by email: the same person's row written from the CRM carries a
      // different local ObjectId, but the same assigneeEmail. Rows that
      // predate the field fall back to the local id so the summary never
      // 500s on a missing key.
      const key = t.assigneeEmail ? t.assigneeEmail.toLowerCase() : String(t.assigneeId);
      const row = byAssignee.get(key) ?? { name: t.assigneeName, total: 0, completed: 0, pending: 0, progressSum: 0 };
      row.total += 1;
      if (t.status === 'completed') row.completed += 1;
      else row.pending += 1;
      row.progressSum += t.progress ?? 0;
      byAssignee.set(key, row);
    }
    // Row key is the assignee's email, not the local user id — the picker
    // (users endpoint) still hands out ids, but the shared rows are joined
    // by email so a person assigned from the CRM lands in the same row.
    const rows = Array.from(byAssignee.entries()).map(([email, r]) => ({
      email,
      name: r.name,
      total: r.total,
      completed: r.completed,
      pending: r.pending,
      completionPct: r.total ? Math.round((r.completed / r.total) * 100) : 0,
      avgProgress: r.total ? Math.round(r.progressSum / r.total) : 0,
    }));
    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const overallPct = total ? Math.round((completed / total) * 100) : 0;
    res.json({ ok: true, data: { rows, total, completed, pending: total - completed, overallPct } });
  }),
);

// ---- Completion tracker --------------------------------------------------------
// The admin's roll-up view: completion grouped by department and by employee,
// plus the live department list so the picker and the cards stay in sync.
// Like the overview, scoping is role-based: management reads every task,
// everyone else reads only their own.
hoTaskRouter.get(
  '/tracker',
  requirePerm('ho-task:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) throw errors.unauthenticated();

    const filter: Record<string, unknown> = {};
    const MANAGEMENT_ROLES = new Set(['superadmin', 'pmcdirector', 'ceo']);
    if (!MANAGEMENT_ROLES.has(user.role)) filter.assigneeEmail = user.email.toLowerCase();

    const tasks = await HoTask.find(filter).exec();

    type Row = { total: number; completed: number; progressSum: number };
    const byDept = new Map<string, Row & { name: string }>();
    const byEmp = new Map<string, Row & { name: string; department: string }>();

    for (const t of tasks) {
      const dept = t.department || 'General';
      let d = byDept.get(dept);
      if (!d) {
        d = { name: dept, total: 0, completed: 0, progressSum: 0 };
        byDept.set(dept, d);
      }
      d.total += 1;
      if (t.status === 'completed') d.completed += 1;
      d.progressSum += t.progress ?? 0;

      // Key by email: the same person's rows written from the CRM carry a
      // different local ObjectId, but the same assigneeEmail. Rows that
      // predate the field fall back to the local id.
      const key = t.assigneeEmail ? t.assigneeEmail.toLowerCase() : String(t.assigneeId);
      let e = byEmp.get(key);
      if (!e) {
        e = { name: t.assigneeName, department: dept, total: 0, completed: 0, progressSum: 0 };
        byEmp.set(key, e);
      }
      e.total += 1;
      if (t.status === 'completed') e.completed += 1;
      e.progressSum += t.progress ?? 0;
      // Keep the department showing the most recent task's value.
      e.department = dept;
    }

    const pct = (done: number, of: number) => (of ? Math.round((done / of) * 100) : 0);
    const avg = (sum: number, of: number) => (of ? Math.round(sum / of) : 0);

    const departments = Array.from(byDept.values())
      .map((r) => ({
        department: r.name,
        total: r.total,
        completed: r.completed,
        pending: r.total - r.completed,
        completionPct: pct(r.completed, r.total),
        avgProgress: avg(r.progressSum, r.total),
      }))
      .sort((a, b) => a.department.localeCompare(b.department));

    // Every active employee gets a row, not just the ones with tasks — the
    // admin tracks the whole roster. Zero-fill the people without tasks.
    const roster = await User.find({ isActive: true, deletedAt: null })
      .sort({ name: 1 })
      .exec();
    for (const u of roster) {
      const key = u.email.toLowerCase();
      if (!byEmp.has(key)) {
        byEmp.set(key, {
          name: u.name,
          department: 'General',
          total: 0,
          completed: 0,
          progressSum: 0,
        });
      }
    }

    // Employee rows are keyed by email — the cross-app join key.
    const employees = Array.from(byEmp.entries())
      .map(([email, r]) => ({
        email,
        name: r.name,
        department: r.department,
        total: r.total,
        completed: r.completed,
        pending: r.total - r.completed,
        completionPct: pct(r.completed, r.total),
        avgProgress: avg(r.progressSum, r.total),
      }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    res.json({
      ok: true,
      data: {
        departments,
        employees,
        total,
        completed,
        pending: total - completed,
        overallPct: pct(completed, total),
      },
    });
  }),
);

// ---- Overview ----------------------------------------------------------------
// `?mine=1` returns only the caller's tasks; `?status=` narrows the list.
// Registered before `/:id` so a literal segment is never read as an id.
hoTaskRouter.get(
  '/',
  requirePerm('ho-task:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) throw errors.unauthenticated();

    const status = String(req.query.status ?? '');
    const filter: Record<string, unknown> = {};
    if (status && HO_TASK_STATUSES.includes(status as HoTaskStatus)) {
      filter.status = status;
    }
    const category = String(req.query.category ?? '');
    if (category && HO_TASK_CATEGORIES.includes(category as (typeof HO_TASK_CATEGORIES)[number])) {
      filter.category = category;
    }
    if (req.query.projectId) filter.projectId = req.query.projectId;
    // ?assignee may be this app's local user id (the picker value) or an
    // email; resolve it to the email that the shared row carries.
    if (req.query.mine !== '1' && req.query.assignee) {
      const assigneeParam = String(req.query.assignee);
      const byId = await User.findById(assigneeParam).exec().catch(() => null);
      filter.assigneeEmail = (byId ? byId.email : assigneeParam).toLowerCase();
    }
    // Free-text over title, description, note, linked ref.
    const q = String(req.query.search ?? '').trim();
    if (q) {
      filter.$or = [
        { title: new RegExp(q, 'i') },
        { description: new RegExp(q, 'i') },
        { updateNote: new RegExp(q, 'i') },
        { linkedRef: new RegExp(q, 'i') },
      ];
    }
    // Scoping is decided server side, not in the UI: the management roles
    // (super admin, director, ceo) see the whole board; every other user sees
    // only their own tasks no matter what ?mine says. Role, not permission:
    // a moduleAccess override can add the assign panel, but it must not widen
    // who gets to read other people's tasks.
    const MANAGEMENT_ROLES = new Set(['superadmin', 'pmcdirector', 'ceo']);
    const isManagement = MANAGEMENT_ROLES.has(user.role);
    if (!isManagement || req.query.mine === '1') filter.assigneeEmail = user.email.toLowerCase();

    const docs = await HoTask.find(filter).sort({ createdAt: -1 }).limit(500).exec();
    res.json({ ok: true, data: docs.map(serialize) });
  }),
);

// ---- Assign --------------------------------------------------------------------
hoTaskRouter.post(
  '/',
  requirePerm('ho-task:create'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) throw errors.unauthenticated();

    const body = req.body as {
      title?: string;
      description?: string;
      assigneeId?: string;
      projectId?: string | null;
      linkedRef?: string;
      category?: string;
      department?: string;
      dueDate?: string | null;
      priority?: 'low' | 'medium' | 'high';
    };

    const title = String(body.title ?? '').trim();
    const description = String(body.description ?? '').trim();
    const assigneeId = String(body.assigneeId ?? '').trim();

    if (!title || !description || !assigneeId) {
      throw errors.validation('title, description and assigneeId are required');
    }

    const assignee = await User.findById(assigneeId).exec();
    if (!assignee || assignee.deletedAt !== null || !assignee.isActive) {
      throw errors.validation('Assignee is not an active user account');
    }

    const priority =
      body.priority === 'low' || body.priority === 'high' ? body.priority : 'medium';
    const category: string = HO_TASK_CATEGORIES.includes(
      body.category as (typeof HO_TASK_CATEGORIES)[number],
    )
      ? (body.category as string)
      : 'other';
    const linkedRef = String(body.linkedRef ?? '').trim().slice(0, 120);
    const dueDate = body.dueDate ? new Date(body.dueDate) : null;
    if (dueDate && Number.isNaN(dueDate.getTime())) {
      throw errors.validation('dueDate is not a valid date');
    }

    // The plant link is optional (head-office-only work has no plant). When
    // given it must exist, so the board never carries a dangling project.
    let projectDoc: IProject | null = null;
    if (body.projectId) {
      projectDoc = await Project.findById(body.projectId)
        .exec()
        .catch(() => null);
      if (!projectDoc || projectDoc.deletedAt !== null) {
        throw errors.validation('projectId does not match an active project');
      }
    }

    const department = String(body.department ?? '').trim() || 'General';

    const doc = await HoTask.create({
      title,
      description,
      assigneeId: assignee._id,
      assigneeName: assignee.name,
      assigneeEmail: assignee.email,
      assigneeRole: assignee.roleName,
      assignedById: user.id,
      assignedByName: user.name,
      assignedByEmail: user.email,
      category,
      department,
      projectId: projectDoc ? projectDoc._id : null,
      projectName: projectDoc ? projectDoc.name : '',
      linkedRef,
      dueDate,
      priority,
      status: 'open',
    });

    res.status(201).json({ ok: true, data: serialize(doc) });
  }),
);

// ---- Update ---------------------------------------------------------------------
// Ownership is the point of this screen: an employee updates their own task,
// the assigner updates theirs. Anyone else with the grant still 403s, even
// though they could read the list.
hoTaskRouter.patch(
  '/:id',
  requirePerm('ho-task:update'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) throw errors.unauthenticated();

    const doc = await HoTask.findById(req.params.id).exec();
    if (!doc) throw errors.notFound('Task not found');

    // Ownership is by email, not the local ObjectId: the shared row may
    // have been written by the CRM, where this person's id is different.
    // Rows written before the assignee-email field existed fall back to the
    // local id. Guard the email reads so a row missing either key degrades
    // to the id fallback instead of throwing on save.
    const isAssignee = doc.assigneeEmail
      ? doc.assigneeEmail.toLowerCase() === user.email.toLowerCase()
      : String(doc.assigneeId) === user.id;
    const isAssigner = doc.assignedByEmail
      ? doc.assignedByEmail.toLowerCase() === user.email.toLowerCase()
      : String(doc.assignedById) === user.id;
    if (!isAssignee && !isAssigner) {
      throw errors.forbidden('Only the assignee or the assigner may update this task');
    }

    const body = req.body as {
      status?: string;
      updateNote?: string;
      progress?: number;
      assigneeId?: string;
      department?: string;
    };

    // Persist only the fields that actually changed, via $set. A whole-doc
    // save() would re-validate every required field and 500 any legacy row
    // that predates a required-but-no-default field being written; $set
    // never touches fields we didn't change, so no legacy row can block an
    // update. We accumulate into `patch` and mirror it on `doc` so the
    // notification path and the response serialise the post-update state.
    const patch: Record<string, unknown> = {};
    if (body.status !== undefined) {
      if (!HO_TASK_STATUSES.includes(body.status as HoTaskStatus)) {
        throw errors.validation(`status must be one of ${HO_TASK_STATUSES.join(', ')}`);
      }
      patch.status = body.status;
      doc.status = body.status as HoTaskStatus;
    }
    if (body.updateNote !== undefined) {
      const note = String(body.updateNote).trim();
      patch.updateNote = note;
      doc.updateNote = note;
    }
    // Progress is the employee's own estimate, clamped 0–100. Completed
    // status snaps it to 100; that keeps the board and the note in agreement.
    if (body.progress !== undefined || doc.status === 'completed') {
      const n = body.progress !== undefined ? Number(body.progress) : 100;
      const clamped = doc.status === 'completed' ? 100 : Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 0;
      patch.progress = clamped;
      doc.progress = clamped;
    }

    // Either the assigner (management) or the current assignee may move the
    // task to another employee. The assignee re-assigns to a subordinate in
    // their team; the assigner keeps the original assignment power.
    const canReassign = isAssigner || isAssignee;
    if (body.assigneeId !== undefined && canReassign) {
      const target = await User.findById(body.assigneeId).exec();
      if (!target || target.deletedAt !== null || !target.isActive) {
        throw errors.validation('New assignee is not an active user account');
      }
      patch.assigneeId = target._id;
      patch.assigneeName = target.name;
      patch.assigneeEmail = target.email;
      patch.assigneeRole = target.roleName;
      doc.assigneeId = target._id;
      doc.assigneeName = target.name;
      doc.assigneeEmail = target.email;
      doc.assigneeRole = target.roleName;
    }

    // Management can move a task between departments on update (a reassign
    // may also carry it to a new department). A non-empty value wins; an
    // empty one is ignored so a stray clear can't blank the roll-up.
    if (body.department !== undefined && isAssigner) {
      const dept = String(body.department).trim();
      if (dept) {
        patch.department = dept;
        doc.department = dept;
      }
    }

    patch.updatedAtBy = user.name;
    doc.updatedAtBy = user.name;

    // Legacy rows: the schema now requires assignedByEmail (the cross-app
    // ownership key), but rows written before the migration lack it. Resolve
    // it from the local roster (always the ERP's own user id on these rows)
    // and include it in the $set so the CRM's email keying finds the assigner.
    if (!doc.assignedByEmail) {
      const assigner = await User.findById(doc.assignedById)
        .select('email')
        .exec()
        .catch(() => null);
      patch.assignedByEmail = assigner
        ? (assigner.email as string).toLowerCase()
        : String(doc.assignedById);
      doc.assignedByEmail = patch.assignedByEmail as string;
    }

    await HoTask.updateOne({ _id: doc._id }, { $set: patch }).exec();
    doc.set(patch);

    // Notify the assigner when the assignee completes the task. The assigner
    // is resolved by email against THIS app's users: the shared row may have
    // been assigned from the CRM, where the id is different. Skip quietly
    // when the email is unknown here (the other app's copy fires).
    if (doc.status === 'completed' && isAssignee) {
      const assignerKey = doc.assignedByEmail || String(doc.assignedById);
      const assigner = await User.findOne({
        email: assignerKey.toLowerCase(),
        isActive: true,
      })
        .exec()
        .catch(() => null);
      if (assigner && String(assigner._id) !== String(user.id)) {
        await Notification.create({
          userId: assigner._id,
          actorId: user.id,
          actorEmail: user.email,
          actorName: user.name,
          action: 'completed',
          entity: 'ho_task',
          entityId: String(doc._id),
          remark: `${user.name} completed task: ${doc.title}`,
        });
      }
    }

    res.json({ ok: true, data: serialize(doc) });
  }),
);
