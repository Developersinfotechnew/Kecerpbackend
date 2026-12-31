import type { Request, Response } from 'express';

import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';

import { env } from '../../config/env.js';
import { errors } from '../../core/errors/index.js';
import { diff, recordFromRequest } from './audit.service.js';
import { Client } from './client.model.js';
import { Role } from './role.model.js';
import { User } from './user.model.js';
import { Project } from '../project/project.model.js';

/**
 * User administration.
 *
 * Every mutation writes an audit entry with the changed fields only, so the
 * trail shows exactly what moved.
 */

export async function listUsersController(req: Request, res: Response): Promise<void> {
  const users = await User.find({ deletedAt: null })
    .sort({ createdAt: -1 })
    .limit(200)
    .exec();

  res.json({
    ok: true,
    data: users.map((u) => ({
      id: String(u._id),
      email: u.email,
      name: u.name,
      role: u.roleName,
      projectScopeAll: u.projectScopeAll,
      projectIds: u.projectIds.map(String),
      clientIds: u.clientIds.map(String),
      isActive: u.isActive,
      lastLoginAt: u.lastLoginAt,
      // The brute-force lock: when set, the login screen says "temporarily
      // locked". Exposed so the admin can see who is locked and unlock them.
      lockedUntil: u.lockedUntil,
      failedLoginCount: u.failedLoginCount,
      approvalStatus: u.approvalStatus,
      rejectionReason: u.rejectionReason,
      moduleAccess: u.moduleAccess,
      services: u.services ?? [],
    })),
  });
}

export async function createUserController(req: Request, res: Response): Promise<void> {
  const body = req.body as {
    email?: string;
    name?: string;
    password?: string;
    role?: string;
    phone?: string;
    projectIds?: string[];
    clientIds?: string[];
  };

  if (!body.email || !body.name || !body.password || !body.role) {
    throw errors.validation('email, name, password and role are required');
  }

  const email = String(body.email).toLowerCase().trim();

  const existing = await User.findOne({ email }).exec();
  if (existing) {
    throw errors.conflict('A user with this email already exists', { email });
  }

  const role = await Role.findOne({ name: body.role }).exec();
  if (!role) {
    throw errors.validation('Unknown role', { role: body.role });
  }

  const passwordHash = await bcrypt.hash(String(body.password), env.bcryptRounds);

  const projectIds = body.projectIds ?? [];

  // Explicit clientIds win. Otherwise derive them from the owning client of
  // each selected project so a user assigned to a KEC project is automatically
  // linked to KEC and sees its services in the nav catalogue.
  let clientIds = (body.clientIds ?? []).slice();
  if (clientIds.length === 0 && projectIds.length > 0) {
    const projects = await Project.find({ _id: { $in: projectIds } }).select('clientId').exec();
    clientIds = [...new Set(projects.map((p) => String(p.clientId)))];
  }

  for (const id of projectIds) {
    if (!(await Project.exists({ _id: id }))) {
      throw errors.validation('Unknown project id', { id });
    }
  }

  for (const id of clientIds) {
    if (!(await Client.exists({ _id: id }))) {
      throw errors.validation('Unknown client id', { id });
    }
  }

  // Optional phone for the SMS OTP channel. E.164 (starts with +) — the same
  // shape the SMS sender requires. Blank/omitted is fine (the user just
  // won't receive SMS codes).
  const phone = body.phone ? String(body.phone).trim() : '';

  const user = await User.create({
    email,
    name: String(body.name).trim(),
    phone,
    passwordHash,
    roleId: role._id,
    roleName: role.name,
    permissions: role.permissions,
    projectScopeAll: role.projectScopeAll,
    projectIds,
    clientIds,
    // New accounts default to pending. An admin with admin:approve unlocks login.
    approvalStatus: 'pending',
    isActive: false,
  });

  await recordFromRequest(req, {
    action: 'user.create',
    entity: 'User',
    entityId: String(user._id),
    after: { email, name: user.name, role: role.name },
  });

  res.status(201).json({
    ok: true,
    data: { id: String(user._id), email: user.email },
  });
}

/**
 * Users who can own a project.
 *
 * The project create form shows a manager picker. Not every user belongs in it:
 * a site engineer cannot run a plant, and a disabled account cannot. This
 * returns active users whose role name matches a manager-ish role, so the
 * dropdown stays short and sensible as the company grows.
 *
 * The role match is deliberately loose. A PM, PMC director or a branch head may
 * all legitimately be named as a project manager, so exact role matching would
 * hide valid choices. Anything that looks like a management role is included.
 */
