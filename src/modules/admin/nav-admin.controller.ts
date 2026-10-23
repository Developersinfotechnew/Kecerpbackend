import type { Request, Response } from 'express';
import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { recordFromRequest } from './audit.service.js';
import { NavEntry, type INavEntry } from './nav-entry.model.js';

/**
 * Navigation catalogue write operations.
 *
 * Reads already exist in navController, which filters by client service and
 * permission for the logged-in user. These write routes are unconditional:
 * anyone with admin:create gets the full catalogue, because an admin editing
 * the menu should not be filtering against their own permissions.
 *
 * The routes gate on admin:create / admin:update / admin:delete, so this is a
 * platform surface. Everything here is audited.
 */

interface NavBody {
  suite?: INavEntry['suite'];
  group?: string;
  path?: string;
  label?: string;
  icon?: string;
  description?: string;
  requiredPermission?: string;
  modules?: string[];
  sortOrder?: number;
  isActive?: boolean;
}

const SUITES = ['backoffice', 'epc', 'pmc', 'eptp', 'om', 'shared'] as const;

function isSuite(value: unknown): value is INavEntry['suite'] {
  return typeof value === 'string' && (SUITES as readonly string[]).includes(value);
}

/** Only fields that are undefined are left alone. An empty string is explicit. */
function readString(
  body: NavBody,
  field: 'group' | 'label' | 'path' | 'icon' | 'description' | 'requiredPermission',
): string | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw errors.validation(`${field} must be a string`);
  return value.trim();
}

export async function listNavEntriesAdminController(_req: Request, res: Response): Promise<void> {
  const entries = await NavEntry.find({}).sort({ suite: 1, group: 1, sortOrder: 1 }).exec();
  res.json({ ok: true, data: entries.map(serialize) });
}

export async function createNavEntryController(req: Request, res: Response): Promise<void> {
  const body = req.body as NavBody;

  if (!isSuite(body.suite)) {
    throw errors.validation('suite must be one of ' + SUITES.join(', '));
  }

  const group = readString(body, 'group');
  if (!group) throw errors.validation('group is required');

  const path = readString(body, 'path');
  if (!path) throw errors.validation('path is required');

  const label = readString(body, 'label');
  if (!label) throw errors.validation('label is required');

  const requiredPermission = readString(body, 'requiredPermission');
  if (!requiredPermission) throw errors.validation('requiredPermission is required');

  const clash = await NavEntry.findOne({ path }).exec();
  if (clash) throw errors.validation(`A nav entry already uses ${path}`);

  const entry = await NavEntry.create({
    suite: body.suite,
    group,
    path,
    label,
    icon: readString(body, 'icon') ?? '',
    description: readString(body, 'description') ?? '',
    requiredPermission,
    modules: Array.isArray(body.modules) ? body.modules.map((m) => String(m).trim()).filter(Boolean) : [],
    sortOrder: typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder) ? body.sortOrder : 100,
    isActive: body.isActive === undefined ? true : Boolean(body.isActive),
  });

  await recordFromRequest(req, {
    action: 'nav.create',
    entity: 'NavEntry',
    entityId: String(entry._id),
    before: null,
    after: { suite: entry.suite, group: entry.group, path: entry.path, label: entry.label },
  });

  res.status(201).json({ ok: true, data: serialize(entry) });
}

export async function updateNavEntryController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A nav entry id is required');

  const entry = await NavEntry.findById(id).exec();
  if (!entry) throw errors.notFound('Nav entry not found');

  const before = serialize(entry);
  const body = req.body as NavBody;

  if (body.suite !== undefined) {
    if (!isSuite(body.suite)) {
      throw errors.validation('suite must be one of ' + SUITES.join(', '));
    }
    entry.suite = body.suite;
  }

  const group = readString(body, 'group');
  if (group !== undefined) {
    if (!group) throw errors.validation('group cannot be empty');
    entry.group = group;
  }

  const path = readString(body, 'path');
  if (path !== undefined) {
    if (!path) throw errors.validation('path cannot be empty');
    const clash = await NavEntry.findOne({ path, _id: { $ne: entry._id } }).exec();
    if (clash) throw errors.validation(`A nav entry already uses ${path}`);
    entry.path = path;
  }

  const label = readString(body, 'label');
  if (label !== undefined) {
    if (!label) throw errors.validation('label cannot be empty');
    entry.label = label;
  }

  if (body.icon !== undefined) entry.icon = readString(body, 'icon') ?? '';
  if (body.description !== undefined) entry.description = readString(body, 'description') ?? '';

  const requiredPermission = readString(body, 'requiredPermission');
  if (requiredPermission !== undefined) {
    if (!requiredPermission) throw errors.validation('requiredPermission cannot be empty');
    entry.requiredPermission = requiredPermission;
  }

  if (body.modules !== undefined) {
    if (!Array.isArray(body.modules)) throw errors.validation('modules must be a list');
    entry.modules = body.modules.map((m) => String(m).trim()).filter(Boolean);
  }

  if (body.sortOrder !== undefined) {
    if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
      throw errors.validation('sortOrder must be a number');
    }
    entry.sortOrder = body.sortOrder;
  }
  if (body.isActive !== undefined) entry.isActive = Boolean(body.isActive);

  await entry.save();

  await recordFromRequest(req, {
    action: 'nav.update',
    entity: 'NavEntry',
    entityId: String(entry._id),
    before,
    after: serialize(entry),
  });

  res.json({ ok: true, data: serialize(entry) });
}

/**
 * Soft-removes by deactivating. Deleting a nav entry is unrecoverable and
 * would strand a page with no route in, so an admin can hide it and restore it.
 */
export async function deleteNavEntryController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A nav entry id is required');

  const entry = await NavEntry.findById(id).exec();
  if (!entry) throw errors.notFound('Nav entry not found');

  if (entry.isActive) {
    entry.isActive = false;
    await entry.save();
  }

  await recordFromRequest(req, {
    action: 'nav.deactivate',
    entity: 'NavEntry',
    entityId: String(entry._id),
    before: { path: entry.path, isActive: true },
    after: { path: entry.path, isActive: false },
  });

  res.json({ ok: true, data: serialize(entry) });
}

function serialize(e: INavEntry) {
  return {
    id: String(e._id),
    suite: e.suite,
    group: e.group,
    path: e.path,
    label: e.label,
    icon: e.icon,
    description: e.description,
    requiredPermission: e.requiredPermission,
    modules: [...e.modules],
    sortOrder: e.sortOrder,
    isActive: e.isActive,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}
