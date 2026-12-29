import { MODULES, PERMISSIONS } from './permissions.js';

/**
 * Role catalogue seed.
 *
 * Lives here rather than in scripts/seed.ts because the roles are not only
 * seeded once — the app syncs them on every boot so that a role added by an
 * operator to the codebase shows up without a manual seed run. See
 * seed-sync.ts.
 */

export interface RoleSeed {
  name: string;
  label: string;
  description: string;
  projectScopeAll: boolean;
  approvalLimit: number;
  permissions: string[];
}

export const ROLES: RoleSeed[] = [
  {
    // CR-01: client-facing approval step, technical sub-type. A client
    // engineer reviews drawings, ITP points and daily progress for their own
    // projects only. Project-scope comes from the project team; costs,
    // margins and vendor data stay invisible — those modules are not granted
    // here by design.
    name: 'clientengineer',
    label: 'Client Engineer',
    description: 'Client technical reviewer: drawings, ITP witness, daily progress, milestones. Own projects only.',
    projectScopeAll: false,
    approvalLimit: 0,
    permissions: [
      'project:view',
      'workflow:view', 'workflow:create', 'workflow:approve',
      'engineering:view',
      'quality:view',
      'dms:view',
      'clientapproval:view', 'clientapproval:create', 'clientapproval:update',
      'portal:view',
    ],
  },
  {
    // CR-01: client-facing approval step, final-sanction sub-type. The
    // client's management sign-off — the last step of the flows in CR-04.
    // Slightly wider: reads the commercial position of their own bill so a
    // certification or bill sign-off is informed, but still never other
    // clients, never KEC internal approvals.
    name: 'clientmgmt',
    label: 'Client Management',
    description: 'Client final sanction: milestone certification, handover acknowledgment, bill sign-off. Own projects only.',
    projectScopeAll: false,
    approvalLimit: 0,
    permissions: [
      'project:view',
      'workflow:view', 'workflow:create', 'workflow:approve',
      'billing:view',
      'clientapproval:view', 'clientapproval:create', 'clientapproval:update',
      'portal:view',
    ],
  },
  {
    name: 'superadmin',
    label: 'Super Admin',
    description: 'Approves user logins and manages roles. User creation is the developer panel’s job.',
    projectScopeAll: true,
    approvalLimit: Number.MAX_SAFE_INTEGER,
    // admin:create is intentionally absent: user creation belongs to the developer panel.
    // Super admin reviews and approves accounts the developer creates.
    permissions: PERMISSIONS.filter((p) => p !== 'admin:create'), // includes admin:delete
  },
  {
    name: 'ceo',
    label: 'CEO',
    description: 'Sees every project and every branch. Approves without limit.',
    projectScopeAll: true,
    approvalLimit: Number.MAX_SAFE_INTEGER,
    permissions: PERMISSIONS.filter((p) => !p.startsWith('admin:delete')),
  },
  {
    name: 'pmcdirector',
    label: 'PMC Project Director',
    description: 'Branch head. Two projects, high approval limit.',
    projectScopeAll: false,
    approvalLimit: 20_000_000,
    permissions: [
      'crm:view', 'project:view', 'project:update', 'project:approve',
      'procurement:view', 'procurement:approve', 'compliance:view',
      'compliance:approve', 'boq:view', 'boq:approve', 'dms:view',
      'dms:approve', 'workflow:view', 'workflow:create', 'workflow:approve', 'sla:view',
      // The director reviews the plan's baseline — same planner save path as
      // the PM, so the WBS mirror needs the engineering grants (see the
      // projectmanager entry's note on why the mirror crosses into engineering).
      'engineering:view', 'engineering:create', 'engineering:update', 'engineering:delete',
      // Head Office task assign: the director assigns tasks head-office-wide.
      'ho-task:view', 'ho-task:create', 'ho-task:update',
      'manpower:view', 'she:view', 'she:approve',
      // CR-31: the Client KYC trio (onboarding, organizational KYC, bank
      // details) is a PMC-suite register; the director reviews and amends it.
      'clientkyc:view', 'clientkyc:update',
    ],
  },
  {
    name: 'projectmanager',
    label: 'Project Manager',
    description: 'Owns one project end to end. Mid approval limit.',
    projectScopeAll: false,
    approvalLimit: 5_000_000,
    permissions: [
      // project:create covers the planner's first save: a project with no
      // saved plan yet needs a new project_planner row, which is a record
      // create on the 'project' module. Without it the PM's first Excel
      // upload can never persist (403 on the create, updates to existing
      // rows were the only thing allowed).
      // engineering:* — the planner save also mirrors the full task tree
      // into the WBS register (the DSR main-task / sub-task dropdowns read
      // that register, project-scoped) and deactivates mirror rows whose
      // task left the plan. Without these the mirror's writes 403 and the
      // WBS — and hence the DSR task lists — stay hand-seeded instead of
      // following the plan.
      'engineering:view', 'engineering:create', 'engineering:update', 'engineering:delete',
      'crm:view', 'project:view', 'project:create', 'project:update', 'project:approve',
      'procurement:view', 'procurement:create', 'procurement:update',
      'procurement:approve', 'compliance:view', 'compliance:update',
      'boq:view', 'boq:create', 'boq:update', 'dms:view', 'dms:create',
      'workflow:view', 'workflow:create', 'workflow:approve', 'sla:view', 'manpower:view',
      'billing:view', 'billing:create', 'billing:update',
      'omops:view', 'cmms:view', 'she:view', 'she:approve',
      'task:view', 'task:create', 'task:update', 'task:approve',
      // Head Office task assign: the PM sees and updates their own tasks.
      'ho-task:view', 'ho-task:update',
      // CR-31: the PM maintains the client KYC trio for their project.
      'clientkyc:view', 'clientkyc:create', 'clientkyc:update', 'clientkyc:delete',
    ],
  },
  {
    name: 'siteengineer',
    label: 'Site Engineer',
    description: 'Site execution. Raises requirements, logs daily reports. Sees all active projects.',
    projectScopeAll: true,
    approvalLimit: 0,
    permissions: [
      'project:view', 'procurement:view', 'procurement:create',
      'boq:view', 'boq:create', 'boq:update', 'omops:view', 'omops:create', 'omops:update',
      'cmms:view', 'cmms:create', 'cmms:update', 'quality:view',
      'quality:create', 'she:view', 'she:create', 'dms:view',
      'ho-task:view', 'ho-task:update',
      'workflow:view', 'workflow:create',
      // DSR reviewer: the planner's WBS mirror drives the DSR task lists,
      // and the mirror needs all four engineering grants (create/update for
      // new/changed rows, delete to deactivate dropped tasks).
      'engineering:view', 'engineering:create', 'engineering:update', 'engineering:delete',
    ],
  },
  {
    // Daily site report (client item 2): the technical reviewer between the
    // site engineer who raises the report and the PM who owns it. The DSR
    // chain runs site engineer -> project engineer -> project manager, and
    // the % completion the engineer typed lands on the plan when this step
    // approves. Project-scoped like the site engineer's own work.
    name: 'projectengineer',
    label: 'Project Engineer',
    description: 'Technical reviewer: DSR reports between the site engineer and the PM, plus drawing and ITP review on own projects.',
    projectScopeAll: false,
    approvalLimit: 0,
    permissions: [
      'project:view',
      // Second DSR reviewer — same WBS-mirror reason as the site engineer.
      'engineering:view', 'engineering:create', 'engineering:update', 'engineering:delete',
      'quality:view',
      'omops:view', 'omops:create', 'omops:update',
      'dms:view',
      'ho-task:view', 'ho-task:update',
      'workflow:view', 'workflow:create', 'workflow:approve',
    ],
  },
  {
    name: 'procurement',
    label: 'Procurement',
    description: 'Runs RFQ, vendor offers and purchase orders.',
    projectScopeAll: false,
    approvalLimit: 2_500_000,
    permissions: [
      'procurement:view', 'procurement:create', 'procurement:update',
      'procurement:approve', 'project:view', 'boq:view', 'dms:view',
      'ho-task:view', 'ho-task:update',
      'spares:view', 'workflow:view', 'workflow:create', 'workflow:approve',
    ],
  },
  {
    name: 'storekeeper',
    label: 'Store Keeper',
    description: 'Goods receipt, stock, issue and return.',
    projectScopeAll: false,
    approvalLimit: 0,
    permissions: [
      'spares:view', 'spares:create', 'spares:update', 'procurement:view',
      'ho-task:view', 'ho-task:update',
      'project:view', 'workflow:view', 'workflow:create',
    ],
  },
  {
    name: 'commercialfinance',
    label: 'Commercial and Finance',
    description: 'Costing, billing, collection and reports.',
    projectScopeAll: true,
    approvalLimit: 10_000_000,
    permissions: [
      'project:view', 'procurement:view', 'boq:view', 'sla:view',
      'billing:view', 'billing:create', 'billing:update', 'billing:approve',
      'sla:update', 'dms:view', 'dms:create', 'workflow:view', 'workflow:create',
      'ho-task:view', 'ho-task:update',
      'workflow:approve', 'manpower:view',
    ],
  },
  {
    name: 'compliance',
    label: 'Compliance and Documentation',
    description: 'Compliance registers and document control.',
    projectScopeAll: true,
    approvalLimit: 0,
    permissions: [
      'compliance:view', 'compliance:create', 'compliance:update',
      'dms:view', 'dms:create', 'dms:update', 'dms:approve',
      'project:view', 'workflow:view', 'workflow:create',
      'ho-task:view', 'ho-task:update',
      'she:view', 'she:create', 'she:approve',
    ],
  },
  {
    name: 'hr',
    label: 'HR',
    description: 'Manpower roster, attendance and competency.',
    projectScopeAll: true,
    approvalLimit: 0,
    permissions: [
      'manpower:view',
      'manpower:create',
      'manpower:update',
      'project:view',
      'hr:view',
      'hr:create',
      'hr:update',
      'hr:approve',
      'task:view',
      'task:create',
      'ho-task:view', 'ho-task:update',
      'expense:view',
      'expense:approve',
    ],
  },
  {
    // Module A to L of the Back-Office & Integration ERP, Rev 0. The Back Office
    // is the corporate layer that wins the client, signs the contract and hands
    // a validated Service Order to the verticals, so it needs the full
    // back-office set and nothing from the vertical suites.
    name: 'backoffice',
    label: 'General',
    description: 'Corporate layer: CRM, contracts, scope allotment, HR, expenses, tasks.',
    projectScopeAll: true,
    approvalLimit: 2_000_000,
    permissions: [
      'lead:view', 'lead:create', 'lead:update',
      'contract:view', 'contract:create', 'contract:update', 'contract:approve',
      'serviceorder:view', 'serviceorder:create', 'serviceorder:update',
      'hr:view', 'hr:create', 'hr:update',
      'expense:view', 'expense:create', 'expense:update',
      'marketing:view', 'marketing:create', 'marketing:update', 'marketing:approve',
      // The CRM pipeline (pre-ERP): the General role runs it end to end.
      'crm:view', 'crm:create', 'crm:update', 'crm:approve',
      // CR-31: the Client KYC trio is raised and kept current by the
      // General layer that owns onboarding; PMC reviews it.
      'clientkyc:view', 'clientkyc:create', 'clientkyc:update', 'clientkyc:delete',
      'calculator:view', 'calculator:create',
      'task:view', 'task:create', 'task:update',
      'notification:view',
      'ho-task:view', 'ho-task:update',
      'project:view', 'dms:view', 'dms:create', 'workflow:view', 'workflow:create',
    ],
  },
  {
    // CR-02: the Client Portal surface. A client representative logs in here
    // and sees only the projects and data tied to their client account.
    // Full access to their own project updates, site gallery, and any approvals
    // shared with them.
    name: 'client',
    label: 'Client Representative',
    description: 'Client portal: project overview, documents, billing, quality, safety and approvals for own projects.',
    projectScopeAll: false,
    approvalLimit: 0,
    permissions: [
      'project:view',
      'billing:view',
      'dms:view',
      'quality:view',
      'she:view',
      'sla:view',
      'clientapproval:view', 'clientapproval:update',
      'notification:view',
      // CR-XX: client-facing simplified modules
      'sitejournal:view',
      'progress:view',
      'punchlist:view',
      'changes:view',
      'queries:view',
    ],
  },
  {
    name: 'developer',
    label: 'Developer',
    description: 'Creates user accounts and approves logins. Reads every module. No write to business modules.',
    projectScopeAll: true,
    approvalLimit: 0,
    permissions: [
      ...MODULES.map((m) => `${m}:view`),
      'admin:view',
      'admin:create',
      'admin:update',
      'admin:approve',
    ],
  },
];
