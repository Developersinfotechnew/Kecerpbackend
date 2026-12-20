import type { Request, Response } from 'express';
import { Types } from 'mongoose';

import bcrypt from 'bcryptjs';

import { env } from '../../config/env.js';
import { errors } from '../../core/errors/index.js';
import { recordFromRequest } from './audit.service.js';
import { Role } from './role.model.js';
import { User } from './user.model.js';
import { Client, type IClient } from './client.model.js';
import { ProjectTeam } from '../project/project-team.model.js';

/**
 * Client creation and update.
 *
 * A client is the counterparty a plant belongs to. The project create form needs
 * a client to exist first, so this endpoint is the write half of the dropdown
 * that picker reads. Nothing here is admin-only in the UI sense; the routes gate
 * it on `project:create`, because creating a client only makes sense to someone
 * who creates projects.
 *
 * The service mix (`services`) is meaningful: it declares which of the four
 * delivery lines the client bought, which is what lets the project form offer
 * those phases. It is stored, not derived.
 */

export interface IClientContactInput {
  name: string;
  designation?: string;
  email?: string;
  mobile?: string;
  approverLevel?: IClient['contacts'][number]['approverLevel'];
}

const APPROVER_LEVELS = ['Engineer', 'Management', 'Other'] as const;

function sanitizeContacts(value: unknown): IClient['contacts'] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw errors.validation('contacts must be a list');
  return value.map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const name = String(o.name ?? '').trim();
    if (!name) throw errors.validation('contact name is required');
    const approverLevel = String(o.approverLevel ?? 'Engineer');
    if (!(APPROVER_LEVELS as readonly string[]).includes(approverLevel)) {
      throw errors.validation(`Unknown approver level: ${approverLevel}`);
    }
    return {
      name,
      designation: String(o.designation ?? '').trim(),
      email: String(o.email ?? '').trim().toLowerCase(),
      mobile: String(o.mobile ?? '').trim(),
      approverLevel: approverLevel as IClient['contacts'][number]['approverLevel'],
    };
  });
}

interface ClientBody {
  code?: string;
  name?: string;
  plant?: string;
  services?: IClient['services'];
  contacts?: IClientContactInput[];
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  externalRef?: string;
  isActive?: boolean;
}

const SERVICES = ['backoffice', 'client', 'epc', 'pmc', 'eptp', 'om'] as const;

function assertServices(value: unknown): asserts value is IClient['services'] {
  if (!Array.isArray(value)) throw errors.validation('services must be a list');
  for (const s of value) {
    if (!(SERVICES as readonly string[]).includes(s)) {
      throw errors.validation(`Unknown service: ${String(s)}`, { service: s });
    }
  }
}

export async function listClientsController(req: Request, res: Response): Promise<void> {
  const clients = await Client.find({ deletedAt: null }).sort({ name: 1 }).exec();
  res.json({ ok: true, data: clients.map(serializeClient) });
}

export async function createClientController(req: Request, res: Response): Promise<void> {
  const body = req.body as ClientBody;

  const name = (body.name ?? '').trim();
  const code = (body.code ?? '').trim().toUpperCase();
  if (!name) throw errors.validation('name is required');

  assertServices(body.services);

  // A missing code is allowed: a client may not have one yet. When absent, one
  // is derived from the name so the client always has an identifier.
  const finalCode = code || deriveCode(name);

  const dupName = await Client.findOne({ name, deletedAt: null }).exec();
  if (dupName) throw errors.conflict(`A client named "${name}" already exists`);

  const dupCode = await Client.findOne({ code: finalCode, deletedAt: null }).exec();
  if (dupCode) throw errors.conflict(`Client code already exists: ${finalCode}`);

  const client = await Client.create({
    code: finalCode,
    name,
    plant: (body.plant ?? '').trim(),
    services: body.services ?? [],
    contacts: sanitizeContacts(body.contacts),
    contactName: (body.contactName ?? '').trim(),
    contactEmail: (body.contactEmail ?? '').trim().toLowerCase(),
    contactPhone: (body.contactPhone ?? '').trim(),
    externalRef: (body.externalRef ?? '').trim(),
    isActive: body.isActive ?? true,
  });

  await recordFromRequest(req, {
    action: 'client.create',
    entity: 'Client',
    entityId: String(client._id),
    after: { name: client.name, code: client.code },
  });

  res.status(201).json({ ok: true, data: serializeClient(client) });
}

