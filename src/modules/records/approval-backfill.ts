import { logger } from '../../core/logger/index.js';
import { ApprovalInstance } from '../workflow/approval-instance.model.js';
import { start } from '../workflow/workflow.service.js';
import { DataRecord } from './record.model.js';
import { TRIGGER_SPECS, TRIGGER_TYPE_KEYS, recordPriority, effectiveWorkflowKey } from './approval-trigger.js';
import { User } from '../admin/user.model.js';
import { Workflow } from '../workflow/workflow.model.js';

/**
 * Boot-time backfill.
 *
 * Records created before the create-time trigger existed have no approval
 * instance, so they never reach the queue. This pass finds trigger-mapped
 * records that have no instance yet and opens one for each, mirroring exactly
 * what `createRecordController` now does on the live path.
 *
 * Idempotent: a record that already has an instance (any status) is skipped,
 * and the partial unique index on pending instances is a second guard. Safe
 * to run on every boot; after the first run it no-ops in milliseconds.
 */
export async function backfillMissingApprovals(): Promise<void> {
  const records = await DataRecord.find({
    typeKey: { $in: TRIGGER_TYPE_KEYS },
    deletedAt: null,
  })
    .select('ref typeKey data projectId createdBy')
    .exec();

  if (records.length === 0) return;

  // One query for every instance that already exists for these references, so
  // we never spawn a second chain for a document that is already in the queue.
  const refs = records.map((r) => r.ref);
  const entityKeys = TRIGGER_TYPE_KEYS;
  const existing = await ApprovalInstance.find({
    entity: { $in: entityKeys },
    entityId: { $in: refs },
  })
    .select('entity entityId status')
    .exec();

  const hasInstance = new Set(existing.map((i) => `${i.entity}:${i.entityId}`));
  const instanceStatus = new Map(existing.map((i) => [`${i.entity}:${i.entityId}`, i.status]));

  let opened = 0;

  for (const record of records) {
    const key = `${record.typeKey}:${record.ref}`;
    if (hasInstance.has(key)) {
      // The stamp branch below only runs for chains this pass opened, so a
      // row whose chain pre-existed keeps its stale row word ("Draft" on a
      // row that has been sitting with commercial for hours). Heal it to
      // the chain's own state; the guard keeps settled rows that moved on
      // ("Ordered" after approval) untouched.
      if (record.typeKey === 'boq_indents') {
        const inst = instanceStatus.get(key);
        const current = String(record.data?.status ?? '');
        const want =
          inst === 'approved' && current !== 'Ordered' ? 'Approved'
          : inst === 'rejected' ? 'Rejected'
          : inst === 'pending' && !['Approved', 'Ordered', 'Rejected', 'Under approval', 'Returned'].includes(current)
            ? 'Under approval'
            : null;
        if (want) {
          await DataRecord.updateOne(
            { _id: record._id, deletedAt: null },
            { $set: { 'data.status': want } },
          ).exec();
        }
      }
      continue;
    }

    const spec = TRIGGER_SPECS[record.typeKey];
    if (!spec) continue;

    // New indents are born Submitted (creation is the submission), so a
    // row still carrying Draft is a legacy pre-chain word. The boot pass
    // promotes it: stamp the word, then open the chain like any Submitted
    // row — the stamp branch below lands it on "Under approval".
    if (record.typeKey === 'boq_indents' && String(record.data?.status ?? '') === 'Draft') {
      await DataRecord.updateOne(
        { _id: record._id, deletedAt: null },
        { $set: { 'data.status': 'Submitted' } },
      ).exec();
      record.data.status = 'Submitted';
    }

    // A DSR requirement (a PR carrying a dsrRef) rides the DSR chain, the
    // live path and the backfill must agree or the re-opened chain is the
    // wrong one.
    const workflowKey = effectiveWorkflowKey(spec, record);
    const raw = record.data?.[spec.amountField];
    const amount = (typeof raw === 'number' ? raw : Number(raw ?? 0)) * spec.toRupees;
    const safeAmount = Number.isFinite(amount) && amount >= 0 ? amount : 0;

    const createdBy = record.createdBy;
    if (!createdBy?.id || !/^[a-f0-9]{24}$/i.test(String(createdBy.id))) {
      // No creator to attribute the chain to — either missing entirely or not a
      // valid ObjectId (seed/demo rows). Skip rather than forge an id; a
      // thrown BSONError here is what used to spam the log on every boot.
      continue;
    }

    try {
      const result = await start({
        workflowKey,
        entity: record.typeKey,
        entityId: record.ref,
        projectId: record.projectId ? String(record.projectId) : null,
        amount: safeAmount,
        requestedBy: createdBy.id,
        requestedByEmail: createdBy.email ?? '',
        priority: recordPriority(record),
      });

      if (result.id) {
        opened += 1;

        // Stamp the record so the register's stage and approval pointer match
        // the live path. Without this, a backfilled record keeps showing
        // "Site requirement" even though the chain is now running.
        const full = await DataRecord.findById(record._id).exec();
        if (full && !full.data.approvalId) {
          full.data.approvalId = result.id;
          // Standard PR chain and the indent's BOQ-flow route: either way the
          // requirement parks with commercial. A DSR-tied requirement keeps
          // its Site requirement stage; it graduates to the BOQ register on
          // approval.
          if (
            record.typeKey === 'purchase_requirements' &&
            (workflowKey === 'purchase_requirement' || workflowKey === 'boq_approval') &&
            !full.data.stage
          ) {
            full.data.stage = 'Commercial approval';
          }
          if (record.typeKey === 'client_onboarding' && !full.data.status) {
            full.data.status = 'Under approval';
          }
          // The live trigger path stamps an in-flight indent "Under approval"
          // the moment its chain opens; the backfill must agree.
          if (
            record.typeKey === 'boq_indents' &&
            !['Approved', 'Ordered', 'Rejected'].includes(String(full.data.status ?? ''))
          ) {
            full.data.status = 'Under approval';
          }
          full.markModified('data');
          await full.save();
        }

        logger.info(
          { ref: record.ref, workflowKey, status: result.status },
          'backfill: approval chain opened',
        );
      }
    } catch (err) {
      // The partial unique index can reject a near-simultaneous open; or the
      // workflow may be missing. Log and keep going — one bad row must not
      // abort the whole pass.
      logger.warn({ ref: record.ref, workflowKey, err: String(err) }, 'backfill: failed to open approval chain');
    }
  }

  if (opened > 0) {
    logger.info({ opened }, 'approval backfill complete');
  }
}

