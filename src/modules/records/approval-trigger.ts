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
