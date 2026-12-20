import type { Request, Response } from 'express';
import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { User, type ApprovalStatus, type ModuleAccessLevel } from './user.model.js';
import { clearNavCache } from './nav.controller.js';
import { Project } from '../project/project.model.js';

/**
 * GET /api/admin/users-pending
 *
 * Lists all users where approvalStatus is 'pending'. Admins with
 * 'admin:approve' use this to find new users waiting for review.
 */
export async function listPendingUsersController(req: Request, res: Response): Promise<void> {
  void req;
  const users = await User.find({ approvalStatus: 'pending', deletedAt: null }).exec();

  res.json({
    ok: true,
    data: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      roleName: u.roleName,
      createdAt: u.createdAt,
      approvalStatus: u.approvalStatus,
      rejectionReason: u.rejectionReason,
      services: u.services ?? [],
      moduleAccess: u.moduleAccess ?? {},
    })),
  });
}

/**
 * POST /api/admin/users/:id/approve
 *
 * Marks a user as approved. Records who and when. Clears any prior rejection reason.
 */
export async function approveUserController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actor = req.user;
  if (!actor) throw errors.unauthenticated();

  const user = await User.findById(id).exec();
  if (!user || user.deletedAt) throw errors.notFound('User not found');

  user.approvalStatus = 'approved';
  user.approvalBy = (actor.id as unknown) as typeof user.approvalBy;
  user.approvalAt = new Date();
  user.rejectionReason = '';
  user.isActive = true;
  await user.save();

  res.json({
    ok: true,
    data: {
      id: user.id,
      approvalStatus: user.approvalStatus,
      approvalBy: actor.name,
      approvalAt: user.approvalAt,
    },
  });
}

/**
 * POST /api/admin/users/:id/reject
 *
 * Marks a user as rejected. Body must include reason (string, required).
 * Rejected users cannot log in. Can be re-approved later.
 */
export async function rejectUserController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actor = req.user;
  if (!actor) throw errors.unauthenticated();

  const reason = String(req.body.reason ?? '').trim();
  if (!reason) throw errors.validation('rejection reason is required');

  const user = await User.findById(id).exec();
  if (!user || user.deletedAt) throw errors.notFound('User not found');

  user.approvalStatus = 'rejected';
  user.approvalBy = (actor.id as unknown) as typeof user.approvalBy;
  user.approvalAt = new Date();
  user.rejectionReason = reason;
  user.isActive = false;
  await user.save();

  res.json({
    ok: true,
    data: {
      id: user.id,
      approvalStatus: user.approvalStatus,
      rejectionReason: reason,
    },
  });
}

/**
 * POST /api/admin/users/:id/module-access
 *
 * Sets the per-user moduleAccess map. Body: { moduleAccess: Record<string, 'view'|'edit'|'full'> }
 * Pass an empty object to clear all overrides.
 */
export async function setModuleAccessController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actor = req.user;
  if (!actor) throw errors.unauthenticated();

  const raw = req.body.moduleAccess;
  if (raw === undefined) throw errors.validation('moduleAccess is required');
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw errors.validation('moduleAccess must be an object');
  }

  // Validate each entry
  const cleaned: Record<string, ModuleAccessLevel> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (val !== 'view' && val !== 'add' && val !== 'edit' && val !== 'full') {
      throw errors.validation(`moduleAccess.${key} must be 'view', 'add', 'edit' or 'full'`);
    }
    cleaned[key] = val;
  }

  const user = await User.findById(id).exec();
  if (!user || user.deletedAt) throw errors.notFound('User not found');

  user.moduleAccess = cleaned;
  await user.save();

  clearNavCache(String(user.id));

  res.json({
    ok: true,
    data: { id: user.id, moduleAccess: user.moduleAccess },
  });
}

/**
 * POST /api/admin/users/:id/services
 *
 * Sets the per-user services allow-list. Body: { services: string[] }
 * An empty array clears the override (falls back to client services).
 * Valid values: 'epc', 'pmc', 'eptp', 'om', 'backoffice'.
 */
export async function setServicesController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actor = req.user;
  if (!actor) throw errors.unauthenticated();

  const raw = req.body.services;
  if (raw === undefined || !Array.isArray(raw)) {
    throw errors.validation('services must be an array');
  }

  const VALID_SERVICES = new Set(['backoffice', 'epc', 'pmc', 'eptp', 'om', 'shared', 'client']);
  const cleaned: string[] = [];
  for (const s of raw as unknown[]) {
    if (typeof s === 'string' && VALID_SERVICES.has(s)) {
      cleaned.push(s);
    } else {
      throw errors.validation(`invalid service: ${String(s)}`);
    }
  }

  const user = await User.findById(id).exec();
  if (!user || user.deletedAt) throw errors.notFound('User not found');

  user.services = cleaned;
  await user.save();

  clearNavCache(String(user.id));

  res.json({
    ok: true,
    data: { id: user.id, services: user.services },
  });
}

/**
 * POST /api/admin/users/:id/projects
 *
 * Sets the list of projects a user can access. Body: { projectIds: string[] }
 * An empty array clears the allow-list (the user will have no project scope).
 *
 * This is the core of project-scoped access: a user's panel shows only the
 * projects assigned here. A superadmin assigns a user to one or more plants;
 * that user's every screen then filters to that scope.
 */
export async function setProjectsController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const actor = req.user;
  if (!actor) throw errors.unauthenticated();

  const raw = req.body.projectIds;
  if (raw === undefined || !Array.isArray(raw)) {
    throw errors.validation('projectIds must be an array');
  }

  const cleaned: string[] = [];
  for (const pid of raw as unknown[]) {
    if (typeof pid !== 'string') {
      throw errors.validation('projectIds entries must be strings');
    }
    cleaned.push(pid);
  }

  // Validate that each project id exists before writing.
  if (cleaned.length > 0) {
    const existing = await Project.find({ _id: { $in: cleaned } }).select('_id').exec();
    const found = new Set(existing.map((p) => String(p._id)));
    for (const pid of cleaned) {
      if (!found.has(pid)) {
        throw errors.validation(`Unknown project id: ${pid}`);
      }
    }
  }

  const user = await User.findById(id).exec();
  if (!user || user.deletedAt) throw errors.notFound('User not found');

  user.projectIds = cleaned.map((pid) => new Types.ObjectId(pid));

  // Per-user assignment overrides the role-level projectScopeAll. Assigning an
  // explicit project list always means the user sees only those, never "all".
  user.projectScopeAll = cleaned.length === 0 ? user.projectScopeAll : false;
  await user.save();

  clearNavCache(String(user.id));

  res.json({
    ok: true,
    data: { id: user.id, projectIds: user.projectIds, projectScopeAll: user.projectScopeAll },
  });
}

/**
 * GET /api/admin/users/:id
 *
 * Full user detail including approvalStatus, moduleAccess, and approval metadata.
 */
export async function getUserDetailController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const user = await User.findById(id).exec();
  if (!user || user.deletedAt) throw errors.notFound('User not found');

  res.json({
    ok: true,
    data: {
      id: user.id,
      email: user.email,
      name: user.name,
      roleName: user.roleName,
      isActive: user.isActive,
      approvalStatus: user.approvalStatus,
      approvalAt: user.approvalAt,
      rejectionReason: user.rejectionReason,
      moduleAccess: user.moduleAccess,
      permissions: user.permissions,
      createdAt: user.createdAt,
    },
  });
}
