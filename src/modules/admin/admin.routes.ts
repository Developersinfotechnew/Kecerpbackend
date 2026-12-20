import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from './auth.middleware.js';
import { requirePerm } from './authz.middleware.js';
import { Role } from './role.model.js';
import {
  createRoleController,
  deleteRoleController,
  serializeRole,
  updateRoleController,
} from './role-admin.controller.js';
import { Project } from '../project/project.model.js';
import {
  createUserController,
  deleteUserController,
  listManagersController,
  listUsersController,
  unlockUserController,
  updateUserController,
} from './user.controller.js';
import {
  createClientController,
  createClientUserController,
  createClientWithUserController,
  deleteClientController,
  listClientsController,
  updateClientController,
} from './client.controller.js';
import { hoTaskRouter } from '../ho-task/ho-task.routes.js';

export const adminRouter = Router();

// Every admin route requires a valid token, and most require admin:update.
adminRouter.use(authenticate);

adminRouter.get('/users', requirePerm('admin:view'), asyncHandler(listUsersController));

adminRouter.post(
  '/users',
  requirePerm('admin:create'),
  asyncHandler(createUserController),
);

adminRouter.patch(
  '/users/:id',
  requirePerm('admin:update'),
  asyncHandler(updateUserController),
);

// Lifts a brute-force lockout (lockedUntil + failedLoginCount) on one user.
adminRouter.post(
  '/users/:id/unlock',
  requirePerm('admin:update'),
  asyncHandler(unlockUserController),
);

/**
 * The permission matrix shown in the admin UI.
 *
 * Read-only, and gated on admin:view so a normal user cannot enumerate the
 * permission catalogue and probe for weak roles.
 */
adminRouter.get('/permissions', requirePerm('admin:view'), asyncHandler(async (_req, res) => {
  const { MODULES, ACTIONS, PERMISSIONS, MODULE_SUITE } = await import('./permissions.js');
  // Title-cased labels for the module keys; the access dialogs render these
  // when a module has no nav row to borrow a label from.
  const moduleLabels = Object.fromEntries(
    MODULES.map((m) => [m, m.charAt(0).toUpperCase() + m.slice(1)]),
  );
  res.json({
    ok: true,
    data: { modules: MODULES, actions: ACTIONS, permissions: PERMISSIONS, moduleSuite: MODULE_SUITE, moduleLabels },
  });
}));

adminRouter.get('/roles', requirePerm('admin:view'), asyncHandler(async (_req, res) => {
  const roles = await Role.find({}).sort({ label: 1 }).exec();
  res.json({ ok: true, data: roles.map(serializeRole) });
}));

adminRouter.post('/roles', requirePerm('admin:create'), asyncHandler(createRoleController));

adminRouter.patch(
  '/roles/:id',
  requirePerm('admin:update'),
  asyncHandler(updateRoleController),
);

adminRouter.delete(
  '/roles/:id',
  requirePerm('admin:delete'),
  asyncHandler(deleteRoleController),
);

/**
 * Users who may be named as a project manager.
 *
 * Read-only and gated on `project:view`, not `admin:view`, because the project
 * create form belongs to whoever can create projects and does not need to see
 * the full user administration surface.
 */
adminRouter.get(
  '/managers',
  requirePerm('project:view'),
  asyncHandler(listManagersController),
);

/**
 * Client list, creation and update.
 *
 * Reads are gated on `project:view` so the project picker can populate before
 * anyone who creates projects. Writes need `project:create`, because a client
 * only exists to be attached to a plant.
 */
adminRouter.get('/clients', requirePerm('project:view'), asyncHandler(listClientsController));

adminRouter.post('/clients', requirePerm('project:create'), asyncHandler(createClientController));

// Create a client-user login (superadmin creates client representative accounts).
adminRouter.post('/clients/:id/user', requirePerm('admin:create'), asyncHandler(createClientUserController));

// Combined client + user creation for the developer panel.
adminRouter.post(
  '/clients/with-user',
  requirePerm('admin:create'),
  asyncHandler(createClientWithUserController),
);

