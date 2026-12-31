import { DataRecord } from './record.model.js';
import { ApprovalInstance } from '../workflow/approval-instance.model.js';

/**
 * CR-26: the procurement department dashboard, cross project.
 *
 * The EPC suite has procurement screens but no department view: open PRs by
 * stage, RFQs awaiting offers, POs pending approval, delayed deliveries,
 * vendor payments pending and the saving against the BOQ budget. This reads
 * the existing registers and the approval engine and folds them into one
 * shape the dashboard screen renders. Nothing here is stored; it is a view.
 */

export interface ProcurementMisRow {
  label: string;
  value: number;
  unit: 'count' | 'rupeesL' | 'days';
}

export interface ProcurementMis {
  scopeLabel: string;
  openPrsByStage: Array<{ stage: string; count: number }>;
  rfqAwaitingOffers: number;
  offersReceived: number;
  poPendingApproval: number;
  delayedItems: number;
  delayedOldestDays: number;
  vendorPaymentsPending: number;
  boqBudget: number;
  poPlaced: number;
  savingVsBoq: number;
  indentRaised: number;
  indentAwaiting: number;
  indentEstValueL: number;
}

const OPEN_PR_STAGES = [
  'Site requirement',
  'BOQ check',
  'Commercial approval',
  'PM approval',
  'Mgmt approval',
  'RFQ sent',
  'Quotes received',
];