export async function updateClientController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A client id is required');

  const body = req.body as ClientBody;
  if (body.services !== undefined) assertServices(body.services);

  const client = await Client.findOne({ _id: id, deletedAt: null }).exec();
  if (!client) throw errors.notFound('Client not found');

  const before = { name: client.name, plant: client.plant, services: [...client.services] };

  if (body.name !== undefined) client.name = body.name.trim();
  if (body.plant !== undefined) client.plant = body.plant.trim();
  if (body.services !== undefined) client.services = body.services;
  if (body.contacts !== undefined) client.contacts = sanitizeContacts(body.contacts);
  if (body.contactName !== undefined) client.contactName = body.contactName.trim();
  if (body.contactEmail !== undefined) client.contactEmail = body.contactEmail.trim().toLowerCase();
  if (body.contactPhone !== undefined) client.contactPhone = body.contactPhone.trim();
  if (body.externalRef !== undefined) client.externalRef = body.externalRef.trim();
  if (body.isActive !== undefined) client.isActive = Boolean(body.isActive);

  await client.save();

  await recordFromRequest(req, {
    action: 'client.update',
    entity: 'Client',
    entityId: String(client._id),
    before,
    after: { name: client.name, plant: client.plant, services: [...client.services] },
  });

  res.json({ ok: true, data: serializeClient(client) });
}

/**
 * Soft-deletes a client. A client cannot be hard-deleted while projects point
 * at it — the project's clientId reference would dangle. So the delete is a
 * tombstone: `deletedAt` is set, the client disappears from every list and
 * picker, but the row stays and its projects survive. Re-onboarding a client
 * with the same name later creates a fresh row; the old one stays as history.
 */
export async function deleteClientController(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id || !Types.ObjectId.isValid(id)) throw errors.validation('A client id is required');

  const client = await Client.findOne({ _id: id, deletedAt: null }).exec();
  if (!client) throw errors.notFound('Client not found');

  client.deletedAt = new Date();
  client.isActive = false;
  await client.save();

  await recordFromRequest(req, {
    action: 'client.delete',
    entity: 'Client',
    entityId: String(client._id),
    before: { name: client.name, code: client.code },
  });

  res.json({ ok: true, data: { id: client.id } });
}

function serializeClient(c: IClient) {
  return {
    id: String(c._id),
    code: c.code,
    name: c.name,
    plant: c.plant,
    services: [...c.services],
    contacts: [...(c.contacts ?? [])],
    contactName: c.contactName,
    contactEmail: c.contactEmail,
    contactPhone: c.contactPhone,
    externalRef: c.externalRef,
    isActive: c.isActive,
  };
}

/**
 * A short uppercase code from a client name.
 *
 * "Shree Agro Energy Pvt Ltd" becomes SHREE. A blank result falls back to a
 * timestamp so a code always exists and is never empty.
 */
function deriveCode(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['pvt', 'ltd', 'llp', 'the'].includes(w.toLowerCase()));

  const head = (words[0] ?? name).toUpperCase();
  return head || `C-${Date.now().toString(36).toUpperCase()}`;
}

// ─── Client-user creation ───────────────────────────────────────────────────

export interface ICreateClientUserInput {
  clientId: string;
  name: string;
  email: string;
  password: string;
  projectIds?: string[];
}

/**
 * Combined client + user creation.
 *
 * A developer creates a client, assigns it projects, and immediately creates a
 * login for the client representative — all in one call. The new user gets
 * role 'client', is pre-approved, and is linked to the new client.
 */
export interface ICreateClientWithUserInput {
  clientName: string;
  clientCode?: string;
  clientPlant?: string;
  clientServices?: IClient['services'];
  userName: string;
  userEmail: string;
  userPassword: string;
  projectIds?: string[];
}