export async function listManagersController(_req: Request, res: Response): Promise<void> {
  const users = await User.find({ isActive: true, deletedAt: null })
    .populate('roleId')
    .exec();

  const data = users
    .filter((u) => isManagerRole(u.roleName))
    .map((u) => ({
      id: String(u._id),
      name: u.name,
      email: u.email,
      role: u.roleName,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  res.json({ ok: true, data });
}

/** Role names that may be named as a project manager. */
function isManagerRole(roleName: string): boolean {
  if (roleName === 'system-admin' || roleName === 'systemadmin') return false;
  return /manager|director|head|chief|ceo|owner|president/.test(roleName);
}

/**
 * Clear a brute-force lockout: an admin who has locked himself out (or any
 * account the operator knows is safe) gets its lock lifted here. Gated on
 * admin:update, so it needs a still-working admin or a direct DB reset when
 * everyone is locked. Also resets the failed-login counter.
 */
export async function unlockUserController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  if (!id) {
    throw errors.validation('A user id is required');
  }

  const user = await User.findOne({ _id: id, deletedAt: null }).exec();
  if (!user) {
    throw errors.notFound('User not found');
  }

  user.lockedUntil = null;
  user.failedLoginCount = 0;
  await user.save();

  await recordFromRequest(req, {
    action: 'user.unlock',
    entity: 'User',
    entityId: String(user._id),
    after: { email: user.email },
  });

  res.json({ ok: true, data: { id: String(user._id), lockedUntil: null } });
}

export async function updateUserController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  if (!id) {
    throw errors.validation('A user id is required');
  }

  const body = req.body as {
    name?: string;
    email?: string;
    role?: string;
    phone?: string;
    isActive?: boolean;
    projectIds?: string[];
    clientIds?: string[];
    password?: string;
  };

  const user = await User.findOne({ _id: id, deletedAt: null }).exec();
  if (!user) {
    throw errors.notFound('User not found');
  }

  const before = {
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.roleName,
    isActive: user.isActive,
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds.map(String),
  };

  if (body.name !== undefined) user.name = String(body.name).trim();

  // Optional phone for the SMS OTP channel; blank clears it.
  if (body.phone !== undefined) user.phone = String(body.phone).trim();

  // Email is the login id, so a change has to stay unique. Check before the
  // write: the unique index would throw a raw duplicate-key error otherwise,
  // which reads to the admin as a server fault rather than "that email is
  // taken". The audit trail records the old address.
  if (body.email !== undefined) {
    const nextEmail = String(body.email).toLowerCase().trim();
    if (!nextEmail) {
      throw errors.validation('Email cannot be blank');
    }
    if (nextEmail !== user.email) {
      const clash = await User.findOne({ email: nextEmail, deletedAt: null }).exec();
      if (clash) {
        throw errors.conflict('A user with this email already exists', { email: nextEmail });
      }
      user.email = nextEmail;
    }
  }

  if (body.isActive !== undefined) user.isActive = Boolean(body.isActive);

  if (body.role !== undefined && body.role !== user.roleName) {
    const role = await Role.findOne({ name: body.role }).exec();
    if (!role) {
      throw errors.validation('Unknown role', { role: body.role });
    }
    user.roleId = role._id;
    user.roleName = role.name;
    user.permissions = role.permissions;
    user.projectScopeAll = role.projectScopeAll;
  }

  if (body.projectIds !== undefined) {
    for (const pid of body.projectIds) {
      if (!(await Project.exists({ _id: pid }))) {
        throw errors.validation('Unknown project id', { id: pid });
      }
    }
    user.projectIds = body.projectIds.map((pid) => new Types.ObjectId(pid));
  }

  if (body.clientIds !== undefined) {
    for (const cid of body.clientIds) {
      if (!(await Client.exists({ _id: cid }))) {
        throw errors.validation('Unknown client id', { id: cid });
      }
    }
    user.clientIds = body.clientIds.map((cid) => new Types.ObjectId(cid));
  }

  if (body.password !== undefined) {
    user.passwordHash = await bcrypt.hash(String(body.password), env.bcryptRounds);
  }

  await user.save();

  const after = {
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.roleName,
    isActive: user.isActive,
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds.map(String),
  };

  // Record only the fields that actually moved. Storing two full documents
  // per edit triples the collection for no forensic gain.
  const changed = diff(before, after);

  await recordFromRequest(req, {
    action: 'user.update',
    entity: 'User',
    entityId: String(user._id),
    before: changed.before,
    after: changed.after,
  });

  res.json({ ok: true, data: { id: String(user._id) } });
}


/**
 * DELETE /api/admin/users/:id
 *
 * Soft-deletes a user: stamps deletedAt and deactivates them. The record
 * stays for audit; the user simply cannot log in or appear in lists.
 * An admin cannot delete their own account.
 */
export async function deleteUserController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A user id is required');

  const actor = req.user;
  if (!actor) throw errors.unauthenticated();
  if (actor.id === id) throw errors.validation('You cannot delete your own account');

  const user = await User.findOne({ _id: id, deletedAt: null }).exec();
  if (!user) throw errors.notFound('User not found');

  user.deletedAt = new Date();
  user.isActive = false;
  await user.save();

  await recordFromRequest(req, {
    action: 'user.delete',
    entity: 'User',
    entityId: String(user._id),
    before: {
      name: user.name,
      email: user.email,
      role: user.roleName,
      isActive: user.isActive,
    },
    after: null,
  });

  res.json({ ok: true, data: { id: String(user._id) } });
}