adminRouter.patch(
  '/clients/:id',
  requirePerm('project:create'),
  asyncHandler(updateClientController),
);

adminRouter.delete(
  '/clients/:id',
  requirePerm('project:create'),
  asyncHandler(deleteClientController),
);

adminRouter.get('/projects', requirePerm('admin:view'), asyncHandler(async (_req, res) => {
  const projects = await Project.find({ deletedAt: null }).sort({ name: 1 }).exec();
  res.json({ ok: true, data: projects });
}));

/**
 * Audit log reader.
 *
 * Append-only collection: who did what, when, and the before/after diff.
 * Gated on `admin:view` so only platform roles can read the full trail.
 * Optional filters: `entity`, `action`, `actorEmail`, `from` (ISO date).
 */
adminRouter.get('/audit-log', requirePerm('admin:view'), asyncHandler(async (req, res) => {
  const { AuditLog } = await import('./audit-log.model.js');

  const limit = Math.min(Number(req.query.limit ?? 200), 1000);
  const skip = Number(req.query.skip ?? 0);

  const filter: Record<string, unknown> = {};
  if (req.query.entity) filter.entity = String(req.query.entity);
  if (req.query.action) filter.action = String(req.query.action);
  if (req.query.actorEmail) filter.actorEmail = String(req.query.actorEmail);
  if (req.query.from) {
    const from = new Date(String(req.query.from));
    if (!Number.isNaN(from.getTime())) filter.createdAt = { $gte: from };
  }

  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
    AuditLog.countDocuments(filter).exec(),
  ]);

  res.json({
    ok: true,
    data: { items, total, limit, skip },
  });
}));

/**
 * Data export: returns the audit log for a project as a CSV-safe JSON array.
 * For large datasets the caller should page with `skip`/`limit`.
 */
adminRouter.get('/audit-log/export', requirePerm('admin:view'), asyncHandler(async (req, res) => {
  const { AuditLog } = await import('./audit-log.model.js');

  const limit = Math.min(Number(req.query.limit ?? 5000), 10_000);
  const skip = Number(req.query.skip ?? 0);

  const filter: Record<string, unknown> = {};
  if (req.query.entity) filter.entity = String(req.query.entity);
  if (req.query.action) filter.action = String(req.query.action);

  const items = await AuditLog.find(filter)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .exec();

  res.json({ ok: true, data: items });
}));

import {
  approveUserController,
  getUserDetailController,
  listPendingUsersController,
  rejectUserController,
  setModuleAccessController,
  setProjectsController,
  setServicesController,
} from './user.approval.controller.js';

/**
 * User approval gates. Only the 'admin:approve' permission unlocks these.
 * New users default to approvalStatus: 'pending' — they cannot log in until
 * someone with this permission marks them approved or rejected.
 */
adminRouter.get(
  '/users-pending',
  requirePerm('admin:approve'),
  asyncHandler(listPendingUsersController),
);

adminRouter.post(
  '/users/:id/approve',
  requirePerm('admin:approve'),
  asyncHandler(approveUserController),
);

adminRouter.post(
  '/users/:id/reject',
  requirePerm('admin:approve'),
  asyncHandler(rejectUserController),
);

adminRouter.post(
  '/users/:id/module-access',
  requirePerm('admin:update'),
  asyncHandler(setModuleAccessController),
);

adminRouter.post(
  '/users/:id/services',
  requirePerm('admin:approve'),
  asyncHandler(setServicesController),
);

adminRouter.post(
  '/users/:id/projects',
  requirePerm('admin:update'),
  asyncHandler(setProjectsController),
);

adminRouter.get(
  '/users/:id',
  requirePerm('admin:view'),
  asyncHandler(getUserDetailController),
);

adminRouter.delete(
  '/users/:id',
  requirePerm('admin:delete'),
  asyncHandler(deleteUserController),
);

// Head Office Task Assign: its own router (auth, permission gates and the
// ownership check on update live there), nested under /api/admin.
adminRouter.use('/ho-tasks', hoTaskRouter);