export async function createClientWithUserController(req: Request, res: Response): Promise<void> {
  const body = req.body as ICreateClientWithUserInput;

  const clientName = String(body.clientName ?? '').trim();
  const clientCode = String(body.clientCode ?? '').trim().toUpperCase();
  const clientPlant = String(body.clientPlant ?? '').trim();
  const userName = String(body.userName ?? '').trim();
  const userEmail = String(body.userEmail ?? '').toLowerCase().trim();
  const userPassword = String(body.userPassword ?? '');

  if (!clientName || !userName || !userEmail || !userPassword) {
    throw errors.validation('clientName, userName, userEmail and userPassword are required');
  }

  // --- create the client ---
  const finalCode = clientCode || deriveCode(clientName);

  const dupName = await Client.findOne({ name: clientName, deletedAt: null }).exec();
  if (dupName) throw errors.conflict(`A client named "${clientName}" already exists`);

  const dupCode = await Client.findOne({ code: finalCode, deletedAt: null }).exec();
  if (dupCode) throw errors.conflict(`Client code already exists: ${finalCode}`);

  assertServices(body.clientServices);

  const client = await Client.create({
    code: finalCode,
    name: clientName,
    plant: clientPlant,
    services: body.clientServices ?? [],
    contacts: [],
    contactName: '',
    contactEmail: '',
    contactPhone: '',
    externalRef: '',
    isActive: true,
  });

  await recordFromRequest(req, {
    action: 'client.create',
    entity: 'Client',
    entityId: String(client._id),
    after: { name: client.name, code: client.code },
  });

  // --- create the user ---
  const existing = await User.findOne({ email: userEmail, deletedAt: null }).exec();
  if (existing) throw errors.conflict('A user with this email already exists', { email: userEmail });

  const role = await Role.findOne({ name: 'client' }).exec();
  if (!role) throw errors.internal('Client role not seeded. Run role seed first.');

  const passwordHash = await bcrypt.hash(userPassword, env.bcryptRounds);

  const projectIds = (body.projectIds ?? [])
    .filter(Boolean)
    .map((id) => new Types.ObjectId(String(id)));

  const user = await User.create({
    email: userEmail,
    name: userName,
    passwordHash,
    roleId: role._id,
    roleName: 'client',
    permissions: [...role.permissions],
    projectScopeAll: false,
    projectIds,
    clientIds: [new Types.ObjectId(client._id)],
    phone: '',
    isActive: true,
    approvalStatus: 'approved',
    approvalBy: null,
    approvalAt: null,
    rejectionReason: '',
    moduleAccess: {},
    services: ['client'],
    failedLoginCount: 0,
    lockedUntil: null,
    lastLoginAt: null,
    deletedAt: null,
  });

  await recordFromRequest(req, {
    action: 'clientuser.create',
    entity: 'User',
    entityId: String(user._id),
    after: { email: user.email, name: user.name, clientId: client.name },
  });

  // Add the user to each selected project's team as a client representative.
  if (projectIds.length > 0) {
    const teamRows = projectIds.map((pid) =>
      ProjectTeam.create({
        projectId: pid,
        userId: user._id,
        role: 'clientrepresentative',
        addedBy: req.user!.id,
      }),
    );
    await Promise.all(teamRows);
  }

  res.status(201).json({
    ok: true,
    data: {
      client: { id: String(client._id), code: client.code, name: client.name, plant: client.plant },
      user: {
        id: String(user._id),
        email: user.email,
        name: user.name,
        role: user.roleName,
        clientId: String(client._id),
        clientName: client.name,
        projectIds: user.projectIds.map(String),
        isActive: user.isActive,
      },
    },
  });
}

export async function createClientUserController(req: Request, res: Response): Promise<void> {
  const body = req.body as Partial<ICreateClientUserInput>;

  const clientId = String(body.clientId ?? '').trim();
  const name = String(body.name ?? '').trim();
  const email = String(body.email ?? '').toLowerCase().trim();
  const password = String(body.password ?? '');

  if (!clientId || !name || !email || !password) {
    throw errors.validation('clientId, name, email and password are required');
  }
  if (!Types.ObjectId.isValid(clientId)) {
    throw errors.validation('Invalid clientId');
  }

  const client = await Client.findOne({ _id: clientId, deletedAt: null }).exec();
  if (!client) throw errors.notFound('Client not found');

  const existing = await User.findOne({ email, deletedAt: null }).exec();
  if (existing) throw errors.conflict('A user with this email already exists', { email });

  const role = await Role.findOne({ name: 'client' }).exec();
  if (!role) throw errors.internal('Client role not seeded. Run role seed first.');

  const passwordHash = await bcrypt.hash(password, env.bcryptRounds);

  const projectIds = (body.projectIds ?? [])
    .filter(Boolean)
    .map((id) => new Types.ObjectId(String(id)));

  const user = await User.create({
    email,
    name,
    passwordHash,
    roleId: role._id,
    roleName: 'client',
    permissions: [...role.permissions],
    projectScopeAll: false,
    projectIds,
    clientIds: [new Types.ObjectId(clientId)],
    phone: '',
    isActive: true,
    approvalStatus: 'approved',
    approvalBy: null,
    approvalAt: null,
    rejectionReason: '',
    moduleAccess: {},
    services: [],
    failedLoginCount: 0,
    lockedUntil: null,
    lastLoginAt: null,
    deletedAt: null,
  });

  await recordFromRequest(req, {
    action: 'clientuser.create',
    entity: 'User',
    entityId: String(user._id),
    after: { email: user.email, name: user.name, clientId: client.name },
  });

  res.status(201).json({
    ok: true,
    data: {
      id: String(user._id),
      email: user.email,
      name: user.name,
      role: user.roleName,
      clientId: String(client._id),
      clientName: client.name,
      projectIds: user.projectIds.map(String),
      isActive: user.isActive,
    },
  });
}
