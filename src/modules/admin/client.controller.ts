import type { Request, Response } from 'express';
import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import { recordFromRequest } from './audit.service.js';
import { Client, type IClient } from './client.model.js';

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

const SERVICES = ['backoffice', 'epc', 'pmc', 'eptp', 'om'] as const;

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
