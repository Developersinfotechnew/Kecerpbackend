import type { Request, Response } from 'express';
import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { recordFromRequest } from './audit.service.js';
import { Role, type IRole } from './role.model.js';

/**
 * Role write operations.
 *
 * GET /admin/roles already exists in admin.routes. These add create, update
 * and delete, so a role change is a database write instead of a redeploy.
 *
 * Permissions are shape-checked only. The role schema's regex already lets any
 * `word:word` string through, and nothing enforces that the module exists in
 * MODULES — which is deliberate, because it is what makes adding a module a
 * data change. `finclose:view` works as soon as someone types it, whether or
 * not the constant list mentions it.
 *
 * The trade-off is that a typo silently grants nothing and looks like nothing
 * was granted. Catching it at create time would be nicer but would also mean
 * the module list becomes load-bearing again, which is the trap this whole
 * exercise is trying to avoid.
 *
 * System roles cannot be deleted, only edited. Deleting the role everyone is
 * logged in with would lock the instance out.
 */

interface RoleBody {
  name?: string;
  label?: string;
  description?: string;
  permissions?: string[];
  projectScopeAll?: boolean;
  approvalLimit?: number;
}

/** Permission shape is module:action, both lowercase word characters. */
const PERMISSION_RE = /^[a-z][a-z0-9]*:[a-z]+$/;

function assertPermissions(value: unknown): string[] {
  if (!Array.isArray(value)) throw errors.validation('permissions must be a list');

  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string' || !PERMISSION_RE.test(raw)) {
      throw errors.validation(`Permission must look like "module:action": ${String(raw)}`);
    }
    if (seen.has(raw)) throw errors.validation(`Duplicate permission: ${raw}`);
    seen.add(raw);
  }

  return [...seen].sort();
}

function assertLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw errors.validation('approvalLimit must be a non-negative number');
  }
  return value;
}

export async function createRoleController(req: Request, res: Response): Promise<void> {
  const body = req.body as RoleBody;

  const name = (body.name ?? '').trim().toLowerCase();
  if (!name || !/^[a-z][a-z0-9_]*$/.test(name)) {
    throw errors.validation('name must be lowercase letters, digits or underscores');
  }

  const label = (body.label ?? '').trim();
  if (!label) throw errors.validation('label is required');

  const clash = await Role.findOne({ name }).exec();
  if (clash) {
    throw errors.validation(
      `A role named "${name}" already exists (label "${clash.label}"). It is seeded or was created earlier — scroll the Roles table to find it, or pick a different name.`,
    );
  }

  const role = await Role.create({
    name,
    label,
    description: (body.description ?? '').trim(),
    permissions: assertPermissions(body.permissions ?? []),
    projectScopeAll: Boolean(body.projectScopeAll ?? false),
    approvalLimit: assertLimit(body.approvalLimit ?? 0),
    isSystem: false,
  });

  await recordFromRequest(req, {
    action: 'role.create',
    entity: 'Role',
    entityId: String(role._id),
    before: null,
    after: serialize(role),
  });

  res.status(201).json({ ok: true, data: serialize(role) });
}

export async function updateRoleController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A role id is required');

  const role = await Role.findById(id).exec();
  if (!role) throw errors.notFound('Role not found');

  const before = serialize(role);
  const body = req.body as RoleBody;

  if (body.name !== undefined) {
    const name = String(body.name).trim().toLowerCase();
    if (!name || !/^[a-z][a-z0-9_]*$/.test(name)) {
      throw errors.validation('name must be lowercase letters, digits or underscores');
    }
    const clash = await Role.findOne({ name, _id: { $ne: role._id } }).exec();
    if (clash) throw errors.validation(`A role named ${name} already exists`);
    role.name = name;
  }

  if (body.label !== undefined) {
    const label = String(body.label).trim();
    if (!label) throw errors.validation('label cannot be empty');
    role.label = label;
  }

  if (body.description !== undefined) role.description = String(body.description).trim();
  if (body.permissions !== undefined) role.permissions = assertPermissions(body.permissions);
  if (body.projectScopeAll !== undefined) role.projectScopeAll = Boolean(body.projectScopeAll);
  if (body.approvalLimit !== undefined) role.approvalLimit = assertLimit(body.approvalLimit);

  await role.save();

  await recordFromRequest(req, {
    action: 'role.update',
    entity: 'Role',
    entityId: String(role._id),
    before,
    after: serialize(role),
  });

  res.json({ ok: true, data: serialize(role) });
}

export async function deleteRoleController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A role id is required');

  const role = await Role.findById(id).exec();
  if (!role) throw errors.notFound('Role not found');

  if (role.isSystem) {
    throw errors.validation(`System role ${role.name} cannot be deleted`);
  }

  await role.deleteOne();

  await recordFromRequest(req, {
    action: 'role.delete',
    entity: 'Role',
    entityId: String(role._id),
    before: serialize(role),
    after: null,
  });

  res.json({ ok: true, data: { id: String(role._id) } });
}

/**
 * Emits both `_id` and `id`. Existing clients read `_id` (the shape Mongoose
 * returned before this controller existed); new ones read `id`. Dropping `_id`
 * would break the current admin UI on the first deploy.
 */
export function serializeRole(r: IRole) {
  return {
    _id: String(r._id),
    id: String(r._id),
    name: r.name,
    label: r.label,
    description: r.description,
    permissions: [...r.permissions],
    projectScopeAll: r.projectScopeAll,
    approvalLimit: r.approvalLimit,
    isSystem: r.isSystem,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function serialize(r: IRole) {
  return serializeRole(r);
}