/**
 * One-time migration: advance chains stuck at step 1.
 *
 * Before the auto-advance was added to start(), a chain opened by a user whose
 * role owns step 1 parked there waiting for a self-approval. Those instances
 * never reached step 2 (e.g. commercial). This pass finds them and moves them
 * forward, recording the step-1 action as the creator's auto-approval.
 *
 * Idempotent: only touches pending instances at step 1 whose creator owns that
 * step's role. Once advanced, currentStep no longer equals 1, so re-runs
 * no-op. Safe to call on every boot.
 */
export async function backfillStuckStepOne(): Promise<void> {
  const pending = await ApprovalInstance.find({
    status: 'pending',
    currentStep: 1,
    deletedAt: null,
  }).exec();

  if (pending.length === 0) return;

  const workflows = await Workflow.find({ isActive: true, deletedAt: null })
    .select('key steps')
    .exec();
  const wfMap = new Map(workflows.map((w) => [w.key, w.steps]));

  let moved = 0;

  for (const inst of pending) {
    const steps = wfMap.get(inst.workflowKey);
    if (!steps) continue;
    const step1 = steps.find((s) => s.order === 1);
    if (!step1) continue;

    // Only advance when the creator already owns step 1's role.
    const creator = await User.findById(inst.requestedBy).select('roleName name').exec();
    if (!creator || creator.roleName !== step1.role) continue;

    inst.actions.push({
      stepOrder: 1,
      role: step1.role,
      actorId: inst.requestedBy,
      actorEmail: inst.requestedByEmail,
      actorName: creator.name ?? '',
      action: 'approved',
      remark: 'Auto-approved on submission (backfilled) — the creator owns this step.',
      at: new Date(),
    });

    const second = steps[1];
    if (second) {
      inst.currentStep = second.order;
    } else {
      inst.status = 'approved';
      inst.completedAt = new Date();
    }

    await inst.save();
    moved += 1;
  }

  if (moved > 0) {
    logger.info({ moved }, 'step-one stuck chains advanced');
  }
}
