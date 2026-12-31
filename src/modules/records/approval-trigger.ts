import { logger } from '../../core/logger/index.js';
import type { IRecord } from './record.model.js';
import { start } from '../workflow/workflow.service.js';
import { DataRecord } from './record.model.js';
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
  /**
   * Optional per-record override: some registers run more than one chain, and
   * which one depends on a field the row carries. Returns a different
   * workflowKey for this record, or undefined to keep the spec's default.
   */
  route?: (record: Pick<IRecord, 'data'>) => string | undefined;
}

const TRIGGERS: Record<string, TriggerSpec> = {
  purchase_requirements: {
    workflowKey: 'purchase_requirement',
    amountField: 'value',
    toRupees: 100_000,
    // Three routes off the same register, decided by what the row carries:
    //
    // 1. Tied to an existing BQ line AND raised off a DSR (both dsrRef and
    //    boqRef set): the DSR sign-off ladder — site engineer, project
    //    engineer, PM — which graduates the requirement into that BQ line
    //    when the chain clears (createBoqLineFromRequirement).
    //
    // 2. No BQ line at all (boqRef empty — the equipment is not in the BOQ
    //    yet, i.e. an **indent** / equipment requirement): it rides the
    //    **BOQ approval flow** (site engineer -> commercial / finance ->
    //    PM director). This is deliberate — the standard PR chain has no
    //    commercial/finance step, so an indent would skip commercial and
    //    the operator asked for the BOQ flow instead, so commercial
    //    actually reviews it. After it clears it proceeds through the
    //    normal PR -> RFQ -> PO pipeline, exactly like a normal BOQ line.
    //
    // 3. Tied to a BQ line but not raised off a DSR: the standard PR chain
    //    (site engineer -> PM -> procurement / management).
    route: (rec) => {
      const dsr = String(rec.data?.dsrRef ?? '').trim();
      const boq = String(rec.data?.boqRef ?? '').trim();
      if (dsr !== '' && boq !== '') return 'dsr_approval';
      if (boq === '') return 'boq_approval';
      return undefined;
    },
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
  // BOQ Indent Desk: an indent row raised on the desk — or graduated from an
  // approved equipment requirement — opens its commercial -> CEO / Director
  // chain the moment it is created, the same rule purchase requirements
  // follow. Any user with the desk's create right can raise the indent; only
  // the chain's steps (commercial, then CEO / Director) may decide it. A
  // row the backfill opens after the fact reads Under approval from its own
  // status; the desk's "Submitted" pick re-sends a Returned / Rejected row.
  // The amount band is role-driven: the row's estimated value is priced by
  // commercial after approval, so it rides toRupees 1 and every step applies.
  boq_indents: {
    workflowKey: 'boq_indent',
    amountField: 'estValue',
    toRupees: 1,
  },
  // An RA bill's amount is its gross (₹L): the band filters the Finance /
  // Management step off the bill value, not an absent 'value' field.
  ra_bills: {
    workflowKey: 'ra_bill',
    amountField: 'gross',
    toRupees: 100_000,
  },
  // A permit has no monetary value. The chain is role-driven; the amount
  // resolves to 0 and every band with minAmount 0 applies.
  hse_permits: {
    workflowKey: 'hse_permit',
    amountField: 'value',
    toRupees: 0,
  },
  // Matrix row 5: a material issue slip. The store / site confirms the
  // issue, then the PM approves it. No rupee amount — the chain is
  // role-driven at 0, so every row runs both steps.
  material_issue: {
    workflowKey: 'material_issue',
    amountField: 'value',
    toRupees: 0,
  },
  // Matrix row 10: the handover acceptance gate. PM review, management
  // sign-off, then the client's own acknowledgment. No rupee amount — the
  // chain is role-driven at 0.
  handover_acceptance: {
    workflowKey: 'handover_approval',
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
  // Pre-dispatch inspection (MDDC): QA/QC inspects at the vendor works,
  // then the PM approves the dispatch clearance. No rupee amount; the chain
  // is role-driven at 0.
  dispatch_clearances: {
    workflowKey: 'pre_dispatch_inspection',
    amountField: 'value',
    toRupees: 0,
  },
  // Document publication (CR-18): compliance reviews the controlled
  // document, then the PM approves every publication row. No rupee amount —
  // the chain is role-driven at 0.
  document_publication: {
    workflowKey: 'document_publication',
    amountField: 'value',
    toRupees: 0,
  },
  // Milestone rows open their release chain on create: the raising engineer's
  // own step auto-advances (see skipCreatorOwnedStep) so the chain parks on
  // the PM approval step and lands in the PM's notification. A cleared chain
  // hands the row to procurement (raisePurchaseRequirementForMilestone).
  // The certification flow (PM claims completion, director confirms, client
  // certifies) is a separate chain on the payment side, opened by the
  // module, not on create.
  schedule_milestones: {
    workflowKey: 'milestone_release',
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
  // CR-31: the client KYC file (client_onboarding) runs the same
  // onboarding_approval chain (Compliance -> Sr VP Commercial / CEO) as the
  // CR-22 onboarding register. No rupee amount — role-driven at 0. The
  // approval hook creates the Client master from clientName / orgName so the
  // client shows in the project wizard dropdown.
  client_onboarding: {
    workflowKey: 'onboarding_approval',
    amountField: 'contractValue',
    toRupees: 0,
  },
  // CR-25: scope change. No rupee amount (role-driven); the chain's final
  // approval rewrites the project's enabledStages.
  scope_change: {
    workflowKey: 'scope_change_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // Matrix row 7: a scope or design variation. PM -> commercial / finance
  // impact check -> management sanction. No rupee amount; the chain is
  // role-driven at 0, so every variation row runs all three steps.
  variation: {
    workflowKey: 'variation_approval',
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
  // Client matrix 18.1, row 6: every DSR report runs the two-step chain —
  // site engineer, then PM. No rupee amount (role-driven); a DSR carries no
  // value field the band could ride on.
  dsr_entries: {
    workflowKey: 'dsr_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // Client log: the commissioning test raise must park in the approval
  // queues. Site engineer raises the test record; the chain is
  // commissioning_approval (lead check -> PM review -> client sign-off).
  // The record carries no rupee value, so the chain is role-driven at 0.
  commissioning_tests: {
    workflowKey: 'commissioning_approval',
    amountField: 'value',
    toRupees: 0,
  },
  // GRN posting: a goods receipt is raised against a PO, the store keeper
  // posts it, then the PM accepts the receipt. No rupee band — a role
  // chain, so every GRN row runs the same two steps.
  goods_receipts: {
    workflowKey: 'goods_receipt',
    amountField: 'value',
    toRupees: 0,
  },
  // CR-28: vendor onboarding. Finance verifies GSTIN and bank, the
  // Procurement Head approves. No rupee amount (role-driven) at 0; the
  // approval hook opens the Vendor master row from these fields.
  vendor_onboarding: {
    workflowKey: 'vendor_onboarding',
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
 * The workflow key a record actually starts: the spec's default, or the
 * spec's per-record route when the row's own fields say otherwise (a DSR
 * requirement rides the DSR chain, not the procurement one). Exported so the
 * boot backfill and the manual "send for approval" path route identically.
 */
export function effectiveWorkflowKey(spec: TriggerSpec, record: Pick<IRecord, 'data'>): string {
  return spec.route?.(record) ?? spec.workflowKey;
}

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

  // Creation is the submission: new indents are born Submitted, so the
  // trigger opens their chain right away and stamps the row "Under
  // approval". The Draft gate only guards legacy rows still carrying the
  // pre-chain word — the boot backfill promotes those to Submitted and
  // opens them, so the live and boot paths stay agreed.
  if (typeKey === 'boq_indents' && String(record.data?.status ?? '') === 'Draft') {
    return '';
  }

  const workflowKey = effectiveWorkflowKey(spec, record);
  const raw = record.data?.[spec.amountField];
  const amount = (typeof raw === 'number' ? raw : Number(raw ?? 0)) * spec.toRupees;
  const safeAmount = Number.isFinite(amount) && amount >= 0 ? amount : 0;

  try {
    const result = await start({
      workflowKey,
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
        typeKey === 'advance_payments')
    ) {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Under approval' };
      await record.save();
    }

    // Raise PO: the client's own in-flight word — a raised PO waits on the
    // commercial/procurement/PMD ladder, and the register reads it that way.
    if (result.id && typeKey === 'raise_po') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Waiting for approvals' };
      await record.save();
    }

    // A purchase order in its matrix-row-4 chain reads Pending approval the
    // moment it opens, so a parked row tells you it is with a reviewer.
    if (result.id && typeKey === 'purchase_orders') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Pending approval' };
      await record.save();
    }

    // An indent row the desk sent into its commercial -> CEO / Director
    // chain reads Under approval while in flight — the register's in-flight
    // word, like the CR-30 request rows. Terminal words keep whatever the
    // chain already settled; only a live pre-approval submission is stamped.
    if (
      result.id &&
      typeKey === 'boq_indents' &&
      !['Approved', 'Ordered', 'Rejected'].includes(String(record.data?.status ?? ''))
    ) {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Under approval' };
      await record.save();
    }

    // A commissioning test in its chain reads In progress, the register's
    // own word for a test that is under review (Not started is the pre-chain
    // word).
    if (result.id && typeKey === 'commissioning_tests') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'In progress' };
      await record.save();
    }

    // A DCI row in its release chain reads Requesting, the register's
    // in-flight word while any internal step holds it (WIP is the
    // pre-chain word; In client review is the client-step word).
    if (result.id && typeKey === 'dci_documents') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Requesting' };
      await record.save();
    }

    // A DSR row in its two-step chain (site engineer -> PM) reads Requesting
    // the moment it opens, so the row shows it is parked with the chain
    // instead of the pre-chain WIP word.
    if (result.id && typeKey === 'dsr_entries') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Requesting' };
      await record.save();
    }

    // A performance test in its witness chain reads In progress the moment
    // it opens — the register's in-flight word (Not started is pre-chain).
    if (result.id && typeKey === 'performance_tests') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'In progress' };
      await record.save();
    }

    // A purchase requirement in its approval chain moves its stage to
    // Commercial approval the moment it opens: the in-flight stage, one run
    // below the Mgmt approval stage that approval sets. Site requirement is
    // the pre-chain stage. This covers both the standard PR chain and the
    // BOQ-flow route an indent (no BQ line) now rides — either way the
    // requirement is parked with commercial, so it reads the in-flight
    // stage. A DSR-raised, BQ-tied requirement rides the dsr_approval
    // chain, whose steps are site / project engineer / PM — it stays on the
    // Site requirement stage while parked and graduates to the BOQ register
    // on final approval instead of walking the management ladder.
    if (
      result.id &&
      typeKey === 'purchase_requirements' &&
      (workflowKey === 'purchase_requirement' || workflowKey === 'boq_approval')
    ) {
      record.data = { ...(record.data as Record<string, unknown>), stage: 'Commercial approval' };
      await record.save();
    }

    // A pre-dispatch inspection (MDDC) in its QA/QC -> PM chain reads
    // Requesting the moment it opens — the register's in-flight word
    // (Open is the pre-chain word).
    if (result.id && typeKey === 'dispatch_clearances') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Requesting' };
      await record.save();
    }

    // A document publication in its compliance -> PM chain reads Requesting
    // the moment it opens — the register's in-flight word (Open is the
    // pre-chain word).
    if (result.id && typeKey === 'document_publication') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Requesting' };
      await record.save();
    }

    // A handover acceptance row in its PM / management / client chain reads
    // Ready for acceptance the moment it opens — the register's own in-flight
    // word, as distinct from the In progress work word.
    if (result.id && typeKey === 'handover_acceptance') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Ready for acceptance' };
      await record.save();
    }

    // A material issue slip in its two-step chain (store / site -> PM)
    // reads Requesting the moment it opens, so the row shows it is parked
    // with the chain instead of the pre-chain Open word.
    if (result.id && typeKey === 'material_issue') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Requesting' };
      await record.save();
    }

    // Client onboarding in its commercial / CEO chain reads Under approval
    // the moment it opens — the register's own in-flight word.
    if (result.id && (typeKey === 'onboarding' || typeKey === 'client_onboarding')) {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Under approval' };
      await record.save();
    }

    // A scope change in its commercial / CEO chain, and a variation in its
    // PM / commercial / management chain, both read Under approval the
    // moment they open — the shared in-flight word (Raised is pre-chain).
    if (result.id && (typeKey === 'scope_change' || typeKey === 'variation')) {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Under approval' };
      await record.save();
    }

    // An NCR / CAR in its corrective-action closure chain reads In progress
    // while the action is being verified, as distinct from the pre-chain
    // Open word.
    if (result.id && typeKey === 'ncr_register') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'In progress' };
      await record.save();
    }

    // An RFI in its closure chain (owner answer -> PM review -> raiser
    // closure) reads Answered the moment it opens: the owner has answered,
    // the review is in flight (Open is the pre-chain word).
    if (result.id && typeKey === 'rfi_register') {
      record.data = { ...(record.data as Record<string, unknown>), status: 'Answered' };
      await record.save();
    }

    logger.info(
      { ref: record.ref, workflowKey, status: result.status, totalSteps: result.totalSteps },
      'record approval chain started',
    );
    return result.id;
  } catch (err) {
    logger.warn({ ref: record.ref, workflowKey: spec.workflowKey, err: String(err) }, 'failed to start approval chain');
    return '';
  }
}

