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
    description:
      'A new project enters the system. PM/PMO review, then management sign-off, then CEO approval before it is active (admin creation, client-confirmed).',
    entity: 'project_creation',
    steps: [
      { order: 1, name: 'PM / PMO review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Authorized management sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── CR-30: the four missing procurement flows ─────────────────────
  // Each is its own register row; the chain opens on create and the status
  // syncs back on decision. The PMC payment split lives here: below 100L the
  // PMD sanctions, above the CEO. maxAmount 0 = no ceiling.
  {
    key: 'po_amendment',
    label: 'PO amendment',
    description: 'Amendment to a placed PO: procurement raises, commercial checks, the original approver re-sanctions.',
    entity: 'po_amendments',
    steps: [
      { order: 1, name: 'Procurement check', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial / Finance', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Original PO approver', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  {
    key: 'vendor_payment_release',
    label: 'Vendor payment release',
    description: 'Release of a vendor payment: GRN or work verified, commercial clears, PMD or CEO by amount band.',
    entity: 'vendor_payments',
    steps: [
      { order: 1, name: 'GRN / work verification', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial / Finance', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'PMC PMD (≤ 100L)', role: 'pmcdirector', minAmount: 0, maxAmount: 10_000_000, parallel: false },
      { order: 4, name: 'CEO (> 100L)', role: 'ceo', minAmount: 10_000_001, maxAmount: 0, parallel: false },
    ],
  },

  {
    key: 'advance_payment',
    label: 'Advance payment to vendor',
    description: 'Advance before delivery: bank guarantee checked, CEO sanctions. The guarantee is the risk control.',
    entity: 'advance_payments',
    steps: [
      { order: 1, name: 'Procurement', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial / Finance (bank guarantee checked)', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'CEO', role: 'ceo', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // SOP/PROC/CBG/001 Addendum A: the pre-dispatch module was deleted from the
  // buyer portal (a vendor-side activity), so its chain went with it.

  // SOP/PROC/CBG/001 Addendum A: Raise PO. A PO raised from an approved TBA +
  // CC walks the matrix: commercial/finance checks the budget and vertical,
  // PMD sanctions up to 100L, CEO above — the same band split as vendor
  // payment releases.
  {
    key: 'raise_po',
    label: 'Raise PO',
    description:
      'PO from an approved TBA + CC: procurement verifies, commercial / finance runs the budget and vertical check, then PMD or CEO sanction by the amount band. Reroutes live when the admin edits the chain.',
    entity: 'raise_po',
    steps: [
      { order: 1, name: 'Procurement verification', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial / Finance budget and vertical check', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'PMC PMD sanction (≤ 100L)', role: 'pmcdirector', minAmount: 0, maxAmount: 10_000_000, parallel: false },
      { order: 4, name: 'CEO sanction (> 100L)', role: 'ceo', minAmount: 10_000_001, maxAmount: 0, parallel: false },
    ],
  },

  // ── CR-25: Scope change approval ─────────────────────────────────────
  // A post-onboarding change to service lines. Commercial raises it with a
  // reason and the client addendum; CEO approves. Approval rewrites the
  // project's enabledStages and re-fans the modules out.
  {
    key: 'scope_change_approval',
    label: 'Scope change approval',
    description: 'Change of service lines: commercial verifies, CEO approves. Approval switches the project on/off per service.',
    entity: 'scope_change',
    steps: [
      { order: 1, name: 'Commercial verification', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'CEO approval', role: 'ceo', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── CR-22/23: Onboarding approval ──────────────────────────────────────
  // Commercial raises the onboarding record; this chain gets it to a decision.
  // On approval the record.service hook auto-creates the project from the row
  // (client, plant, service selection) and opens the usual activation chain.
  // No amount band; role-driven at amount 0.
  {
    key: 'onboarding_approval',
    label: 'Onboarding approval',
    description: 'Client onboarding: commercial verifies, Sr VP Commercial / CEO approve. Approval auto-creates the project.',
    entity: 'onboarding',
    steps: [
      { order: 1, name: 'Commercial verification', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Sr VP Commercial / CEO approval', role: 'ceo', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Indent / PR (BOQ Indent Desk) ─────────────────────────────────────
  // Any user with the desk's create right raises an indent / PR row; it then
  // walks this chain: commercial review first, then the CEO / Director
  // sanction. The sanction step's role is pmcdirector so the Director's queue
  // carries it, and the CEO (a platform role) may also act on it. The row's
  // status word is synced on every decision, so the desk's Indents / PR
  // table reads Under approval while in flight and Approved / Rejected /
  // Returned when the chain settles. No amount band: the indent's own value
  // is priced after approval, so the chain is role-driven at 0. A superadmin
  // can retune the steps (role, band, order) on the Approval chains screen;
  // the engine is data-driven.
  {
    key: 'boq_indent',
    label: 'Indent / PR approval',
    description:
      'BOQ indent / purchase requirement raised on the desk. Anyone may raise it; commercial reviews it and it is sanctioned by the CEO / Director. The row reads Under approval in flight, Approved / Rejected / Returned on decision.',
    entity: 'boq_indents',
    steps: [
      { order: 1, name: 'Commercial review', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'CEO / Director sanction', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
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
    entity: 'purchase_requirements',
    steps: [
      // Matrix row 3: Requester -> PM -> Procurement/Management. The requester
      // is the site engineer who raises the material requirement.
      { order: 1, name: 'Requester (site engineer)', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Procurement / Management', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 4: PO ──────────────────────────────────────────────────
  {
    key: 'po_approval',
    label: 'PO approval',
    description: 'Purchase order raised by procurement. Escalates Commercial then Management.',
    entity: 'purchase_orders',
    steps: [
      // Matrix row 4: Procurement -> Commercial/Finance -> Authorized
      // approver, the PMC director.
      { order: 1, name: 'Procurement', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial / Finance', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Authorized approver (PMD)', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 5: Material issue — existing ───────────────────────────
  {
    key: 'material_issue',
    label: 'Material issue',
    description: 'Issue from store. Store/site confirms, then the PM approves the issue.',
    entity: 'material_issue',
    steps: [
      { order: 1, name: 'Store / site confirmation', role: 'storekeeper', minAmount: 0, maxAmount: 0, parallel: false },
      // CR-18 resolved: KEC confirmed the PM approval applies to every
      // material issue row, so the chain is role-driven at band 0.
      { order: 2, name: 'Site / PM approval where required', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 6: DSR ─────────────────────────────────────────────────
  // Client matrix 18.1: the DSR does carry a minimum chain — the site
  // engineer submits the day's report, the PM approves it. (The earlier
  // "DSR is a record" note stood until the client's matrix said otherwise;
  // the matrix now governs.)
  {
    key: 'dsr_approval',
    label: 'DSR approval',
    description: 'Daily site report: site engineer submits, project engineer reviews, project manager approves.',
    entity: 'dsr',
    steps: [
      { order: 1, name: 'Site engineer', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      // Client item 2: a new Project Engineer role owns the technical review
      // step, between the raiser and the PM.
      { order: 2, name: 'Project engineer', role: 'projectengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Project manager', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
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
      { order: 1, name: 'Site / PM', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Commercial', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Finance / Management', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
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
      // CR-17: the client sign-off is the client's own role now, not a KEC
      // staff member certifying on their behalf.
      { order: 3, name: 'Client sign-off where applicable', role: 'clientmgmt', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Matrix row 10: Handover ───────────────────────────────────────────
  {
    key: 'handover_approval',
    label: 'Handover approval',
    description: 'O&M handover. PM and management review before client sign-off.',
    entity: 'handover_acceptance',
    steps: [
      { order: 1, name: 'PM review', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Management sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
      // CR-16: the acknowledgment is the client's own role, not the CEO
      // certifying on their behalf.
      { order: 3, name: 'Client acknowledgment', role: 'clientmgmt', minAmount: 0, maxAmount: 0, parallel: false },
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
    entity: 'goods_receipts',
    steps: [
      { order: 1, name: 'Store keeper posts GRN', role: 'storekeeper', minAmount: 0, maxAmount: 0, parallel: false },
      // The PM step is the one that books the receipt: approval closes the
      // chain, syncRecordStatus flips the GRN to Accepted, and the PO
      // roll-up counts it toward the PO's received quantity (and closes the
      // PO when fully received).
      { order: 2, name: 'PM accepts receipt', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Document publication — existing ───────────────────────────────────
  {
    key: 'document_publication',
    label: 'Document publication',
    description: 'Publish a controlled document to its distribution list. Compliance reviews, the PM approves every publication.',
    entity: 'document_publication',
    steps: [
      { order: 1, name: 'Compliance review', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      // CR-18 resolved: KEC confirmed the PM approval applies to every
      // publication row, so the chain is role-driven at band 0.
      { order: 2, name: 'PM approves publication', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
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
    entity: 'ncr_register',
    steps: [
      { order: 1, name: 'QA/QC verification', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM acceptance', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Director closure sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── ITP hold point sign-off ────────────────────────────────────────────
  // A hold point cannot be passed without inspection. QA/QC inspects, the
  // client (clientengineer) witnesses, then the director signs off.
  {
    key: 'itp_hold_point',
    label: 'ITP hold point sign-off',
    description: 'Inspection and test plan hold point: inspect, client witness, director sign-off.',
    entity: 'itp_plans',
    steps: [
      { order: 1, name: 'QA/QC inspection', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Client witness', role: 'clientengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Director sign-off', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Performance test witness ───────────────────────────────────────────
  // CR-17: the client witnesses each guarantee parameter, then the PM
  // accepts the result. No amount band; role-driven.
  {
    key: 'pre_dispatch_inspection',
    label: 'Pre-dispatch inspection',
    description: 'QA/QC inspection at the vendor works, then PM approval to dispatch clearance (MDDC).',
    entity: 'dispatch_clearances',
    steps: [
      { order: 1, name: 'QA/QC inspection at vendor works', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM approval', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },
  {
    key: 'performance_test',
    label: 'Performance test witness',
    description: 'Guarantee parameter test: engineer records the result, client witnesses, PM accepts.',
    entity: 'performance_tests',
    steps: [
      { order: 1, name: 'Engineering test record', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Client witness', role: 'clientengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'PM acceptance', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Drawing / document approval (CR-05) ────────────────────────────────
  // Engineer submits with a revision, PM releases, the client engineer gives
  // the A/B/C/D review code. C (Returned) auto-creates a resubmission task
  // and the new revision is a new row — the old revision is kept. The
  // transmittal log row closes with the decision. No amount band; role-driven.
  {
    key: 'drawing_approval',
    label: 'Drawing / document approval',
    description: 'Drawing or document release: engineer submits, PM releases, client review code A/B/C/D.',
    entity: 'drawing',
    steps: [
      { order: 1, name: 'Engineer submit (revision)', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM review and release', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Client review code', role: 'clientengineer', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Document Control Index approval (KEC spec, Critical) ──────────────
  // A DCI row (master, datasheet, calculation, as-built, SOP, O&M) goes
  // through the document controller first, then PM release, then the client
  // review code. No amount band; role-driven. The client step is dropped
  // automatically when the project's clientApprovalsEnabled switch is off,
  // and every client decision still lands on the client_approvals log.
  {
    key: 'dci_approval',
    label: 'Document control index approval',
    description: 'DCI row release: document control review, PM release, client review code A/B/C/D.',
    entity: 'document',
    steps: [
      { order: 1, name: 'Document control review', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM review and release', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Client review code', role: 'clientengineer', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Schedule milestone release (site/process engineer -> PM -> procurement) ─
  // The engineer raises the milestone row; the PM approves it (the approval
  // lands in the PM's notification queue). A cleared chain hands the
  // documents to procurement, which raises the purchase requirement.
  {
    key: 'milestone_release',
    label: 'Schedule milestone release',
    description: 'Milestone raised by the site / process engineer, approved by the PM; on approval the row is released to procurement for purchase requirement.',
    entity: 'schedule_milestones',
    steps: [
      { order: 1, name: 'Process engineer raise', role: 'projectengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Project manager approval', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── Milestone completion & certification (CR-06) ───────────────────────
  // PM marks complete with evidence, the PMC director confirms, the client
  // certifies (approve / return). On certification the linked payment
  // milestone moves to "Due" and commercial can invoice. No amount band;
  // role-driven.
  {
    key: 'milestone_certification',
    label: 'Milestone completion & certification',
    description: 'Milestone complete: PM evidences, PMC director confirms, client certifies. Certified milestones move payment to Due.',
    entity: 'schedule_milestones',
    steps: [
      { order: 1, name: 'PM completion claim (evidence)', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PMC director confirmation', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Client certification', role: 'clientmgmt', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── As-built & handover (KEC spec, Critical) ─────────────────────────
  // The as-built is the final revision of a drawing at handover. QA/QC
  // verifies the issue is against the current IFC revision, PM confirms
  // handover readiness, and the client certifies. No amount band; role-driven.
  {
    key: 'as_built_approval',
    label: 'As-built approval',
    description: 'As-built final revision: QA/QC verifies against current IFC, PM confirms handover, client certifies.',
    entity: 'as_built',
    steps: [
      { order: 1, name: 'QA/QC verification (vs current IFC)', role: 'compliance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM handover confirmation', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Client certification', role: 'clientmgmt', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── RFI / technical query closure (KEC spec, High) ────────────────────
  // The RFI owner answers, PM reviews the response, and the raiser closes
  // it. Closure must be by the raiser or the PM, not by the answerer —
  // self-closure is a hole. No amount band; role-driven.
  {
    key: 'rfi_closure',
    label: 'RFI closure',
    description: 'RFI answer and closure: owner answers, PM reviews, raiser closes.',
    entity: 'rfi_register',
    steps: [
      { order: 1, name: 'Owner answer', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'PM review of response', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 3, name: 'Raiser closure', role: 'siteengineer', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── HSE permit to work ─────────────────────────────────────────────────
  // Issued by the site engineer, who owns the she module. The chain above
  // the issuer verifies the controls before the permit goes active.
  {
    key: 'hse_permit',
    label: 'HSE permit to work',
    description: 'Permit to work clearance before high-risk activity begins.',
    entity: 'hse_permits',
    steps: [
      { order: 1, name: 'PM review of controls', role: 'projectmanager', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Management sanction', role: 'pmcdirector', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },

  // ── CR-28: vendor onboarding ─────────────────────────────────────────
  // A proposed vendor walks Finance (GSTIN and bank verification), then the
  // Procurement Head. No rupee amount — the chain is role-driven at 0.
  // Approval auto-creates the Vendor master row from the onboarding fields
  // (the hook is in act(), next to the onboarding auto-create).
  {
    key: 'vendor_onboarding',
    label: 'Vendor onboarding',
    description:
      'CR-28: onboarding a new vendor. Finance verifies GSTIN and bank, Procurement Head approves; the vendor is opened in the Vendor master.',
    entity: 'vendor_onboarding',
    steps: [
      { order: 1, name: 'Finance verification of GSTIN and bank', role: 'commercialfinance', minAmount: 0, maxAmount: 0, parallel: false },
      { order: 2, name: 'Procurement Head approval', role: 'procurement', minAmount: 0, maxAmount: 0, parallel: false },
    ],
  },
];
