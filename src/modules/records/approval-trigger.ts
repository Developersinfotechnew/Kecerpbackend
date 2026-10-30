import { logger } from '../../core/logger/index.js';
import type { IRecord } from './record.model.js';
import { start } from '../workflow/workflow.service.js';
import type { Priority } from '../workflow/approval-instance.model.js';

/**
 * Bridges the record engine and the approval chain engine.
 *
 * The record engine knows how to store a row; the workflow engine knows how to
 * run a chain. This file is the one place that says "this record type enters
 * this approval chain on create". Loose coupling: adding a new trigger is one
 * map entry, not a change to either engine.
 *
 * Amount units: the record stores the value in lakhs (₹L); the workflow
 * bands are in rupees. The multiplier below converts.
 */

interface TriggerSpec {
  /** Workflow key this record type starts. */
  workflowKey: string;
  /** Field whose value drives the amount band. */
  amountField: string;
  /** Rupees per one unit of the stored field value. */
  toRupees: number;
}

const TRIGGERS: Record<string, TriggerSpec> = {
  purchase_requirements: {
    workflowKey: 'purchase_requirement',
    amountField: 'value',
    toRupees: 100_000,
  },
  purchase_orders: {
    workflowKey: 'po_approval',
    amountField: 'value',
    toRupees: 100_000,
  },
  boq_register: {
    workflowKey: 'boq_approval',
    amountField: 'amount',
    toRupees: 100_000,
  },
  ra_bills: {
    workflowKey: 'ra_bill',
    amountField: 'value',
    toRupees: 100_000,
  },
  // A permit has no monetary value. The chain is role-driven; the amount
  // resolves to 0 and every band with minAmount 0 applies.
  hse_permits: {
    workflowKey: 'hse_permit',
    amountField: 'value',
    toRupees: 0,
  },
  // NCR / CAR: QA/QC raises it, PM accepts the corrective action, the director
  // verifies closure. No amount band; role-driven.
  ncr_register: {
    workflowKey: 'ncr_closure',
    amountField: 'value',
    toRupees: 0,
  },
  // ITP hold point: QA/QC inspects, the client (director) witnesses and signs
  // off. No amount band; role-driven.
  itp_plans: {
    workflowKey: 'itp_hold_point',
    amountField: 'value',
    toRupees: 0,
  },
  // Performance test: engineer records, client witnesses, PM accepts.
  performance_tests: {
    workflowKey: 'performance_test',
    amountField: 'value',
    toRupees: 0,
  },
  // CR-06: milestone completion & certification. PM claims, director confirms,
  // client certifies. Neither register carries a rupee value, so the chain
  // is role-driven at amount 0.
  schedule_milestones: {
    workflowKey: 'milestone_certification',
    amountField: 'value',
    toRupees: 0,
  },
  payment_milestones: {
    workflowKey: 'milestone_certification',
    amountField: 'amount',
    toRupees: 100_000,
  },
  // CR-22/23: onboarding approval. Commercial verifies, CEO approves. The
  // chain has no rupee amount (role-driven); completing it auto-creates the
  // project from the row's fields and service selection.
  onboarding: {
    workflowKey: 'onboarding_approval',
    amountField: 'contractValue',
    toRupees: 100_000,
  },
  // CR-25: scope change. No rupee amount (role-driven); the chain's final
  // approval rewrites the project's enabledStages.
  scope_change: {
    workflowKey: 'scope_change_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // Document Control Index row: document control review, PM release, client
  // review code. No rupee amount (role-driven) at amount 0.
  dci_documents: {
    workflowKey: 'dci_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // KEC Engineering Management mapping: the drawing register had its flow
  // but no trigger, so the chain could never open from a row. Fixed here.
  drawing_register: {
    workflowKey: 'drawing_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // As-built final revision: QA/QC verifies, PM confirms handover, client
  // certifies. No rupee amount (role-driven).
  as_built: {
    workflowKey: 'as_built_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // RFI / technical query: owner answers, PM reviews, raiser closes.
  rfi_register: {
    workflowKey: 'rfi_closure',
    amountField: 'value',
    toRupees: 0,
  },
  // CR-30: the four missing procurement flows. The vendor payment band is
  // rupee-driven (PMD to 100L, CEO above); the rest are role-driven.
  po_amendments: {
    workflowKey: 'po_amendment',
    amountField: 'valueChange',
    toRupees: 100_000,
  },
  vendor_payments: {
    workflowKey: 'vendor_payment_release',
    amountField: 'amount',
    toRupees: 100_000,
  },
  advance_payments: {
    workflowKey: 'advance_payment',
    amountField: 'amount',
    toRupees: 100_000,
  },
  // SOP/PROC/CBG/001 Addendum A: Raise PO. The value field drives the band
  // split; above 100L the CEO step applies, below it the PMD sanctions.
  raise_po: {
    workflowKey: 'raise_po',
    amountField: 'value',
    toRupees: 100_000,
  },
};

/**
 * Records the priority of the document onto the chain, so the queue can show
 * which items are urgent without opening the record. Present on registers
 * that carry a priority field (purchase_requirements); absent elsewhere.
 */
export function recordPriority(record: Pick<IRecord, 'data'> | null | undefined): Priority | undefined {
  const raw = record?.data?.priority;
  if (typeof raw !== 'string' || !raw) return undefined;
  const p = raw.toLowerCase();
  return p === 'high' ? 'High' : p === 'low' ? 'Low' : 'Medium';
}

/** Record types that open an approval chain. Exported so the boot backfill
 * reuses the same mapping instead of hardcoding it a second time. */
export const TRIGGER_TYPE_KEYS = Object.keys(TRIGGERS);
export const TRIGGER_SPECS = TRIGGERS;

/**
 * Starts the approval chain for a newly created record, if the type maps to
 * one. Returns the instance id ('' when the chain auto-approved or no chain
 * applies) so the caller can persist it on the record.
 *
 * Never throws into the create path: an approval-engine hiccup must not
 * prevent the record from being written. It logs and returns ''.
 */
export async function startApprovalForRecord(
  record: IRecord,
  typeKey: string,
  requestedBy: string,
  requestedByEmail: string,
): Promise<string> {
  const spec = TRIGGERS[typeKey];
  if (!spec) return '';

  const raw = record.data?.[spec.amountField];
  const amount = (typeof raw === 'number' ? raw : Number(raw ?? 0)) * spec.toRupees;
  const safeAmount = Number.isFinite(amount) && amount >= 0 ? amount : 0;

  try {
    const result = await start({
      workflowKey: spec.workflowKey,
      entity: typeKey,
      entityId: record.ref,
      projectId: record.projectId ? String(record.projectId) : null,
      amount: safeAmount,
      requestedBy,
      requestedByEmail,
      priority: recordPriority(record),
    });
    // CR-30: when a chain opens on one of the four procurement request
    // registers, mark the row "Under approval" so the register shows it is
    // parked with the chain. The original four keep their own pending word.
    if (
      result.id &&
      (typeKey === 'po_amendments' ||
        typeKey === 'vendor_payments' ||
        typeKey === 'advance_payments' ||
        typeKey === 'raise_po')
    ) {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Under approval' };
      await record.save();
    }

    logger.info(
      { ref: record.ref, workflowKey: spec.workflowKey, status: result.status, totalSteps: result.totalSteps },
      'record approval chain started',
    );
    return result.id;
  } catch (err) {
    logger.warn({ ref: record.ref, workflowKey: spec.workflowKey, err: String(err) }, 'failed to start approval chain');
    return '';
  }
}