export async function computeProcurementMis(params: {
  projectIds: string[] | null; // null = every project in scope
  scopeLabel: string;
}): Promise<ProcurementMis> {
  const filter: Record<string, unknown> = {
    deletedAt: null,
    isActive: true,
  };
  if (params.projectIds !== null) {
    filter.projectId = params.projectIds.length > 0 ? { $in: params.projectIds } : { $in: ['__none__'] };
  }

  const [prs, rfqs, rfqQuotes, pos, boqs, indents, pendingPoChains] = await Promise.all([
    DataRecord.find({ ...filter, typeKey: 'purchase_requirements' }).select('data.stage').exec(),
    DataRecord.find({ ...filter, typeKey: 'rfq_registers' }).select('data.status data.dueDate').exec(),
    DataRecord.find({ ...filter, typeKey: 'rfq_quotes' }).select('data.rfqRef data.status').exec(),
    DataRecord.find({ ...filter, typeKey: 'purchase_orders' })
      .select('data.status data.value data.promised')
      .exec(),
    DataRecord.find({ ...filter, typeKey: 'boq_register', 'data.status': { $nin: ['Rejected', 'Cancelled'] } })
      .select('data.amount data.status')
      .exec(),
    DataRecord.find({ ...filter, typeKey: 'boq_indents' })
      .select('data.status data.estValue')
      .exec(),
    ApprovalInstance.find({
      status: 'pending',
      deletedAt: null,
      entity: 'purchase_orders',
      ...(params.projectIds !== null
        ? { projectId: params.projectIds.length > 0 ? { $in: params.projectIds } : { $in: ['__none__'] } }
        : {}),
    }).countDocuments(),
  ]);

  // Open PRs by stage: any PR that has not passed commercial close.
  const byStage = new Map<string, number>();
  for (const pr of prs) {
    const stage = String(pr.data?.stage ?? '');
    if (stage && OPEN_PR_STAGES.includes(stage)) {
      byStage.set(stage, (byStage.get(stage) ?? 0) + 1);
    }
  }
  const openPrsByStage = OPEN_PR_STAGES.map((stage) => ({
    stage,
    count: byStage.get(stage) ?? 0,
  }));

  // RFQs awaiting offers: any RFQ whose status is before offers land — the
  // register's own ladder (Draft / Ready to issue / Issued) plus the legacy
  // words old rows still carry. Cancelled and Closed RFQs count nowhere.
  const rfqAwaitingOffers = rfqs.filter((r) =>
    ['Draft', 'Ready to issue', 'Issued', 'Not yet issued', 'RFQ issued', 'Awaiting offers'].includes(
      String(r.data?.status ?? ''),
    ),
  ).length;
  // Offers actually received: count distinct rfqRefs that have at least one
  // Received or Under-evaluation quote row.
  const rfqRefsWithQuotes = new Set(
    rfqQuotes
      .filter((q) => ['Received', 'Under evaluation', 'Accepted'].includes(String(q.data?.status ?? '')))
      .map((q) => String(q.data?.rfqRef ?? '')),
  );
  const offersReceived = rfqRefsWithQuotes.size;

  // Delayed: promised in the past and not delivered/closed.
  const now = new Date();
  let delayedItems = 0;
  let delayedOldestDays = 0;
  for (const po of pos) {
    const status = String(po.data?.status ?? '');
    if (['Delivered', 'Closed'].includes(status)) continue;
    const promised = po.data?.promised ? new Date(String(po.data.promised)) : null;
    if (promised && !Number.isNaN(promised.getTime()) && promised.getTime() < now.getTime()) {
      delayedItems += 1;
      const days = Math.floor((now.getTime() - promised.getTime()) / 86_400_000);
      if (days > delayedOldestDays) delayedOldestDays = days;
    }
  }

  // Vendor payments pending: placed PO value not yet delivered/closed — the
  // amount the plant still owes vendors on work in production, in transit or
  // delayed. There is no payment-to-vendor register yet (billing is
  // client-side), so this is a PO-derived figure, labelled as such on the
  // screen. Placed = any PO past "Not started"; pending-pay excludes the
  // settled (delivered/closed) tail.
  const PLACED_STATUSES = [
    'In production',
    'Part received',
    'On track',
    'Delayed',
    'Delivered',
    'Closed',
  ];
  const PENDING_PAY_STATUSES = ['In production', 'Part received', 'On track', 'Delayed'];
  let vendorPaymentsPending = 0;
  let poPlaced = 0;
  for (const po of pos) {
    const status = String(po.data?.status ?? '');
    const value = Number(po.data?.value ?? 0);
    if (PLACED_STATUSES.includes(status)) poPlaced += value;
    if (PENDING_PAY_STATUSES.includes(status)) vendorPaymentsPending += value;
  }

  // Saving vs BOQ budget: approved BOQ value minus everything placed. BOQ
  // rows in approval are counted once, at their approved value.
  let boqBudget = 0;
  for (const row of boqs) {
    if (String(row.data?.status ?? '') === 'Approved') {
      boqBudget += Number(row.data?.amount ?? 0);
    }
  }
  const savingVsBoq = Math.round(boqBudget - poPlaced);

  // Site indents raised against the BOQ: the demand the PO pipeline has not
  // yet converted. Rejected indents were withdrawn, so they count nowhere.
  // The row's estValue is stored in whole rupees (the dialog rounds the
  // live-computed estimate to ₹), so the roll-up sums rupees and the
  // screen-facing figure is converted to ₹L.
  let indentRaised = 0;
  let indentAwaiting = 0;
  let indentEstValueRs = 0;
  for (const row of indents) {
    const status = String(row.data?.status ?? '');
    if (status === 'Rejected') continue;
    indentRaised += 1;
    if (['Draft', 'Submitted'].includes(status)) indentAwaiting += 1;
    indentEstValueRs += Number(row.data?.estValue ?? 0);
  }
  const indentEstValueL = Math.round(indentEstValueRs / 100_000);

  return {
    scopeLabel: params.scopeLabel,
    openPrsByStage,
    rfqAwaitingOffers,
    offersReceived,
    poPendingApproval: pendingPoChains,
    delayedItems,
    delayedOldestDays,
    vendorPaymentsPending: Math.round(vendorPaymentsPending),
    boqBudget: Math.round(boqBudget),
    poPlaced: Math.round(poPlaced),
    savingVsBoq,
    indentRaised,
    indentAwaiting,
    indentEstValueL: Math.round(indentEstValueL),
  };
}