/**
 * Manual send: opens the chain a register maps to, without knowing the key.
 * Used by the "Send for approval" button on rows whose trigger missed them
 * (created before the trigger existed, or the server restarted mid-session).
 * Returns status 'none' when the register has no trigger mapping.
 */
export async function startChainForRecord(
  typeKey: string,
  record: Pick<IRecord, 'ref' | 'data' | 'projectId'>,
  actor: { id: string; email: string },
): Promise<{ id: string; status: string; totalSteps: number }> {
  const spec = TRIGGERS[typeKey];
  if (!spec) return { id: '', status: 'none', totalSteps: 0 };

  const workflowKey = effectiveWorkflowKey(spec, record);
  const raw = record.data?.[spec.amountField];
  const amount = (typeof raw === 'number' ? raw : Number(raw ?? 0)) * spec.toRupees;
  const safeAmount = Number.isFinite(amount) && amount >= 0 ? amount : 0;

  let result;
  try {
    result = await start({
      workflowKey,
      entity: typeKey,
      entityId: record.ref,
      projectId: record.projectId ? String(record.projectId) : null,
      amount: safeAmount,
      requestedBy: actor.id,
      requestedByEmail: actor.email,
      priority: recordPriority(record),
    });
  } catch (err) {
    throw err;
  }

  // Same status stamps the live trigger path applies.
  if (result.id && ['po_amendments', 'vendor_payments', 'advance_payments'].includes(typeKey)) {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Under approval' } },
    ).exec();
  } else if (result.id && typeKey === 'raise_po') {
    // Raise PO's in-flight word: the row waits on the approval ladder.
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Waiting for approvals' } },
    ).exec();
  } else if (result.id && typeKey === 'purchase_orders') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Pending approval' } },
    ).exec();
  } else if (result.id && typeKey === 'commissioning_tests') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'In progress' } },
    ).exec();
  } else if (result.id && typeKey === 'dci_documents') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Requesting' } },
    ).exec();
  } else if (result.id && typeKey === 'dsr_entries') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Requesting' } },
    ).exec();
  } else if (result.id && typeKey === 'handover_acceptance') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Ready for acceptance' } },
    ).exec();
  } else if (result.id && typeKey === 'material_issue') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Requesting' } },
    ).exec();
  } else if (result.id && typeKey === 'performance_tests') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'In progress' } },
    ).exec();
  } else if (
    result.id &&
    typeKey === 'boq_indents' &&
    !['Approved', 'Rejected'].includes(
      String((record.data as Record<string, unknown>)?.status ?? ''),
    )
  ) {
    // The desk's manual send (row saved as Draft/Submitted, then "Send for
    // approval"): the same in-flight word the create-time trigger stamps.
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Under approval' } },
    ).exec();
  } else if (
    result.id &&
    typeKey === 'purchase_requirements' &&
    (workflowKey === 'purchase_requirement' || workflowKey === 'boq_approval')
  ) {
    // The standard PR chain and the indent's BOQ-flow route: either way the
    // requirement parks with commercial, so it reads the in-flight stage.
    // A DSR-raised requirement rides dsr_approval and keeps its Site
    // requirement stage (it graduates to the BOQ register on final
    // approval, not the management ladder).
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.stage': 'Commercial approval' } },
    ).exec();
  } else if (result.id && (typeKey === 'onboarding' || typeKey === 'client_onboarding')) {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Under approval' } },
    ).exec();
  } else if (result.id && typeKey === 'vendor_onboarding') {
    // CR-28: the proposed vendor parks with Finance / Procurement, same
    // "Under approval" word the onboarding row uses.
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Under approval' } },
    ).exec();
  } else if (result.id && typeKey === 'ncr_register') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'In progress' } },
    ).exec();
  } else if (result.id && typeKey === 'rfi_register') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Answered' } },
    ).exec();
  } else if (result.id && typeKey === 'document_publication') {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Requesting' } },
    ).exec();
  } else if (result.id && (typeKey === 'scope_change' || typeKey === 'variation')) {
    await DataRecord.updateOne(
      { typeKey, ref: record.ref, deletedAt: null },
      { $set: { 'data.status': 'Under approval' } },
    ).exec();
  }

  return result;
}
