import { Schema } from 'mongoose';

/**
 * Permission catalogue.
 *
 * One flat list of `module:action` strings. Roles pick from this list; the
 * frontend reads it to build the admin permission matrix.
 *
 * The actions are the same five everywhere: view, create, update, delete,
 * approve. A module that needs a sixth action adds it here, once.
 */
export const ACTIONS = ['view', 'create', 'update', 'delete', 'approve', 'secret'] as const;
export type Action = (typeof ACTIONS)[number];

/** Modules that appear in the permission matrix and in the nav catalogue. */
export const MODULES = [
  'lead',
  'contract',
  'serviceorder',
  'hr',
  'payroll',
  'expense',
  'marketing',
  'calculator',
  'task',
  // Head Office task assign: superadmin/director assign, employees update.
  'ho-task',
  'notification',
  'crm',
  'project',
  'engineering',
  'procurement',
  'compliance',
  'boq',
  'billing',
  'assets',
  'cmms',
  'spares',
  'utilities',
  'quality',
  'she',
  'manpower',
  'sla',
  'omops',
  'dms',
  'workflow',
  'admin',
  // CR-08: the Client Approvals Log. One module so the log's rows and its
  // register permission gate independently of the workflow engine.
  'clientapproval',
  // CR-31: the Client KYC trio (onboarding, organizational KYC, bank details).
  // Lives in the General (backoffice) suite; the three registers gate as one
  // module.
  'clientkyc',
  // CR-02: the two-way client portal surface.
  'portal',
  // CR-XX: simplified client-facing modules — lightweight wrappers over
  // internal records, not separate tables.
  'sitejournal',
  'progress',
  'punchlist',
  'changes',
  'queries',
] as const;
export type Module = (typeof MODULES)[number];

/** Which suite each module belongs to. Drives the suite tabs. */
export const MODULE_SUITE: Record<
  Module,
  'backoffice' | 'client' | 'epc' | 'pmc' | 'eptp' | 'om' | 'shared'
> = {
  lead: 'backoffice',
  contract: 'backoffice',
  serviceorder: 'backoffice',
  hr: 'backoffice',
  payroll: 'backoffice',
  expense: 'backoffice',
  marketing: 'backoffice',
  calculator: 'backoffice',
  task: 'backoffice',
  'ho-task': 'shared',
  notification: 'backoffice',
  crm: 'epc',
  project: 'client',
  engineering: 'eptp',
  procurement: 'client',
  compliance: 'pmc',
  boq: 'epc',
  billing: 'client',
  assets: 'om',
  cmms: 'om',
  spares: 'om',
  utilities: 'om',
  quality: 'client',
  she: 'client',
  manpower: 'shared',
  sla: 'om',
  omops: 'client',
  dms: 'client',
  workflow: 'shared',
  admin: 'shared',
  clientapproval: 'client',
  clientkyc: 'backoffice',
  portal: 'client',
  sitejournal: 'client',
  progress: 'client',
  punchlist: 'client',
  changes: 'client',
  queries: 'client',
};

export const PERMISSIONS: string[] = MODULES.flatMap((module) =>
  ACTIONS.map((action) => `${module}:${action}`),
);

export function permissionOf(module: string, action: Action): string {
  return `${module}:${action}`;
}

export function hasPermission(granted: readonly string[], needed: string): boolean {
  return granted.includes(needed);
}

/** Schema used by validateBody for the role editor. */
export const permissionEntrySchema = new Schema(
  {
    permission: {
      type: String,
      required: true,
      enum: PERMISSIONS,
    },
  },
  { _id: false },
);
