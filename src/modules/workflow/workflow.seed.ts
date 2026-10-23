/**
 * Seed approval chains.
 *
 * These are the chains the demo needs, expressed as data. A new transaction
 * type needs a new row here, never new code.
 *
 * Amount bands are in rupees. A band with `maxAmount: 0` has no ceiling.
 */

export interface WorkflowSeed {
  key: string;
  label: string;
  description: string;
  entity: string;
  steps: Array<{
    order: number;
    name: string;
    role: string;
    minAmount: number;
    maxAmount: number;
    parallel: boolean;
  }>;
}

export const WORKFLOW_SEED: WorkflowSeed[] = [
  // ── Matrix row 1: Project Creation ──────────────────────────────────────
  {
    key: 'project_creation',
    label: 'Project creation',
    description: 'A new project enters the system. PM/P MO signs off before it is active.',
    entity: 'project_creation',
    steps: [
      { order: 1, name: 'PM / PMO review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Authorized management sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 2: BOQ ─────────────────────────────────────────────────
  {
    key: 'boq_approval',
    label: 'BOQ approval',
    description: 'Engineering submits BOQ. Commercial and management review before release.',
    entity: 'boq',
    steps: [
      { order: 1, name: 'Engineering submit', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial review', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'PM / authorized management sanction', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 3: PR (purchase requirement) — existing ───────────────
  {
    key: 'purchase_requirement',
    label: 'PR approval',
    description: 'Procurement raises a PR. Commercial/Finance reviews first, then PM, then Management by value.',
    entity: 'purchase_requirement',
    steps: [
      { order: 1, name: 'Commercial / Finance review', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Procurement / Management award', role: 'procurement', minAmount: 1_000_000, maxAmount: 0, parallel: false },
      { order: 4, name: 'Director sanction', role: 'pmcdirector', minAmount: 10_000_000, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 4: PO ──────────────────────────────────────────────────
  {
    key: 'po_approval',
    label: 'PO approval',
    description: 'Purchase order raised by procurement. Escalates Commercial then Management.',
    entity: 'po',
    steps: [
      { order: 1, name: 'Commercial / Finance review', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Authorized approver', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 5: Material issue — existing ───────────────────────────
  {
    key: 'material_issue',
    label: 'Material issue',
    description: 'Issue from store. PM approves above-BOQ issues.',
    entity: 'material_issue',
    steps: [
      { order: 1, name: 'Store / site confirmation', role: 'storekeeper', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM approval where required', role: 'projectmanager', minAmount: 1, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 6: DSR ─────────────────────────────────────────────────
  {
    key: 'dsr_approval',
    label: 'DSR approval',
    description: 'Daily site report sign-off. Site engineer confirms, PM approves.',
    entity: 'dsr',
    steps: [
      { order: 1, name: 'Site engineer confirmation', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Project manager approval', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 7: Variation ───────────────────────────────────────────
  {
    key: 'variation_approval',
    label: 'Variation approval',
    description: 'Scope or design variation. PM and commercial review, management sanctions.',
    entity: 'variation',
    steps: [
      { order: 1, name: 'PM review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial / Finance impact check', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Management sanction', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 8: RA / Billing — existing ────────────────────────────
  {
    key: 'ra_bill',
    label: 'RA / billing approval',
    description: 'Running account bill from contractor. Multi-stage by value.',
    entity: 'ra_bill',
    steps: [
      { order: 1, name: 'Site measurement verification', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial review', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Finance / Management release', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 9: Commissioning ───────────────────────────────────────
  {
    key: 'commissioning_approval',
    label: 'Commissioning approval',
    description: 'Commissioning lead and PM review; client sign-off where applicable.',
    entity: 'commissioning',
    steps: [
      { order: 1, name: 'Commissioning lead check', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Client sign-off where applicable', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 10: Handover ───────────────────────────────────────────
  {
    key: 'handover_approval',
    label: 'Handover approval',
    description: 'O&M handover. PM and management review before client sign-off.',
    entity: 'handover',
    steps: [
      { order: 1, name: 'PM review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Management sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Client acknowledgment', role: 'ceo', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 11: Closure ────────────────────────────────────────────
  {
    key: 'closure_approval',
    label: 'Project closure',
    description: 'Final project closure. PM and finance clear, PMO / management certifies.',
    entity: 'closure',
    steps: [
      { order: 1, name: 'PM clearance', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Finance clearance', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'PMO / Management certification', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Goods receipt — existing ──────────────────────────────────────────
  {
    key: 'goods_receipt',
    label: 'Goods receipt',
    description: 'GRN posting against a purchase order.',
    entity: 'goods_receipt',
    steps: [
      { order: 1, name: 'Store keeper posts GRN', role: 'storekeeper', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Document publication — existing ───────────────────────────────────
  {
    key: 'document_publication',
    label: 'Document publication',
    description: 'Publish a controlled document to its distribution list.',
    entity: 'document',
    steps: [
      { order: 1, name: 'Compliance review', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM approves publication', role: 'projectmanager', minAmount: 1, maxAmount: 0, parallel: false },
    ],
  },

  // ── NCR / CAR closure ──────────────────────────────────────────────────
  // An open NCR blocks handover and closure, so its corrective action must
  // be verified before it is closed. QA/QC raises it, PM accepts the action,
  // the director verifies closure.
  {
    key: 'ncr_closure',
    label: 'NCR / CAR closure',
    description: 'Corrective action verification before an NCR or CAR is closed.',
    entity: 'ncr',
    steps: [
      { order: 1, name: 'QA/QC verification', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM acceptance', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Director closure sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── ITP hold point sign-off ────────────────────────────────────────────
  // A hold point cannot be passed without inspection. QA/QC inspects, the
  // client (represented by the director) witnesses and signs off.
  {
    key: 'itp_hold_point',
    label: 'ITP hold point sign-off',
    description: 'Inspection and test plan hold point: inspect, witness, sign off.',
    entity: 'itp',
    steps: [
      { order: 1, name: 'QA/QC inspection', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Client / director witness and sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── HSE permit to work ─────────────────────────────────────────────────
  // Issued by the site engineer, who owns the she module. The chain above
  // the issuer verifies the controls before the permit goes active.
  {
    key: 'hse_permit',
    label: 'HSE permit to work',
    description: 'Permit to work clearance before high-risk activity begins.',
    entity: 'hse_permit',
    steps: [
      { order: 1, name: 'PM review of controls', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Management sanction', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },
];
