import { Types } from 'mongoose';

import { ApprovalInstance, IApprovalInstance } from './approval-instance.model.js';
import { Workflow } from './workflow.model.js';
import type { IWorkflowStep } from './workflow.model.js';
import { errors } from '../../core/errors/index.js';
import { logger } from '../../core/logger/index.js';
import { notify } from '../notifications/notification.service.js';
import { User } from '../admin/user.model.js';
import { Client } from '../admin/client.model.js';
import { Project } from '../project/project.model.js';
import { DataRecord, Counter, type IRecord, type IActor } from '../records/record.model.js';
import { RecordType, type IRecordType } from '../records/record-type.model.js';
import { openExpeditingForPo, syncPoFromGrn, syncPoRegistersFromGrn } from '../records/record.service.js';
import type { Priority } from './approval-instance.model.js';
import { activateProject } from '../project/project-activation.service.js';
import { CLIENT_ROLES, ensureClientLogRow, recordClientDecision } from './client-approval.service.js';
import {
  openDocumentTransmittal,
  recordDocumentDecision,
  markMilestoneClaimed,
  certifyMilestonePayment,
  raisePurchaseRequirementForMilestone,
  createBoqLineFromRequirement,
  createIndentFromRequirement,
} from './document-flow.service.js';
import { createProjectFromOnboarding, parseServiceSelection } from '../records/onboarding.service.js';
import { applyServiceLines } from '../project/project.service.js';

/**
 * The approval engine. One engine, every transaction type.
 *
 * There is no approval code inside any module. A module calls `start` and
 * `act`; it never implements its own state machine. That is what keeps the
 * chain consistent when the rules change.
 *
 * Amount bands decide which steps apply. A ₹50,000 requirement walks a
 * different chain from a ₹50,00,000 one, and the decision is data.
 */

export interface StartInput {
  workflowKey: string;
  entity: string;
  entityId: string;
  projectId?: string | null;
  amount: number;
  requestedBy: string;
  requestedByEmail: string;
  /** Urgency to carry onto the chain. Omitted when the document has none. */
  priority?: Priority | undefined;
}

/** Steps that apply to a given amount, in order. */
/**
 * CR-04: the client step is a project switch, not just a chain shape.
 * When the project's clientApprovalsEnabled is off, steps addressed to a
 * client role are lifted out of the sequence: the chain flows past them and
 * KEC records the client's signed copy as evidence instead.
 */
export async function resolveSteps(
  steps: IWorkflowStep[],
  amount: number,
  projectId: Types.ObjectId | string | null | undefined,
): Promise<IWorkflowStep[]> {
  const applicable = applicableSteps(steps, amount);
  if (!projectId) return applicable;
  try {
    const project = await Project.findById(projectId).select('clientApprovalsEnabled').exec();
    if (project && project.clientApprovalsEnabled === false) {
      return applicable.filter((st) => !CLIENT_ROLES.has(st.role));
    }
  } catch (err) {
    // A lookup failure must not kill the chain. Fail open to the full
    // sequence so no approval is lost to the switch check.
    logger.warn({ projectId: String(projectId), err: String(err) }, 'client step switch lookup failed, keeping all steps');
  }
  return applicable;
}

export function applicableSteps(steps: IWorkflowStep[], amount: number): IWorkflowStep[] {
  return steps
    .filter((step) => {
      if (amount < step.minAmount) return false;
      // maxAmount of 0 means no ceiling.
      if (step.maxAmount > 0 && amount > step.maxAmount) return false;
      return true;
    })
    .sort((a, b) => a.order - b.order);
}

/**
 * Starts an approval chain for a document.
 *
 * Returns the instance so the caller can link it to the document and decide
 * whether the document is now blocked on approval.
 */
export async function start(input: StartInput): Promise<{
  id: string;
  status: string;
  totalSteps: number;
}> {
  const workflow = await Workflow.findOne({
    key: input.workflowKey,
    isActive: true,
    deletedAt: null,
  }).exec();

  if (!workflow) {
    throw errors.notFound(`No active workflow named ${input.workflowKey}`);
  }

  const steps = await resolveSteps(
    workflow.steps,
    input.amount,
    input.projectId ? new Types.ObjectId(input.projectId) : null,
  );

  // A workflow whose steps all fall outside the amount band has no chain.
  // The document is approved outright rather than stuck forever.
  if (steps.length === 0) {
    logger.debug(
      { workflowKey: input.workflowKey, amount: input.amount },
      'no steps apply, document auto-approved',
    );
    return { id: '', status: 'approved', totalSteps: 0 };
  }

  const instance = await ApprovalInstance.create({
    workflowKey: workflow.key,
    entity: input.entity,
    entityId: input.entityId,
    projectId: (input.projectId ?? null) as Types.ObjectId | null,
    amount: input.amount,
    priority: input.priority,
    status: 'pending',
    totalSteps: steps.length,
    currentStep: 1,
    actions: [],
    awaitingUser: null,
    requestedBy: new Types.ObjectId(input.requestedBy),
    requestedByEmail: input.requestedByEmail,
  });

  // Auto-advance: when the creator already owns the parked step's role, their
  // act of submitting the document satisfies that step. The chain moves on to
  // the next step instead of parking at the creator's own step waiting for a
  // self-approval. This is what makes a site engineer's BOQ land with
  // commercial immediately.
  const creator = await User.findById(input.requestedBy).select('roleName name').exec();
  await skipCreatorOwnedStep(instance, steps, input.requestedBy, input.requestedByEmail);

  // CR-05: a drawing/document release opens its transmittal row so the
  // transmittal log (sent on, due back, response, received on) updates
  // automatically for the whole chain's life. The DCI (Document Control
  // Index) flow follows the same transmittal discipline.
  if (workflow.key === 'drawing_approval' || workflow.key === 'dci_approval') {
    await openDocumentTransmittal({
      workflowKey: workflow.key,
      entity: input.entity,
      entityId: input.entityId,
      projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
      actor: {
        id: String(input.requestedBy),
        email: input.requestedByEmail,
        name: creator?.name ?? '',
      },
    });
  }

  // CR-06: when a milestone claim chain opens on the PM step, flip the
  // milestone row to "Completion claimed".
  if (workflow.key === 'milestone_certification') {
    await markMilestoneClaimed({
      entity: input.entity,
      entityId: input.entityId,
      projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
      actor: {
        id: String(input.requestedBy),
        email: input.requestedByEmail,
        name: creator?.name ?? '',
      },
    });
  }

  // When the milestone release chain opens, whoever now owns the parked step
  // is told. A row raised by the process engineer parks on the PM step, so
  // this is the PM's "approve this milestone" notification; a row raised by
  // the PM auto-advances past their own step and nothing is parked.
  if (workflow.key === 'milestone_release' && instance.status === 'pending') {
    const openStep = steps.find((st) => st.order === instance.currentStep);
    if (openStep) {
      const owners = await User.find({ roleName: openStep.role, deletedAt: null })
        .select('id name email')
        .exec();
      for (const owner of owners) {
        await notify({
          recipientId: String(owner.id),
          recipientEmail: owner.email,
          actorId: String(input.requestedBy),
          actorEmail: input.requestedByEmail,
          actorName: creator?.name ?? '',
          action: 'forwarded',
          entity: instance.entity,
          entityId: instance.entityId,
          remark: `Schedule milestone ${input.entityId} is waiting with you at step ${openStep.order} (${openStep.name}).`,
        });
      }
    }
  }

  // CR-08: if the chain has parked on a client step, open the log row now.
  // The creator submitted, so they are the 'submitted by' actor.
  const openStep = steps.find((st) => st.order === instance.currentStep);
  if (instance.status === 'pending' && openStep && CLIENT_ROLES.has(openStep.role)) {
    await ensureClientLogRow({
      instanceId: String(instance._id),
      entity: input.entity,
      entityId: input.entityId,
      projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
      actor: {
        id: String(input.requestedBy),
        email: input.requestedByEmail,
        name: creator?.name ?? '',
      },
    });
  }

  return {
    id: String(instance._id),
    status: instance.status,
    totalSteps: steps.length,
  };
}

/**
 * Skips the parked step when it is owned by the user who just (re)submitted.
 *
 * Submitting a document is itself the creator's approval of a step they own.
 * Both start() and resubmit() call this: an initial submission advances past
 * the creator's own step 1, and a resubmission after a return advances past
 * it too. Without the second call a returned BOQ would park on the creator's
 * step with an approve button on their own request.
 */
async function skipCreatorOwnedStep(
  instance: IApprovalInstance,
  steps: IWorkflowStep[],
  resubmitterId: string,
  resubmitterEmail: string,
): Promise<void> {
  const parked = steps.find((s) => s.order === instance.currentStep);
  if (!parked) return;
  const user = await User.findById(resubmitterId).select('roleName name').exec();
  if (!user || user.roleName !== parked.role) return;

  instance.actions.push({
    stepOrder: parked.order,
    role: parked.role,
    actorId: new Types.ObjectId(resubmitterId),
    actorEmail: resubmitterEmail,
    actorName: user.name ?? '',
    action: 'approved',
    remark: 'Auto-approved on resubmission — the creator owns this step.',
    at: new Date(),
  });

  const next = steps.find((s) => s.order > parked.order);
  if (next) {
    instance.currentStep = next.order;
  } else {
    // A single-step chain the creator owns is fully approved by the
    // submission itself.
    instance.status = 'approved';
    instance.completedAt = new Date();
    await syncRecordStatus(instance, 'approved');
    // The next process after a PO is approved is its delivery: open the order's
    // expediting row so the delivery process is live the moment the chain
    // clears, not only when the vendor later confirms.
    await openExpeditingOnPoApproval(
      instance,
      { id: resubmitterId, email: resubmitterEmail, name: user.name ?? '' },
    );
    // The same graduation rule the manual final approval applies: a DSR
    // requirement whose chain clears becomes a BOQ line, whichever path
    // cleared it.
    if (
      instance.workflowKey === 'dsr_approval' &&
      instance.entity === 'purchase_requirements'
    ) {
      try {
        await createBoqLineFromRequirement({
          prRef: instance.entityId,
          projectId: (instance.projectId ?? null) as unknown as Types.ObjectId | null,
          actor: { id: resubmitterId, email: resubmitterEmail, name: user.name ?? '' },
        });
      } catch (err) {
        logger.warn(
          { instance: String(instance._id), err: String(err) },
          'DSR requirement -> BOQ graduation failed',
        );
      }
    }
    // An indent (no DSR, no BQ line) that cleared the BOQ-flow chain
    // graduates the same way: into the commercial indent register, so the
    // commercial side picks it up as its own document. No-op when the row
    // is a DSR or BQ-tied requirement or already graduated.
    if (instance.workflowKey === 'boq_approval' && instance.entity === 'purchase_requirements') {
      try {
        await createIndentFromRequirement({
          prRef: instance.entityId,
          projectId: (instance.projectId ?? null) as unknown as Types.ObjectId | null,
          actor: { id: resubmitterId, email: resubmitterEmail, name: user.name ?? '' },
        });
      } catch (err) {
        logger.warn(
          { instance: String(instance._id), err: String(err) },
          'indent -> commercial graduation failed',
        );
      }
    }
  }
  await instance.save();
}

/** True when the given instance has reached its final step. */
function isLastRef(instance: IApprovalInstance, steps: IWorkflowStep[]): boolean {
  return instance.currentStep === steps[steps.length - 1]?.order;
}

/**
 * The auto-opened vendor payment release for a verified GRN skips its own
 * first step: the receipt's Accepted status IS the "GRN / work
 * verification" — the step it exists to record. Without the clear, the
 * chain parks at step 1 (Procurement) waiting for a human to sign off on
 * what the receipt already signed off, and Finance never sees it. The
 * decision is recorded as a system approval so the trail reads honestly.
 *
 * Applies only to a pending vendor_payment_release chain parked on a
 * procurement-owned step; every other chain is untouched. Best-effort:
 * a failure logs and leaves the chain parked, where the manual approval
 * path still works.
 */
export async function clearGrnVerificationStep(
  instanceId: string,
  actor: { id: string; email: string; name?: string },
): Promise<boolean> {
  try {
    const instance = await ApprovalInstance.findOne({ _id: instanceId, deletedAt: null }).exec();
    if (!instance || instance.status !== 'pending') return false;
    if (instance.workflowKey !== 'vendor_payment_release') return false;

    const workflow = await Workflow.findOne({
      key: instance.workflowKey,
      isActive: true,
      deletedAt: null,
    }).exec();
    if (!workflow) return false;
    const steps = await resolveSteps(
      workflow.steps,
      instance.amount,
      instance.projectId,
    );
    const parked = steps.find((s) => s.order === instance.currentStep);
    if (!parked || parked.role !== 'procurement') return false;

    instance.actions.push({
      stepOrder: parked.order,
      role: parked.role,
      actorId: Types.ObjectId.isValid(actor.id) ? new Types.ObjectId(actor.id) : null,
      actorEmail: actor.email,
      actorName: actor.name ?? 'System',
      action: 'approved',
      remark: 'Auto-cleared — the receipt is itself the GRN / work verification.',
      at: new Date(),
    });

    const next = steps.find((s) => s.order > parked.order);
    if (next) {
      instance.currentStep = next.order;
    } else {
      // The verification was the last applicable step: the chain clears.
      instance.status = 'approved';
      instance.completedAt = new Date();
      await syncRecordStatus(instance, 'approved');
    }
    await instance.save();
    logger.info(
      { instance: instanceId, now: instance.currentStep, status: instance.status },
      'vendor payment GRN-verification step auto-cleared',
    );
    return true;
  } catch (err) {
    logger.warn({ instance: instanceId, err: String(err) }, 'GRN-verification step auto-clear failed');
    return false;
  }
}

export type ActInput = {
  instanceId: string;
  actorId: string;
  actorEmail: string;
  actorRole: string;
  /** Display name of the approver, written into the requester's notification. */
  actorName?: string;
  action: 'approve' | 'reject' | 'return';
  remark?: string;
  /** CR-02: evidence attachment the actor files with the decision. */
  evidence?: { url: string; name: string } | null;
  /** CR-02: the device IP the decision was made from. */
  ip?: string;
};

/**
 * Records one actor's decision.
 *
 * Server-side role gate: the actor's role must match the step's role.
 * Approval is role-based, not project-team-based — a Commercial/Finance user
 * can sanction any project's item, no team membership row required.
 * Platform roles (superadmin, ceo) may act on any step.
 */
export async function act(input: ActInput): Promise<{
  id: string;
  status: string;
  currentStep: number;
  totalSteps: number;
}> {
  const instance = await ApprovalInstance.findOne({
    _id: input.instanceId,
    deletedAt: null,
  }).exec();

  if (!instance) {
    throw errors.notFound('Approval not found');
  }

  if (instance.status !== 'pending') {
    throw errors.conflict(`This approval is already ${instance.status}`);
  }

  const workflow = await Workflow.findOne({
    key: instance.workflowKey,
    deletedAt: null,
  }).exec();

  if (!workflow) {
    throw errors.notFound('The workflow for this approval no longer exists');
  }

  const steps = await resolveSteps(
    workflow.steps,
    instance.amount,
    instance.projectId,
  );

  // Keep the instance's step count honest against the live chain: an admin
  // may have reconfigured the workflow while this instance was in flight,
  // and the tracker reads totalSteps, not a start-time snapshot.
  instance.totalSteps = steps.length;

  let step = steps.find((s) => s.order === instance.currentStep);
  if (!step) {
    // CR-04: the switch or a band change dropped the step we were parked on,
    // so the recorded currentStep no longer exists in the active sequence.
    // Advance past it to the next live step so the chain keeps moving instead
    // of stalling; only cancel when there is no later step to hand off to.
    const nextStep = steps.find((s) => s.order > instance.currentStep);
    if (nextStep) {
      instance.currentStep = nextStep.order;
      await instance.save();
      step = nextStep;
    } else {
      // No later step. If the parked step was a client step the switch just
      // turned off, the remaining chain is satisfied by skipping — mark the
      // instance approved rather than cancelling a valid approval.
      const parked = workflow.steps.find((s) => s.order === instance.currentStep);
      if (parked && CLIENT_ROLES.has(parked.role) && instance.status === 'pending') {
        instance.status = 'approved';
        instance.awaitingUser = null;
        instance.completedAt = new Date();
        await syncRecordStatus(instance, 'approved');
        // A PO that auto-cleared here is in its delivery process too: open the
        // expediting row, same as a manual final approval.
        await openExpeditingOnPoApproval(
          instance,
          { id: String(input.actorId), email: input.actorEmail, name: input.actorName ?? '' },
        );
        // A DSR requirement whose chain auto-cleared here graduates exactly
        // like a manual final approval — the graduatedToBoq marker keeps it
        // a one-shot if both paths ever fire.
        if (workflow.key === 'dsr_approval' && instance.entity === 'purchase_requirements') {
          try {
            await createBoqLineFromRequirement({
              prRef: instance.entityId,
              projectId: (instance.projectId ?? null) as unknown as Types.ObjectId | null,
              actor: { id: String(input.actorId), email: input.actorEmail, name: input.actorName ?? '' },
            });
          } catch (err) {
            logger.warn(
              { instance: String(instance._id), err: String(err) },
              'DSR requirement -> BOQ graduation failed',
            );
          }
        }
        // The auto-cleared indent graduates to commercial too — whichever
        // path cleared the chain, the hand-off happens once.
        if (workflow.key === 'boq_approval' && instance.entity === 'purchase_requirements') {
          try {
            await createIndentFromRequirement({
              prRef: instance.entityId,
              projectId: (instance.projectId ?? null) as unknown as Types.ObjectId | null,
              actor: { id: String(input.actorId), email: input.actorEmail, name: input.actorName ?? '' },
            });
          } catch (err) {
            logger.warn(
              { instance: String(instance._id), err: String(err) },
              'indent -> commercial graduation failed',
            );
          }
        }
        await instance.save();
        return {
          id: String(instance._id),
          status: instance.status,
          currentStep: instance.currentStep,
          totalSteps: instance.totalSteps,
        };
      }
      // The chain genuinely changed under us. Fail closed rather than
      // approve silently.
      throw errors.conflict('The approval chain changed. This approval is cancelled.');
    }
  }

  // Approval is role-based: the actor must own the step's role. Platform
  // roles (superadmin, ceo) are the directors who intervene, so their role
  // match is relaxed to any step. (The former team-membership gate was
  // removed: an approver role is enough, no project-team row required.)
  const isPlatformRole = input.actorRole === 'superadmin' || input.actorRole === 'ceo';
  if (!isPlatformRole && step.role !== input.actorRole) {
    throw errors.forbidden(
      `This step requires the role ${step.role}. You are ${input.actorRole}.`,
    );
  }

  const mapped = input.action === 'approve' ? 'approved' : input.action === 'reject' ? 'rejected' : 'returned';

  // Closure gate: the closure chain may not be final-approved while any
  // closure checklist item is still open. Read the project's closure_checks
  // register; a single open, in-progress or blocked item blocks the final
  // approval. This is the "unresolved closure requirements prevent closure"
  // rule, enforced server-side so it cannot be bypassed by a client.
  if (
    mapped === 'approved' &&
    instance.workflowKey === 'closure_approval' &&
    step.order === steps[steps.length - 1]?.order
  ) {
    const open = await DataRecord.find({
      typeKey: 'closure_checks',
      projectId: instance.projectId,
      deletedAt: null,
      'data.status': { $in: ['Open', 'In progress', 'Blocked'] },
    }).select('ref data').limit(100).exec();

    if (open.length > 0) {
      const openRefs = open.map((r) => r.ref).join(', ');
      throw errors.conflict(
        `Cannot approve closure: ${open.length} checklist item(s) still open (${openRefs}). Clear them first.`,
      );
    }
  }

  instance.actions.push({
    stepOrder: step.order,
    role: step.role,
    actorId: new Types.ObjectId(input.actorId),
    actorEmail: input.actorEmail,
    actorName: input.actorName ?? '',
    action: mapped,
    remark: input.remark ?? '',
    ip: input.ip ?? '',
    evidence: input.evidence ?? null,
    at: new Date(),
  });

  if (mapped === 'rejected') {
    instance.status = 'rejected';
    instance.awaitingUser = null;
    instance.completedAt = new Date();
    await syncRecordStatus(instance, 'rejected');
  } else if (mapped === 'returned') {
    // Returned lands with the person who raised it, not one step up. The item
    // stays pending and `awaitingUser` marks it as "waiting on you to resubmit".
    // The requester reads their own awaitingUser items, fixes the record, and
    // calls resubmit() to restart the chain from step 1. The approver who sent
    // it back is visible in the trail with their note, so procurement sees
    // exactly who returned it and why.
    instance.status = 'pending';
    instance.awaitingUser = instance.requestedBy;
    instance.currentStep = 1;
    await syncRecordStatus(instance, 'returned');
  } else {
    const isLast = step.order === steps[steps.length - 1]?.order;

    if (isLast) {
      instance.status = 'approved';
      instance.awaitingUser = null;
      instance.completedAt = new Date();

      // Activation hook: when the project_creation chain completes, the
      // project flips from planning to active and its standard registers are
      // provisioned. Firing it here means the chain, not a manual form, is
      // what activates a project. The target is projectId, the project's own
      // ObjectId, not entityId (the chain's document reference string).
      if (instance.workflowKey === 'project_creation' && instance.projectId) {
        try {
          await activateProject(String(instance.projectId));
        } catch (err) {
          // Activation must not fail the approval. The chain is complete; a
          // failed flip is a recoverable admin task, not a reason to reject
          // the decision.
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'project activation on approval failed',
          );
        }
      }

      // CR-22: onboarding approval. When the chain completes, read the
      // onboarding row and auto-create the project from it, then open the
      // activation chain. Runs on the final-step approve, before the record
      // status sync. Never throws into the act path: a failure logs and the
      // row stays approved, an admin can retry the create manually.
      if (instance.workflowKey === 'onboarding_approval' && instance.entity === 'onboarding') {
        try {
          await runOnboardingCreate(instance, {
            id: String(input.actorId),
            email: input.actorEmail,
            name: input.actorName ?? '',
          });
        } catch (err) {
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'onboarding auto-create failed',
          );
        }
      }

      // CR-31: client KYC onboarding approval. The same Compliance -> CEO
      // chain runs on the client_onboarding register; completing it creates
      // the Client master from the KYC row's clientName / orgName so the
      // client shows in the project wizard dropdown. Never throws into the
      // act path: a failure logs and the row stays for a manual retry.
      if (instance.workflowKey === 'onboarding_approval' && instance.entity === 'client_onboarding') {
        try {
          await runClientOnboardingCreate(instance, {
            id: String(input.actorId),
            email: input.actorEmail,
            name: input.actorName ?? '',
          });
        } catch (err) {
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'client onboarding auto-create failed',
          );
        }
      }

      // CR-25: scope change approval. When the chain completes, rewrite the
      // target project's service lines from the row's new selection and re-fan
      // the modules out. Never throws into the act path; a failure logs and
      // leaves the row for a manual retry.
      if (instance.workflowKey === 'scope_change_approval' && instance.entity === 'scope_change') {
        try {
          await runScopeChangeApply(instance, { id: String(input.actorId) });
        } catch (err) {
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'scope change apply failed',
          );
        }
      }

      // CR-28: vendor onboarding approval. The chain completing is what
      // opens the vendor in the Vendor master. Never throws into the act
      // path: a failure logs and the row stays for a manual retry.
      if (instance.workflowKey === 'vendor_onboarding' && instance.entity === 'vendor_onboarding') {
        try {
          await runVendorOnboardingCreate(instance, {
            id: String(input.actorId),
            email: input.actorEmail,
            name: input.actorName ?? '',
          });
        } catch (err) {
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'vendor onboarding auto-create failed',
          );
        }
      }

      // Record status sync: when a chain on a transaction register completes,
      // flip the underlying record from "Pending approval" to its terminal
      // status. The record's data.status is the field the BOQ screen reads to
      // decide what to show, so this is what makes the row change colour.
      await syncRecordStatus(instance, 'approved');

      // The next process after a raised PO is approved is its delivery: the
      // chain clearing opens the order's expediting row, so the delivery
      // process is live at approval — not only when the vendor confirms.
      await openExpeditingOnPoApproval(
        instance,
        { id: String(input.actorId), email: input.actorEmail, name: input.actorName ?? '' },
      );

      // A DSR-raised requirement riding the DSR sign-off chain: when that
      // chain clears, the requirement graduates into the project's BOQ
      // register — one line per item, each back-linking its DSR day. The
      // hook is a no-op for non-DSR requirements and for a re-run chain
      // (its graduatedToBoq marker is already set), so it is safe to call
      // on every dsr_approval completion. Best-effort like the other
      // document hooks:
      // a failure logs, the approval itself already landed.
      if (
        workflow.key === 'dsr_approval' &&
        instance.entity === 'purchase_requirements' &&
        mapped === 'approved'
      ) {
        try {
          await createBoqLineFromRequirement({
            prRef: instance.entityId,
            projectId: (instance.projectId ?? null) as unknown as Types.ObjectId | null,
            actor: {
              id: String(input.actorId),
              email: input.actorEmail,
              name: input.actorName ?? '',
            },
          });
        } catch (err) {
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'DSR requirement -> BOQ graduation failed',
          );
        }
      }
      // An indent (equipment requirement, no DSR, no BQ line) that cleared
      // the BOQ-flow chain graduates into the commercial indent register,
      // the same hand-off the DSR chain gives the BOQ register. The hook is
      // a no-op for BQ-tied or DSR requirements and for re-runs (live ref
      // check on the graduatedToBoq marker).
      if (
        workflow.key === 'boq_approval' &&
        instance.entity === 'purchase_requirements' &&
        mapped === 'approved'
      ) {
        try {
          await createIndentFromRequirement({
            prRef: instance.entityId,
            projectId: (instance.projectId ?? null) as unknown as Types.ObjectId | null,
            actor: {
              id: String(input.actorId),
              email: input.actorEmail,
              name: input.actorName ?? '',
            },
          });
        } catch (err) {
          logger.warn(
            { instance: String(instance._id), err: String(err) },
            'indent -> commercial graduation failed',
          );
        }
      }
    } else {
      // Hand off to the next step in the LIVE chain, not order + 1. An
      // admin may have deleted a middle step, so the successor is the next
      // order that still exists in the sequence.
      const nextOrder = steps.find((st) => st.order > step.order)?.order;
      instance.currentStep = nextOrder ?? step.order + 1;
      instance.awaitingUser = null;

      // DSR (client item 3): the project engineer's sign-off is what
      // certifies the day's % completion. When that step approves, the typed
      // number is written onto the planning task and sub task the report
      // picked, so the plan reflects the verified progress, not the draft.
      if (
        mapped === 'approved' &&
        instance.entity === 'dsr_entries' &&
        workflow.key === 'dsr_approval' &&
        step.role === 'projectengineer'
      ) {
        await syncDsrProgress(instance);
      }

      // A DCI row should not sit on 'Requesting' while it is actually
      // waiting on the client's review code. The register's own word for that
      // is 'In client review', so when the hand-off lands on a client step
      // the row moves to it — PM approval then becomes visible, not silent.
      if (workflow.key === 'dci_approval') {
        const nextStep = steps.find((st) => st.order === instance.currentStep);
        const word = nextStep?.role === 'clientengineer' || nextStep?.role === 'clientmgmt'
          ? 'In client review'
          : 'Requesting';
        try {
          await DataRecord.updateOne(
            { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
            { $set: { 'data.status': word } },
          ).exec();
        } catch (err) {
          logger.warn(
            { ref: instance.entityId, entity: instance.entity, err: String(err) },
            'DCI mid-chain status sync failed',
          );
        }
      }
    }
  }

  await instance.save();

  // CR-08: when the step that just closed is a client step, record the
  // client's decision on the log row and lock it. Only approve/return/reject
  // carry a decision; a pass-through that advances the chain records nothing
  // here (the log row is opened by ensureClientLogRow instead).
  // CR-05: when the client decides on a drawing/document chain, the
  // transmittal row closes with the response and, on a return (code C), a
  // resubmission task lands with the document raiser.
  if (
    (workflow.key === 'drawing_approval' || workflow.key === 'dci_approval') &&
    CLIENT_ROLES.has(step.role) &&
    (mapped === 'approved' || mapped === 'returned' || mapped === 'rejected')
  ) {
    const outcome =
      mapped === 'approved' ? ((input.remark ?? '').trim() !== '' ? 'Approved with comments' : 'Approved')
      : mapped === 'returned' ? 'Returned'
      : 'Rejected';
    await recordDocumentDecision({
      entity: instance.entity,
      entityId: instance.entityId,
      decision: outcome,
      projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
      actor: {
        id: String(input.actorId),
        email: input.actorEmail,
        name: input.actorName ?? '',
      },
      requester: {
        email: instance.requestedByEmail,
        name: instance.actions[0]?.actorName ?? '',
      },
    });
  }

  // CR-06: when the client certifies a schedule milestone, the milestone
  // row flips to "Client certified" (or "Returned by client" on a return)
  // and its linked payment milestone moves to "Due".
  // On the PM approving the milestone release, the milestone documents are
  // handed to procurement: a purchase requirement row is raised so the
  // procurement team can make the PO from it. Best-effort like the other
  // document hooks — a failure never fails the approval decision.
  if (
    workflow.key === 'milestone_release' &&
    mapped === 'approved' &&
    isLastRef(instance, steps)
  ) {
    try {
      await raisePurchaseRequirementForMilestone({
        entityId: instance.entityId,
        projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
        actor: {
          id: String(input.actorId),
          email: input.actorEmail,
          name: input.actorName ?? '',
        },
      });
    } catch (err) {
      logger.warn(
        { instance: String(instance._id), err: String(err) },
        'milestone release procurement handoff failed',
      );
    }
  }

  if (
    workflow.key === 'milestone_certification' &&
    CLIENT_ROLES.has(step.role) &&
    (mapped === 'approved' || mapped === 'returned')
  ) {
    // The schedule row flip runs through the client_approvals decision map
    // when the log row records the decision; the payment "Due" flip is the
    // one effect that needs a direct hook.
    await certifyMilestonePayment({
      entity: instance.entity,
      entityId: instance.entityId,
      projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
      actor: {
        id: String(input.actorId),
        email: input.actorEmail,
        name: input.actorName ?? '',
      },
    });
  }

  if (
    CLIENT_ROLES.has(step.role) &&
    (mapped === 'approved' || mapped === 'returned' || mapped === 'rejected')
  ) {
    await recordClientDecision({
      instanceId: String(instance._id),
      entity: instance.entity,
      entityId: instance.entityId,
      projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
      action: input.action,
      remark: input.remark ?? '',
      evidence: input.evidence ?? null,
      ip: input.ip ?? '',
      actor: {
        id: String(input.actorId),
        email: input.actorEmail,
        name: input.actorName ?? '',
      },
    });
  }

  // CR-08: if we advanced onto a client step, open the Pending log row.
  if (mapped === 'approved' && !isLastRef(instance, steps)) {
    const next = steps.find((st) => st.order === instance.currentStep);
    if (next && CLIENT_ROLES.has(next.role)) {
      await ensureClientLogRow({
        instanceId: String(instance._id),
        entity: instance.entity,
        entityId: instance.entityId,
        projectId: (instance.projectId ?? null) as unknown as import('mongoose').Types.ObjectId | null,
        actor: {
          id: String(input.actorId),
          email: input.actorEmail,
          name: input.actorName ?? '',
        },
      });
    }
  }

  // Notify the requester of the decision. The approver's note (remark) is the
  // payload; the notification is a separate, write-once record so the queue
  // and the trail stay decoupled. Never throws into the act path.
  // Every decision also says WHERE the chain is now, so the bell reads like
  // a status line, not just an event.
  const closedStepName = step.name;
  const whereNow =
    mapped === 'approved' && !isLastRef(instance, steps)
      ? (() => {
          const next = steps.find((st) => st.order === instance.currentStep);
          return next ? `Next: ${next.order} of ${steps.length} — ${next.name} (${next.role}).` : '';
        })()
      : mapped === 'rejected'
        ? 'The chain has ended.'
        : mapped === 'returned'
          ? 'Waiting on you to fix and resubmit.'
          : 'The chain has been approved in full.';
  const requesterRemark =
    `${input.actorName || input.actorEmail} ${mapped} step ${step.order} (${closedStepName}).` +
    (input.remark?.trim() ? ` Note: "${input.remark.trim()}"` : '') +
    ` ${whereNow}`;

  await notify({
    recipientId: String(instance.requestedBy),
    recipientEmail: instance.requestedByEmail,
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    actorName: input.actorName ?? '',
    action: mapped,
    entity: instance.entity,
    entityId: instance.entityId,
    remark: requesterRemark,
  });

  // Broadcast to every prior approver on this instance: who decided what,
  // and where the chain sits now. They are watching the item move, so they
  // get the same status line the requester does.
  const seen = new Set<string>([String(instance.requestedBy), input.actorId]);
  const priorActors = new Map<string, { name: string; email: string }>();
  for (const a of instance.actions) {
    const who = String(a.actorId);
    if (seen.has(who)) continue;
    seen.add(who);
    if (a.actorEmail || a.actorName) {
      priorActors.set(who, { name: a.actorName || '', email: a.actorEmail });
    }
  }
  for (const [uid, who] of priorActors) {
    await notify({
      recipientId: uid,
      recipientEmail: who.email,
      actorId: input.actorId,
      actorEmail: input.actorEmail,
      actorName: input.actorName ?? '',
      action: mapped,
      entity: instance.entity,
      entityId: instance.entityId,
      remark: requesterRemark,
    });
  }

  // The approver who now owns the parked step is told the item is with them.
  if (instance.status === 'pending' && !isLastRef(instance, steps)) {
    const next = steps.find((st) => st.order === instance.currentStep);
    if (next) {
      const owners = await User.find({ roleName: next.role, deletedAt: null })
        .select('id name email')
        .exec();
      for (const owner of owners) {
        await notify({
          recipientId: String(owner.id),
          recipientEmail: owner.email,
          actorId: input.actorId,
          actorEmail: input.actorEmail,
          actorName: input.actorName ?? '',
          action: 'forwarded',
          entity: instance.entity,
          entityId: instance.entityId,
          remark:
            `Step ${step.order} (${closedStepName}) decided: ${mapped} by ${input.actorName || input.actorEmail}.` +
            ` Now waiting with you at step ${next.order} (${next.name}).`,
        });
      }
    }
  }

  return {
    id: String(instance._id),
    status: instance.status,
    currentStep: instance.currentStep,
    totalSteps: instance.totalSteps,
  };
}

/**
 * The requester's resubmission queue.
 *
 * One item per document that an approver returned to this user for correction.
 * A separate inbox from the approver queue: an approver's role may own a step,
 * but a return is owned by the person who raised it, by user not by role.
 */
export async function awaitingFor(
  userId: string,
): Promise<unknown[]> {
  const filter: Record<string, unknown> = {
    status: 'pending',
    awaitingUser: new Types.ObjectId(userId),
  };

  const instances = await ApprovalInstance.find(filter)
    .sort({ updatedAt: -1 })
    .limit(200)
    .exec();

  const allWorkflows = await Workflow.find({ isActive: true, deletedAt: null })
    .select('key steps label')
    .exec();
  const byKey = new Map(allWorkflows.map((w) => [w.key, w]));

  const result: unknown[] = [];

  for (const instance of instances) {
    const workflow = byKey.get(instance.workflowKey);
    if (!workflow) continue;

    // The last "returned" action is who sent it back and why. That is the note
    // the requester must read before resubmitting.
    const returned = [...instance.actions].reverse().find((a) => a.action === 'returned');
    const steps = applicableSteps(workflow.steps, instance.amount);
    const first = steps.find((s) => s.order === 1);

    result.push({
      id: String(instance._id),
      entity: instance.entity,
      entityId: instance.entityId,
      amount: instance.amount,
      priority: instance.priority ?? 'Medium',
      workflowLabel: workflow.label,
      totalSteps: instance.totalSteps,
      returnedBy: returned?.actorName ?? '',
      returnedRole: returned?.role ?? '',
      returnedRemark: returned?.remark ?? '',
      returnedAt: returned?.at ?? instance.updatedAt,
      // Where it will go when resubmitted: the first approver step.
      nextStepName: first?.name ?? '',
      nextStepRole: first?.role ?? '',
      nextStepOrder: first?.order ?? 1,
    });
  }

  return result;
}

/**
 * An approver's own returns, still awaiting resubmission.
 *
 * The flip side of `awaitingFor`: where that is "items sent back to me, the
 * requester", this is "items I sent back that are still sitting with the
 * requester". An approver needs to see this so they know what they returned,
 * when, and what note they left — the audit trail of their own decisions.
 */
export async function returnedBy(
  actorId: string,
): Promise<unknown[]> {
  // Find every pending instance with a "returned" action by this actor.
  const filter: Record<string, unknown> = {
    status: 'pending',
    'actions.actorId': new Types.ObjectId(actorId),
    'actions.action': 'returned',
  };

  const instances = await ApprovalInstance.find(filter)
    .sort({ updatedAt: -1 })
    .limit(200)
    .exec();

  const result: unknown[] = [];

  for (const instance of instances) {
    // Only count instances where the *last* returned action was by this
    // actor. A step 2 return over a step 1 return is a re-return, not the
    // one this approver is waiting on.
    const lastReturned = [...instance.actions]
      .reverse()
      .find((a) => a.action === 'returned');
    if (!lastReturned || !lastReturned.actorId) continue;
    if (String(lastReturned.actorId) !== String(actorId)) continue;

    // Only show while it is genuinely awaiting the requester.
    if (!instance.awaitingUser) continue;

    result.push({
      id: String(instance._id),
      entity: instance.entity,
      entityId: instance.entityId,
      amount: instance.amount,
      priority: instance.priority ?? 'Medium',
      workflowKey: instance.workflowKey,
      totalSteps: instance.totalSteps,
      requestedBy: String(instance.requestedBy),
      requestedByEmail: instance.requestedByEmail,
      returnedAt: lastReturned.at,
      returnedRemark: lastReturned.remark ?? '',
      awaitingUserName: '',
      // Who it is parked with right now.
      awaiting: true,
    });
  }

  return result;
}

export type HistoryStatus = 'pending' | 'returned' | 'rejected' | 'approved' | 'cancelled';

/**
 * The full lifecycle history for one user.
 *
 * A user appears in an instance in two ways: they raised it (requester) or
 * they acted on a step (approver). This function returns every instance the
 * user is involved with, filtered by the instance's current status, so the
 * approvals page can show one record's journey: pending, returned, rejected,
 * approved. Returned is a distinct state, not just "pending": an instance
 * that is pending and awaiting a resubmission is shown as "returned".
 */
export async function historyFor(
  userId: string,
  status?: HistoryStatus,
): Promise<unknown[]> {
  const objectId = new Types.ObjectId(userId);

  // Involved with this user: they raised it, or they made a decision on it.
  // No project narrowing: the involvement itself is the scope, matching the
  // role-based model (a user with empty assigned projectIds must still see
  // the records they raised or decided on).
  const filter: Record<string, unknown> = {
    deletedAt: null,
    $or: [
      { requestedBy: objectId },
      { 'actions.actorId': objectId },
    ],
  };

  const instances = await ApprovalInstance.find(filter)
    .sort({ updatedAt: -1 })
    .limit(500)
    .exec();

  const allWorkflows = await Workflow.find({ isActive: true, deletedAt: null })
    .select('key steps')
    .exec();
  const workflowMap = new Map(allWorkflows.map((w) => [w.key, w.steps]));

  const result: unknown[] = [];

  for (const instance of instances) {
    // Resolve the effective status. A pending instance that is awaiting a
    // resubmission is "returned" for display, even though the stored status
    // is still "pending".
    let effective: string = instance.status;
    if (instance.status === 'pending' && instance.awaitingUser) {
      effective = 'returned';
    }

    if (status && effective !== status) continue;

    // The most recent decision, if any, is the one the user will want to see.
    const latest = instance.actions[instance.actions.length - 1];

    result.push({
      id: String(instance._id),
      entity: instance.entity,
      entityId: instance.entityId,
      amount: instance.amount,
      priority: instance.priority ?? 'Medium',
      workflowKey: instance.workflowKey,
      status: effective,
      storedStatus: instance.status,
      currentStep: instance.currentStep,
      totalSteps: instance.totalSteps,
      requestedBy: String(instance.requestedBy),
      requestedByEmail: instance.requestedByEmail,
      awaitingUser: instance.awaitingUser ? String(instance.awaitingUser) : null,
      // The user's role in this instance: "requester" if they raised it,
      // "approver" if they decided a step, both if they did both.
      role:
        String(instance.requestedBy) === String(userId)
          ? 'requester'
          : 'approver',
      lastAction: latest
        ? {
            action: latest.action,
            by: latest.actorName || latest.actorEmail,
            at: latest.at,
            remark: latest.remark ?? '',
          }
        : null,
      createdAt: instance.createdAt,
      updatedAt: instance.updatedAt,
      completedAt: instance.completedAt,
      // The step-by-step tracker: the live chain at this amount, each step
      // marked done / current / pending, plus the decisions recorded on it.
      chain: (workflowMap.get(instance.workflowKey)
        ? applicableSteps(workflowMap.get(instance.workflowKey)!, instance.amount)
        : []
      ).map((st) => {
        // Terminal instances mark every step up to the final decision as done;
        // open instances mark the parking step as current.
        const state =
          st.order < instance.currentStep
            ? 'done'
            : st.order === instance.currentStep
              ? instance.status === 'pending'
                ? 'current'
                : 'done'
              : 'pending';
        return { order: st.order, name: st.name, role: st.role, state };
      }),
      actions: instance.actions.map((a) => ({
        stepOrder: a.stepOrder,
        role: a.role,
        actorEmail: a.actorEmail,
        actorName: a.actorName,
        action: a.action,
        remark: a.remark ?? '',
        at: a.at,
      })),
    });
  }

  return result;
}

export interface ResubmitInput {
  instanceId: string;
  actorId: string;
  actorEmail: string;
  actorName: string;
  remark?: string;
}

/**
 * Resubmits a returned item back into the chain.
 *
 * Only the user it is awaiting (the requester) may resubmit, and only while it
 * is still in that awaiting state. The resubmission is itself a trail entry, so
 * the full back-and-forth — who returned it, who fixed it, who resubmitted —
 * is auditable. The chain restarts at step 1 so every approver sees the
 * corrected version.
 */
export async function resubmit(input: ResubmitInput): Promise<{
  id: string;
  status: string;
  currentStep: number;
  totalSteps: number;
}> {
  const instance = await ApprovalInstance.findOne({
    _id: input.instanceId,
    deletedAt: null,
  }).exec();

  if (!instance) {
    throw errors.notFound('Approval not found');
  }

  if (instance.status !== 'pending') {
    throw errors.conflict(`This approval is already ${instance.status}`);
  }

  if (
    !instance.awaitingUser ||
    String(instance.awaitingUser) !== String(input.actorId)
  ) {
    throw errors.forbidden('This item is not awaiting your resubmission');
  }

  const workflow = await Workflow.findOne({
    key: instance.workflowKey,
    deletedAt: null,
  }).exec();

  if (!workflow) {
    throw errors.notFound('The workflow for this approval no longer exists');
  }

  // Live chain against the LIVE definition: the client-approvals switch and
  // band edits made while the item sat returned are picked up on restart,
  // the same as a fresh start.
  const steps = await resolveSteps(workflow.steps, instance.amount, instance.projectId);
  const first = steps[0];

  if (!first) {
    throw errors.conflict('No step applies to this amount; nothing to resubmit into');
  }

  instance.actions.push({
    stepOrder: first.order,
    role: 'requester',
    actorId: new Types.ObjectId(input.actorId),
    actorEmail: input.actorEmail,
    actorName: input.actorName,
    action: 'resubmitted',
    remark: input.remark ?? '',
    at: new Date(),
  });

  // Live step count: the chain may have been reconfigured since the item
  // was first raised, so resubmission restarts against the live definition.
  instance.totalSteps = steps.length;
  instance.awaitingUser = null;
  instance.currentStep = first.order;

  await instance.save();

  // The resubmitter's own step cannot own the restarted chain: their act of
  // resubmitting satisfies it, exactly as the original submission did. A
  // returned BOQ must land with commercial, not back on the site engineer's
  // own step with an approve button on their own request.
  await skipCreatorOwnedStep(
    instance,
    steps,
    input.actorId,
    input.actorEmail,
  );

  // A returned CR-30 row reads Returned while it sits with the raiser. The
  // resubmission sends it back into the chain, so re-stamp the in-flight word
  // now — otherwise the register keeps showing Returned for a live chain.
  if (
    instance.status === 'pending' &&
    ['po_amendments', 'vendor_payments', 'advance_payments', 'raise_po', 'client_onboarding'].includes(instance.entity)
  ) {
    try {
      // raise_po keeps its own in-flight word; the original CR-30 three read
      // "Under approval".
      const word = instance.entity === 'raise_po' ? 'Waiting for approvals' : 'Under approval';
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': word } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, err: String(err) },
        'resubmit under-approval re-stamp failed',
      );
    }
  }

  // Confirm to the requester that the corrected version is back in the chain,
  // and that the next step is now waiting.
  const parked = steps.find((s) => s.order === instance.currentStep);
  const position =
    instance.status === 'pending'
      ? `Resubmitted. Now at step ${parked?.order ?? first.order} (${parked?.name ?? first.name}).`
      : 'Resubmitted. Fully approved — no further step is owned by you.';
  await notify({
    recipientId: String(instance.requestedBy),
    recipientEmail: instance.requestedByEmail,
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    actorName: input.actorName,
    action: 'resubmitted',
    entity: instance.entity,
    entityId: instance.entityId,
    remark: position,
  });

  // The approver who now owns the parked step is told where the item landed,
  // so a resubmission does not sit silently in their queue.
  if (instance.status === 'pending' && parked) {
    const owners = await User.find({ roleName: parked.role, deletedAt: null })
      .select('id name email')
      .exec();
    for (const owner of owners) {
      await notify({
        recipientId: String(owner.id),
        recipientEmail: owner.email,
        actorId: input.actorId,
        actorEmail: input.actorEmail,
        actorName: input.actorName,
        action: 'resubmitted',
        entity: instance.entity,
        entityId: instance.entityId,
        remark: `Resubmitted. Now waiting with you at step ${parked.order} (${parked.name}).`,
      });
    }
  }

  return {
    id: String(instance._id),
    status: instance.status,
    currentStep: instance.currentStep,
    totalSteps: instance.totalSteps,
  };
}

/**
 * The live approval state of one record, for a register's detail view.
 *
 * The register row only knows its own status word; this answers the full
 * question a reader actually has: is a chain open on this record, where is
 * it, who owns the step now, who is next, and what did the earlier steps
 * decide. No chain on the record returns null, not an empty state.
 */
export async function recordApprovalState(
  entity: string,
  ref: string,
): Promise<{
  instanceId: string;
  status: string;
  awaitingUser: string | null;
  currentStep: number;
  totalSteps: number;
  workflowKey: string;
  workflowLabel: string;
  amount: number;
  chain: Array<{ order: number; name: string; role: string; state: 'done' | 'current' | 'pending' }>;
  nextStep: { order: number; name: string; role: string } | null;
  nextOwners: Array<{ name: string; email: string }>;
  actions: Array<{
    stepOrder: number;
    role: string;
    actorEmail: string;
    actorName: string;
    action: string;
    remark: string;
    at: Date;
  }>;
  /** The record this chain runs on: what the approval is actually about. */
  record: {
    ref: string;
    projectId: string | null;
    raisedByName: string;
    raisedAt: Date | null;
    fields: Array<{
      label: string;
      value: string;
      /** A file descriptor when the field is an upload — the signed url,
       *  name and mime so the approval screen can show the document. */
      file?: { url: string; name: string; mimetype: string };
      /** A batch of file descriptors when the field is a multi-upload
       *  (the DSR's site images) — previewable in the approval screen. */
      files?: Array<{ url: string; name: string; mimetype: string }>;
    }>;
  };
} | null> {
  const instance = await ApprovalInstance.findOne({
    entity,
    entityId: ref,
    deletedAt: null,
  })
    .sort({ createdAt: -1 })
    .exec();

  if (!instance) return null;

  const workflow = await Workflow.findOne({
    key: instance.workflowKey,
    deletedAt: null,
  }).exec();

  // What the approval is about: the underlying record's own fields, labelled
  // by the register's field definitions so the reader does not need to know
  // the raw keys.
  const [record, recordType] = await Promise.all([
    DataRecord.findOne({ typeKey: entity, ref, deletedAt: null }).select('data createdBy createdAt projectId').exec(),
    import('../records/record-type.model.js')
      .then((m) => m.RecordType.findOne({ key: entity, deletedAt: null }).select('fields').exec())
      .catch(() => null),
  ]);
  const fieldDefs = recordType?.fields ?? [];
  const recordView = {
    ref,
    projectId: record?.projectId ? String(record.projectId) : null,
    raisedByName: record?.createdBy?.name ?? instance.requestedByEmail,
    raisedAt: record?.createdAt ?? null,
    fields: (record?.data ? Object.entries(record.data) : [])
      .map(([k, v]) => {
        const label = fieldDefs.find((f) => f.key === k)?.label ?? k;
        // Skip empty strings but keep empty tables and arrays so approvers
        // can see the structure even when no documents have been uploaded yet.
        if (v === '' || v === null || v === undefined) return null;
        // A file field stores a descriptor, not text. Carry the descriptor
        // through so the approval screens can render or download the
        // document; a String(v) here would leak "[object Object]".
        if (
          v !== null &&
          typeof v === 'object' &&
          'url' in (v as Record<string, unknown>) &&
          String((v as { url?: unknown }).url ?? '').startsWith('/api/uploads/download')
        ) {
          const f = v as { url: string; name?: string; mimetype?: string; size?: number };
          return {
            label,
            value: f.name || 'Document',
            file: { url: f.url, name: f.name || 'Document', mimetype: f.mimetype || 'application/octet-stream' },
          };
        }
        // A multi-file upload (the DSR's `images` "Site images" batch) stores
        // an array of file descriptors {url, name, size, mimetype}. Detect it
        // before the table branch — which would misread the batch as empty
        // task rows and drop the field — and carry the whole batch through so
        // the approval screen can preview every photo, not a collapsed string.
        if (
          Array.isArray(v) &&
          v.length > 0 &&
          v.every((m) =>
            m !== null &&
            typeof m === 'object' &&
            typeof (m as Record<string, unknown>).url === 'string' &&
            !('task' in (m as Record<string, unknown>)) &&
            !('mainTask' in (m as Record<string, unknown>)) &&
            !('subTasks' in (m as Record<string, unknown>)),
          )
        ) {
          const descs = (v as Array<{ url: string; name?: string; mimetype?: string }>).map((d) => ({
            url: d.url,
            name: d.name || 'File',
            mimetype: d.mimetype || 'application/octet-stream',
          }));
          const n = descs.length;
          return { label, value: `${n} file${n > 1 ? 's' : ''}`, files: descs };
        }
        // A table field (e.g. the DSR plan-task list) is an array of objects.
        // It may arrive as a JSON string from the legacy store, so attempt
        // to parse it before falling back to a string representation.
        let rows: unknown[] = [];
        if (Array.isArray(v)) {
          rows = v;
        } else if (typeof v === 'string') {
          try {
            const parsed = JSON.parse(v);
            rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
          } catch { rows = []; }
        }
        if (rows.length > 0 && rows[0] && typeof rows[0] === 'object') {
          // Collect the day's task files across all task rows so the approval
          // screen can preview them as images/documents instead of a collapsed
          // string. Legacy task files (per-level keys) and the new `files`
          // column are all read, whichever shape the row carries.
          const fileKeys = ['filesTask', 'filesSubTask', 'filesSubTaskL2', 'filesSubTaskL3', 'filesSubTaskL4', 'files'];
          const taskFiles: Array<{ url: string; name: string; mimetype: string }> = [];
          for (const item of rows) {
            const r = item as Record<string, unknown>;
            for (const k of fileKeys) {
              const fv = r[k];
              if (Array.isArray(fv)) {
                for (const f of fv as Array<{ url?: string; name?: string; mimetype?: string }>) {
                  if (f?.url) {
                    taskFiles.push({
                      url: f.url,
                      name: f.name || `Task file (${taskFiles.length + 1})`,
                      mimetype: f.mimetype || 'application/octet-stream',
                    });
                  }
                }
              }
            }
          }
          const lines = rows
            .map((item) => {
              const r = item as Record<string, unknown>;
              // A BOQ / requirement line item carries item/qty/uom, not a
              // task chain — render it as "item · qty uom" so the approval
              // screen shows the requirement's own BQ lines instead of
              // dropping them (the task branch below would read '' and skip).
              const itemText = String(r.item ?? '').trim();
              if (itemText !== '') {
                const qty = String(r.qty ?? '').trim();
                const uom = String(r.uom ?? '').trim();
                const detail = [qty, uom].filter((s) => s !== '').join(' ');
                return detail !== '' ? `${itemText} · ${detail}` : itemText;
              }
              // Task lines: new rows carry the on-demand sub task list on
              // `subTasks`; older rows keep the legacy level keys. Flatten
              // whichever shape is present into the one " / "-joined name line.
              const subs: string[] = Array.isArray(r.subTasks)
                ? (r.subTasks as unknown[]).map((s) => String(s ?? '').trim()).filter((s) => s !== '')
                : [String(r.subTask ?? ''), String(r.subTaskL2 ?? ''), String(r.subTaskL3 ?? ''), String(r.subTaskL4 ?? ''), String(r.activity ?? '')].map((s) => s.trim()).filter((s) => s !== '');
              const name = [String(r.mainTask ?? r.task ?? ''), ...subs]
                .map((s) => s.trim())
                .filter((s) => s !== '')
                .join(' / ');
              if (name === '') return null;
              const pct = String(r.percentComplete ?? r.pct ?? '').trim();
              return pct !== '' ? `${name} (${pct}%)` : name;
            })
            .filter((s): s is string => s !== null);
          // An empty task list that still carries files must not be dropped
          // by the value filter below — fall back to a count line.
          const text =
            lines.length > 0
              ? lines.join('\n')
              : taskFiles.length > 0
                ? `${taskFiles.length} file${taskFiles.length > 1 ? 's' : ''}`
                : '';
          const result: { label: string; value: string; files?: Array<{ url: string; name: string; mimetype: string }> } = {
            label,
            value: text,
          };
          if (taskFiles.length > 0) result.files = taskFiles;
          return result;
        }
        return { label, value: v === null || v === undefined ? '' : String(v) };
      })
      .filter((f): f is { label: string; value: string } => {
        if (!f) return false;
        // Hide only truly empty strings; keep empty tables/arrays so approvers
        // can see the planTasks structure even when no documents are uploaded yet.
        return f.value !== '' && f.value !== null && f.value !== undefined;
      }),
  };
  const steps = workflow
    ? await resolveSteps(workflow.steps, instance.amount, instance.projectId)
    : [];
  const current = steps.find((s) => s.order === instance.currentStep);
  const next = steps.find((s) => s.order > instance.currentStep);

  const nextOwners: Array<{ name: string; email: string }> = [];
  if (instance.status === 'pending' && next) {
    const owners = await User.find({ roleName: next.role, deletedAt: null })
      .select('name email')
      .exec();
    for (const o of owners) nextOwners.push({ name: o.name ?? '', email: o.email });
  }

  return {
    instanceId: String(instance._id),
    status: instance.status,
    awaitingUser: instance.awaitingUser ? String(instance.awaitingUser) : null,
    currentStep: instance.currentStep,
    totalSteps: instance.totalSteps,
    workflowKey: instance.workflowKey,
    workflowLabel: workflow?.label ?? instance.workflowKey,
    amount: instance.amount,
    record: recordView,
    chain: steps.map((st) => ({
      order: st.order,
      name: st.name,
      role: st.role,
      state:
        st.order < instance.currentStep
          ? 'done'
          : st.order === instance.currentStep
            ? instance.status === 'pending'
              ? 'current'
              : 'done'
            : 'pending',
    })),
    nextStep:
      next && instance.status === 'pending'
        ? { order: next.order, name: next.name, role: next.role }
        : null,
    nextOwners,
    actions: instance.actions.map((a) => ({
      stepOrder: a.stepOrder,
      role: a.role,
      actorEmail: a.actorEmail,
      actorName: a.actorName,
      action: a.action,
      remark: a.remark,
      at: a.at,
    })),
  };
}

/**
 * Live chain position for a register's rows, one request.
 *
 * The register list shows a status word; the column behind this function
 * answers "where is it right now" for every row at once. Returns, per ref,
 * the newest instance's position: status, current step, the next step and
 * who owns it. No instance on a ref means no entry, not a default.
 */
export async function recordApprovalStatesFor(
  entity: string,
  refs: string[],
): Promise<
  Record<
    string,
    {
      status: string;
      awaitingUser: boolean;
      currentStep: number;
      totalSteps: number;
      nextStep: { order: number; name: string; role: string } | null;
      nextOwners: string[];
    }
  >
> {
  if (refs.length === 0) return {};

  // The newest instance per ref is the live one; older ones were resubmits.
  // One aggregation, no row cap: a capped natural-order find drops the NEWEST
  // instances once an entity's history outgrows the cap, so affected register
  // rows read as "no chain" and a re-send died on 409 ALREADY_STARTED.
  const grouped = await ApprovalInstance.aggregate([
    { $match: { entity, entityId: { $in: refs }, deletedAt: null } },
    { $sort: { entityId: 1, updatedAt: -1 } },
    { $group: { _id: '$entityId', inst: { $first: '$$ROOT' } } },
  ]);
  const instances: IApprovalInstance[] = grouped.map((g) => (g.inst as unknown as IApprovalInstance));
  const latest = new Map<string, IApprovalInstance>();
  for (const inst of instances) {
    latest.set(inst.entityId, inst);
  }

  const keys = [...new Set([...latest.values()].map((i) => i.workflowKey))];
  const workflows = await Workflow.find({ key: { $in: keys }, deletedAt: null })
    .select('key steps label')
    .exec();
  const wfMap = new Map(workflows.map((w) => [w.key, w]));

  const byRef: Record<string, {
    status: string;
    awaitingUser: boolean;
    currentStep: number;
    totalSteps: number;
    nextStep: { order: number; name: string; role: string } | null;
    nextOwners: string[];
  }> = {};

  const ownerRoles = new Set<string>();
  for (const [ref, inst] of latest) {
    const workflow = wfMap.get(inst.workflowKey);
    const steps = workflow ? applicableSteps(workflow.steps, inst.amount) : [];
    const pending = inst.status === 'pending';
    const next = pending ? steps.find((s) => s.order > inst.currentStep) ?? null : null;
    if (next) ownerRoles.add(next.role);
    byRef[ref] = {
      status: inst.status,
      awaitingUser: !!inst.awaitingUser,
      currentStep: inst.currentStep,
      totalSteps: steps.length,
      nextStep: next ? { order: next.order, name: next.name, role: next.role } : null,
      nextOwners: [],
    };
  }

  if (ownerRoles.size > 0) {
    const owners = await User.find({ roleName: { $in: [...ownerRoles] }, deletedAt: null })
      .select('roleName name')
      .exec();
    const ownersByRole = new Map<string, string[]>();
    for (const o of owners) {
      const list = ownersByRole.get(o.roleName) ?? [];
      list.push(o.name ?? '');
      ownersByRole.set(o.roleName, list);
    }
    for (const state of Object.values(byRef)) {
      if (state.nextStep) state.nextOwners = ownersByRole.get(state.nextStep.role) ?? [];
    }
  }

  return byRef;
}

/**
 * The decision trail for one instance, readable by anyone with workflow:view.
 *
 * Returns the full action history so an approver can see what earlier steps
 * decided and what note each left. Not admin-gated: the queue's "view notes"
 * link needs it, and a regular approver is not an admin.
 */
export async function getInstanceTrail(instanceId: string): Promise<{
  actions: Array<{
    stepOrder: number;
    role: string;
    actorEmail: string;
    actorName: string;
    action: string;
    remark: string;
    at: Date;
  }>;
  awaitingUser: string | null;
}> {
  const inst = await ApprovalInstance.findOne({ _id: instanceId, deletedAt: null }).exec();
  if (!inst) {
    throw errors.notFound('Approval not found');
  }

  return {
    actions: inst.actions.map((a) => ({
      stepOrder: a.stepOrder,
      role: a.role,
      actorEmail: a.actorEmail,
      actorName: a.actorName,
      action: a.action,
      remark: a.remark,
      at: a.at,
    })),
    awaitingUser: inst.awaitingUser ? String(inst.awaitingUser) : null,
  };
}

/**
 * The approval queue for one actor.
 *
 * Returns instances whose current step is owned by the actor's role, within the
 * actor's project scope. Approval is role-based, not project-team-based: a
 * Commercial/Finance user sees every in-scope item their role owns, with no
 * team-membership row required. The queue spans every module (one inbox).
 */
export async function queueFor(
  actorRole: string,
): Promise<unknown[]> {
  const workflowKeys = (
    await Workflow.find({ isActive: true, deletedAt: null }).select('key steps').exec()
  ).map((w) => w.key);

  const filter: Record<string, unknown> = {
    status: 'pending',
    // A return parks the item with the requester (awaitingUser set). Those are
    // not in any approver's inbox until resubmitted, so exclude them here.
    awaitingUser: null,
    workflowKey: { $in: workflowKeys },
  };

  // The fetch cap outruns the role filter: pending instances of EVERY
  // workflow are pulled here and narrowed per role in JS below, so a small
  // cap silently drops the NEWEST items — auto-opened chains (milestones,
  // DSRs) park on an approver role for days, and once the total pending
  // passes the cap, fresh items never reach any inbox while the oldest
  // survivors keep showing. 1000 covers the multi-project scale; if pending
  // instances ever outrun it, the same symptom returns and this cap goes
  // up again (or the filter moves into Mongo, which it cannot yet — the
  // owning role is derived from the live workflow definition, not stored).
  const instances = await ApprovalInstance.find(filter)
    .sort({ createdAt: 1 })
    .limit(1000)
    .exec();

  // Fetch every workflow definition once, then narrow to instances whose
  // current step is owned by this role.
  const allWorkflows = await Workflow.find({ isActive: true, deletedAt: null })
    .select('key steps')
    .exec();
  const workflowMap = new Map(allWorkflows.map((w) => [w.key, w.steps]));

  // The queue is role-keyed, not team-keyed: any holder of the step's role
  // sees the item, on any project. Platform roles (superadmin, ceo) see
  // every pending item, because they may act on any step.
  const isPlatform = actorRole === 'superadmin' || actorRole === 'ceo';

  const result: unknown[] = [];

  // What each item is: the underlying record's title (the register's
  // titleField value, e.g. the BOQ item or PO item), so a card reads
  // "VAP-0001 — Bharat Steel advance ₹4L" instead of just the ref code.
  // One type fetch + one record fetch for the whole queue.
  const entities = [...new Set(instances.map((i) => i.entity))];
  const refsByEntity = new Map<string, Set<string>>();
  for (const i of instances) {
    const s = refsByEntity.get(i.entity) ?? new Set();
    s.add(i.entityId);
    refsByEntity.set(i.entity, s);
  }
  const typeDocs = await import('../records/record-type.model.js')
    .then((m) => m.RecordType.find({ key: { $in: entities }, deletedAt: null }).select('key titleField').exec())
    .catch(() => [] as import('../records/record-type.model.js').IRecordType[]);
  const titleByType = new Map(typeDocs.map((t) => [t.key, t.titleField ?? '']));
  const titleMap = new Map<string, string>();
  for (const [entity, refs] of refsByEntity) {
    const titleField = titleByType.get(entity) ?? '';
    if (!titleField) continue;
    const rows: IRecord[] = await DataRecord.find({
      typeKey: entity,
      ref: { $in: [...refs] },
      deletedAt: null,
    })
      .select('ref data')
      .limit(500)
      .exec()
      .catch(() => [] as IRecord[]);
    for (const r of rows) {
      const v = r.data?.[titleField];
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        titleMap.set(`${entity}:${r.ref}`, String(v).trim());
      }
    }
  }

  for (const instance of instances) {
    const steps = workflowMap.get(instance.workflowKey);
    if (!steps) continue;

    const applicable = applicableSteps(steps, instance.amount);
    let step = applicable.find((s) => s.order === instance.currentStep);
    if (!step) {
      // The live chain was edited while this item was in flight: the parked
      // step no longer exists. Self-heal to the next live step (the same rule
      // act() applies) and persist it, so the item reroutes to whoever now
      // owns the chain instead of vanishing from every queue.
      const next = applicable.find((s) => s.order > instance.currentStep);
      if (!next) continue;
      instance.currentStep = next.order;
      instance.totalSteps = applicable.length;
      await instance.save();
      step = next;
    }

    // Regular users see only the steps their role owns. Platform roles
    // (superadmin, ceo) see every pending item, because they may act on any
    // step. No team-membership narrowing: approval is role-based, within the
    // caller's project scope.
    if (!isPlatform && step.role !== actorRole) continue;

    const projectId = instance.projectId ? String(instance.projectId) : '';

    result.push({
      id: String(instance._id),
      entity: instance.entity,
      entityId: instance.entityId,
      // The record's own title. Empty when the register has no titleField or
      // the record no longer exists — the card falls back to the ref code.
      title: titleMap.get(`${instance.entity}:${instance.entityId}`) ?? '',
      amount: instance.amount,
      // Pre-existing instances carry no priority. Fall back to Medium so the
      // queue column never renders blank; the UI applies the same default.
      priority: instance.priority ?? 'Medium',
      projectId,
      stepOrder: step.order,
      stepName: step.name,
      // Live total against the current chain definition, not the start-time
      // snapshot: an admin edit mid-flight must not leave the queue showing
      // a stale step count.
      totalSteps: applicable.length,
      requestedByEmail: instance.requestedByEmail,
      createdAt: instance.createdAt,
      // Live chain with per-step states, so the queue row shows where this
      // item sits in its workflow: which steps are passed, which one is
      // waiting on this role, which are still ahead.
      chain: applicable.map((st) => ({
        order: st.order,
        name: st.name,
        role: st.role,
        state:
          st.order < step.order
            ? 'done'
            : st.order === step.order
              ? 'current'
              : 'pending',
      })),
      actions: instance.actions.map((a) => ({
        stepOrder: a.stepOrder,
        role: a.role,
        actorEmail: a.actorEmail,
        actorName: a.actorName,
        action: a.action,
        remark: a.remark ?? '',
        at: a.at,
      })),
    });
  }

  return result;
}

/**
 * CR-22: read the approved onboarding row and hand it to the auto-create
 * service. The service parses the service selection and creates the project;
 * this wrapper is where the act path stays a single, catchable call.
 */
async function runOnboardingCreate(
  instance: { entity: string; entityId: string },
  actor: { id: string; email: string; name: string },
): Promise<void> {
  const row = await DataRecord.findOne({
    typeKey: instance.entity,
    ref: instance.entityId,
    deletedAt: null,
  }).exec();
  if (!row) return;
  const createdId = await createProjectFromOnboarding({ onboarding: row, actor });
  // Flip the onboarding row to its terminal status only when the create
  // actually happened. A failed auto-create leaves the row where it is so
  // the reason is visible and the create can be retried, not silently marked
  // approved against a project that does not exist.
  if (createdId) {
    row.data = { ...(row.data as Record<string, unknown>), status: 'Approved' };
    await row.save();
  }
}

/**
 * CR-31: read the approved client_onboarding (KYC) row and create the Client
 * master from its clientName / orgName so the client shows in the project
 * wizard dropdown. Same shape as the vendor onboarding hook: the row flips
 * to Approved only when the master row actually landed, so a failed create
 * is visible and retryable. A client already in the master (same name, any
 * case) is linked, not duplicated.
 */
async function runClientOnboardingCreate(
  instance: { entity: string; entityId: string },
  actor: { id: string; email: string; name: string },
): Promise<void> {
  const row = await DataRecord.findOne({
    typeKey: instance.entity,
    ref: instance.entityId,
    deletedAt: null,
  }).exec();
  if (!row) return;

  const data = row.data as Record<string, unknown>;
  const clientName = String(data.clientName ?? '').trim();
  const orgName = String(data.orgName ?? '').trim();
  const name = clientName || orgName;
  if (!name) {
    logger.warn({ ref: row.ref }, 'client onboarding row has no client name, no Client master created');
    return;
  }

  // Same name (any case) already in the master wins: link, do not duplicate.
  const existing = await Client.findOne({
    name: new RegExp(`^${escapeRegExp(name)}$`, 'i'),
    deletedAt: null,
  }).exec();

  let client = existing;
  if (!client) {
    // The KYC file's person table becomes the client's named contacts. The
    // KYC file carries no service selection, so services stays empty; an
    // admin ticks the client's service lines on the Clients page.
    const persons = Array.isArray(data.persons) ? (data.persons as Array<Record<string, unknown>>) : [];
    const contacts = persons
      .map((p) => ({
        name: String(p.name ?? '').trim(),
        designation: String(p.role ?? '').trim(),
        email:
          String(p.emailIds ?? '')
            .split(/[,\s;]+/)
            .map((s) => s.trim())
            .filter(Boolean)[0]
            ?.toLowerCase() ?? '',
        mobile:
          String(p.contactNumbers ?? '')
            .split(/[,\s;/]+/)
            .map((s) => s.trim())
            .filter(Boolean)[0] ?? '',
        approverLevel: 'Other' as const,
      }))
      .filter((c) => c.name);
    const first = contacts[0];

    client = await Client.create({
      code: await uniqueClientCode(name),
      name,
      plant: '',
      services: [],
      contacts,
      contactName: first?.name ?? '',
      contactEmail: first?.email ?? String(data.orgEmail ?? '').trim().toLowerCase(),
      contactPhone: first?.mobile ?? String(data.orgMobile ?? '').trim(),
      externalRef: '',
      isActive: true,
    });

    logger.info(
      { ref: row.ref, client: String(client._id), code: client.code, actor: actor.email },
      'Client master created from client onboarding approval',
    );
  }

  row.data = {
    ...(row.data as Record<string, unknown>),
    status: 'Approved',
    createdClientId: String(client._id),
  };
  row.clientId = client._id;
  row.markModified('data');
  await row.save();
}

/** Escapes a literal string for use inside a RegExp. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Short uppercase client code from a name — same rule the Clients admin uses. */
function deriveClientCode(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['pvt', 'ltd', 'llp', 'the'].includes(w.toLowerCase()));
  const head = (words[0] ?? name.replace(/[^a-zA-Z0-9]/g, '')).toUpperCase();
  return head.slice(0, 24) || 'CLIENT';
}

/** The derived code, suffixed -2, -3 ... when the unique code index is taken. */
async function uniqueClientCode(name: string): Promise<string> {
  const base = deriveClientCode(name);
  let candidate = base;
  let n = 1;
  // The code index is unique across soft-deleted rows too, so check every row.
  while (await Client.exists({ code: candidate })) {
    n += 1;
    candidate = `${base}-${n}`;
  }
  return candidate;
}

/**
 * CR-25: read the approved scope_change row and rewrite the target project's
 * service lines. The project is the row's `data.project` ref, not the
 * generic projectId (the engine does not map ref fields onto it). Same shape
 * as the onboarding hook: never throws into the act path; the row only flips
 * to Approved when the apply actually ran.
 */
async function runScopeChangeApply(
  instance: { entity: string; entityId: string },
  actor: { id: string },
): Promise<void> {
  const row = await DataRecord.findOne({
    typeKey: instance.entity,
    ref: instance.entityId,
    deletedAt: null,
  }).exec();
  if (!row) return;

  const data = row.data as Record<string, unknown>;
  const projectId = String(data.project ?? '').trim();
  if (!projectId) return;

  const targetStages = parseServiceSelection(String(data.newServices ?? ''));
  if (targetStages.length === 0) return;

  const result = await applyServiceLines(projectId, targetStages, actor);
  if (result.added.length > 0 || result.dropped.length > 0) {
    row.data = {
      ...data,
      status: 'Approved',
      appliedAdded: result.added.join(', '),
      appliedDropped: result.dropped.join(', '),
    };
  } else {
    row.data = { ...data, status: 'Approved' };
  }
  await row.save();
}

/**
 * CR-28: read the approved vendor_onboarding row and open the vendor in the
 * Vendor master from its fields. Same shape as the onboarding auto-create:
 * the row flips to Approved only when the master row actually landed, so a
 * failed create is visible and retryable. A duplicate proposal (the vendor
 * name already in the master) leaves the row Approved without a second row.
 */
async function runVendorOnboardingCreate(
  instance: { entity: string; entityId: string },
  actor: { id: string; email: string; name: string },
): Promise<void> {
  const row = await DataRecord.findOne({
    typeKey: instance.entity,
    ref: instance.entityId,
    deletedAt: null,
  }).exec();
  if (!row) return;

  const data = row.data as Record<string, unknown>;
  const vendorName = String(data.vendor ?? '').trim();
  if (!vendorName) return;

  // The AVL and the master both key off the vendor name, so a name already
  // in the master wins: no second row, just the approval recorded.
  const existing = await DataRecord.findOne({
    typeKey: 'vendor_master',
    deletedAt: null,
  }).where({ 'data.vendor': vendorName }).exec();

  const doc = await Counter.findByIdAndUpdate(
    'vendor_master',
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  ).exec();
  const seq = doc ? doc.seq : 1;

  if (!existing) {
    await DataRecord.create({
      typeKey: 'vendor_master',
      seq,
      ref: `VND-${String(seq).padStart(4, '0')}`,
      projectId: row.projectId ?? null,
      clientId: null,
      data: {
        vendor: vendorName,
        category: data.category,
        contact: data.contact,
        gstin: data.gstin,
        bankAccountName: data.bankAccountName,
        bankName: data.bankName,
        bankAccountNo: data.bankAccountNo,
        ifsc: data.ifsc,
        // SOP flow: a chain-approved vendor is straight to Active — the
        // Finance and Procurement Head steps of the chain are the SOP's
        // verification and approval ladder.
        status: 'Active',
        // file fields store { url, name, size, mimetype }; pass the object
        // through untouched when present, omit it when not.
        ...(hasFileValue(data.cancelledCheque) ? { cancelledCheque: data.cancelledCheque } : {}),
      },
      createdBy: actor,
      updatedBy: actor,
      isActive: true,
      deletedAt: null,
    });
  }

  row.data = {
    ...(row.data as Record<string, unknown>),
    status: 'Approved',
    ...(existing ? { remark: `Already in Vendor master as ${existing.ref}` } : {}),
  };
  await row.save();
}

// A file field is either absent or an object { url, name, ... }; the hook
// copies it only when it actually holds a value.
function hasFileValue(value: unknown): boolean {
  return !!value && typeof value === 'object';
}

/** Marks an approval cancelled. Used when the document is withdrawn. */
export async function cancel(instanceId: string, actorRole: string): Promise<void> {
  const instance = await ApprovalInstance.findOne({ _id: instanceId, deletedAt: null }).exec();
  if (!instance) {
    throw errors.notFound('Approval not found');
  }

  if (instance.status !== 'pending') {
    throw errors.conflict(`This approval is already ${instance.status}`);
  }

  if (actorRole !== 'superadmin' && actorRole !== 'ceo') {
    throw errors.forbidden('Only an administrator may cancel an approval');
  }

  instance.status = 'cancelled';
  instance.completedAt = new Date();
  await instance.save();
}

/**
 * Flips the underlying record's data.status to match the chain outcome.
 *
 * Only runs for the record types that open a chain (boq_register,
 * purchase_requirements, purchase_orders, ra_bills). The record's entity is
 * the type key and entityId is the record's ref, so one query by type + ref
 * finds the row. Never throws into the act path — a failed sync is a data
 * inconsistency, not a reason to roll back the approval.
 */
/**
 * When the project engineer signs off a daily site report, the % the
 * engineer typed certifies the progress. The report's plan-tasks table
 * (one row per main task / sub task / %) drives the write: each task's
 * name gets its own % — not one number for the whole report. This stamps
 * both the WBS register (the task rows) and the project planner's stored
 * plan (the Gantt nodes), so the plan reflects the verified numbers the
 * engineer typed, not the report's draft.
 *
 * Older reports hold the single-pick shape: one main task, one sub task,
 * one report-level % complete. When the plan-tasks table is absent or
 * empty, that one % is used for both of its picked tasks, so a report
 * written before the table landed still certifies on approval.
 *
 * The DSR row stores the picked tasks as the plan's task text (the picker's
 * title), so the match is by name, case-insensitively. A missing field or
 * an unmatchable task is a no-op, never a failure that would block the
 * approval that just closed — a progress sync is a data nicety, not the
 * decision.
 */
export async function syncDsrProgress(instance: { entity: string; entityId: string; projectId?: unknown; requestedBy?: unknown }): Promise<void> {
  if (instance.entity !== 'dsr_entries') return;
  const dsr = await DataRecord.findOne(
    { typeKey: 'dsr_entries', ref: instance.entityId, deletedAt: null },
  ).select('data').exec();
  if (!dsr) {
    logger.warn({ ref: instance.entityId }, 'DSR progress sync: DSR row not found');
    return;
  }

  const data = dsr.data as Record<string, unknown>;
  /** Task name (trimmed) -> the certified %. Two rows naming the same task
   * keep the larger %: a report never certifies less than it already said. */
  const pctByName = new Map<string, number>();
  const cert = (rawName: unknown, rawPct: unknown): void => {
    const name = String(rawName ?? '').trim();
    if (name === '') return;
    // A blank % is "not reported yet", not a 0 to stamp: certifying 0 on a
    // task that a settled report already moved forward would roll it back.
    if (rawPct === '' || rawPct === null || rawPct === undefined) return;
    const pct = Number(rawPct);
    if (!Number.isFinite(pct) || pct < 0) return;
    const clamped = Math.min(100, Math.round(pct));
    const key = name.toLowerCase();
    pctByName.set(key, Math.max(pctByName.get(key) ?? 0, clamped));
  };

  const rows = Array.isArray(data.planTasks) ? (data.planTasks as Array<Record<string, unknown>>) : [];
  /** The sub-task names on a plan row: the new on-demand `subTasks` list, or
   *  the legacy level columns (subTask / L2 / L3 / L4 / activity) on older
   *  rows. Both shapes certify the same way. */
  const subNames = (row: Record<string, unknown>): string[] =>
    Array.isArray(row.subTasks)
      ? (row.subTasks as unknown[]).map((s) => String(s ?? '').trim()).filter((s) => s !== '')
      : [row.subTask, row.subTaskL2, row.subTaskL3, row.subTaskL4, row.activity].map((s) => String(s ?? '').trim()).filter((s) => s !== '');
  let usedTable = false;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const main = String(row.mainTask ?? row.task ?? '').trim();
    const subs = subNames(row);
    // Quantity columns drive the %: with both on the row, the certified %
    // converts as actual / estimated × 100 (capped at 100). The form does
    // the same live; this is the approval-time authority so a report edited
    // around the cap still certifies the converted number, not a stale one.
    const est = Number(row.qtyEstimated);
    const act = Number(row.qtyActual);
    let pct: unknown = row.percentComplete;
    if (Number.isFinite(est) && est > 0 && Number.isFinite(act)) {
      pct = Math.min(100, Math.round((act / est) * 100));
    }
    if (main === '' && subs.length === 0 && !Number.isFinite(Number(pct))) continue;
    cert(main, pct);
    for (const s of subs) cert(s, pct);
    if (main !== '' || subs.length > 0) usedTable = true;
  }
  // Legacy shape: one % complete for the report's picked main + sub tasks.
  let legacyMain = '';
  let legacySub = '';
  if (!usedTable) {
    legacyMain = String(data.planTask ?? '').trim();
    legacySub = String(data.subTask ?? '').trim();
    cert(data.planTask, data.percentComplete);
    cert(data.subTask, data.percentComplete);
  }

  logger.info(
    {
      ref: instance.entityId,
      projectId: instance.projectId ? String(instance.projectId) : '(none)',
      planTaskRows: rows.length,
      tasksCertified: [...pctByName.entries()].map(([n, p]) => `${n}=${p}%`),
    },
    'DSR progress sync: read DSR row',
  );
  if (pctByName.size === 0) {
    logger.warn({ ref: instance.entityId }, 'DSR progress sync: no tasks to certify');
    return;
  }

  // The task rows: every WBS row whose description names a certified task
  // moves to that task's % and, once it is fully complete, its status word
  // reads Completed like any settled row. The planner mirrors its task
  // names into the WBS register verbatim, so an exact $in on the names the
  // report picked (the table's rows, or the legacy single-pick fields) finds
  // the rows. Tasks that are not yet in the WBS are created as Activity rows
  // so the DSR's "other task" entries land in Planning & Tasks immediately
  // on approval, not silently dropped.
  const taskNames = [
    ...new Set(
      rows
        .flatMap((row) => [String(row.mainTask ?? row.task ?? '').trim(), ...subNames(row)])
        .concat(usedTable ? [] : [legacyMain, legacySub])
        .filter((s) => s !== ''),
    ),
  ];
  const taskNameSet = new Set(taskNames.map((n) => n.toLowerCase()));
  /** Sub task -> its main task: new planner nodes append under the
   * main task so the Gantt tree shape is kept, not a flat pile of roots. */
  const taskParents = new Map<string, string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const main = String(row.mainTask ?? row.task ?? '').trim();
    for (const sub of subNames(row)) {
      if (sub !== '' && main !== '') taskParents.set(sub.toLowerCase(), main.toLowerCase());
    }
  }
  if (!usedTable && legacySub !== '' && legacyMain !== '') taskParents.set(legacySub.toLowerCase(), legacyMain.toLowerCase());
  const wbs = await DataRecord.find({
    typeKey: 'wbs_register',
    deletedAt: null,
    ...(instance.projectId ? { projectId: instance.projectId } : {}),
    'data.description': { $in: taskNames },
  }).exec();
  const wbsMatches: Array<{ ref: string; pct: number }> = [];
  const matchedNames = new Set<string>();
  for (const row of wbs) {
    const d = row.data as Record<string, unknown>;
    const name = String(d.description ?? '').trim();
    const key = name.toLowerCase();
    if (name !== '') matchedNames.add(key);
    const pct = pctByName.get(key) ?? 0;
    try {
      const patch: Record<string, unknown> = { 'data.progress': pct };
      if (pct >= 100) patch['data.status'] = 'Completed';
      await DataRecord.updateOne(
        { _id: row._id },
        { $set: patch },
      ).exec();
      wbsMatches.push({ ref: row.ref, pct });
    } catch (err) {
      logger.warn({ ref: row.ref, entity: 'wbs_register', err: String(err) }, 'DSR progress sync failed');
    }
  }
  const unmatchedTasks = taskNames.filter((n) => !matchedNames.has(n.toLowerCase()));
  if (unmatchedTasks.length > 0 && instance.projectId) {
    try {
      const existingWbs = await DataRecord.find({
        typeKey: 'wbs_register',
        deletedAt: null,
        projectId: instance.projectId,
      })
        .select('data.wbsCode')
        .exec();
      let maxNum = 0;
      for (const r of existingWbs) {
        const code = String(r.data?.wbsCode ?? '');
        const m = code.match(/WBS-(\d+)/);
        const numStr = m?.[1];
        if (numStr !== undefined) maxNum = Math.max(maxNum, parseInt(numStr, 10));
      }
      // Resolve the requester's name for the actor fields on the new rows.
      const requesterUser = await User.findById(instance.requestedBy)
        .select('name email')
        .exec();
      const actorObj: IActor = {
        id: String(instance.requestedBy ?? ''),
        email: requesterUser?.email ?? '',
        name: requesterUser?.name ?? '',
      };
      const newRows = unmatchedTasks.map((name, i) => {
        const num = maxNum + 1 + i;
        const wbsCode = `WBS-${String(num).padStart(2, '0')}`;
        const pct = pctByName.get(name.toLowerCase()) ?? 0;
        return {
          typeKey: 'wbs_register' as const,
          ref: wbsCode,
          projectId: instance.projectId,
          clientId: null,
          data: {
            wbsCode,
            description: name,
            level: 'Activity',
            status: pct >= 100 ? 'Completed' : 'Baseline',
            progress: pct,
            source: 'dsr_sync',
          },
          createdBy: actorObj,
          updatedBy: actorObj,
          isActive: true,
          deletedAt: null,
        };
      });
      await DataRecord.create(newRows);
      logger.info(
        { ref: instance.entityId, newRows: newRows.length, refs: newRows.map((r) => r.ref) },
        'DSR progress sync: created WBS rows for unmatched tasks',
      );
    } catch (err) {
      logger.warn({ ref: instance.entityId, err: String(err) }, 'DSR progress sync: WBS row creation failed');
    }
  }
  logger.info(
    { ref: instance.entityId, wbsMatches, unmatchedTasks },
    'DSR progress sync: WBS rows processed',
  );

  // The Gantt node: the freshest project_planner row's flat plan JSON. A
  // node's name is its task's text, so the same name match finds it and
  // stamps the pct. The write is the plan's own JSON, so the browser's
  // CPM engine recomputes the roll-up from it on the next open. Unmatched
  // tasks (not in the plan JSON either) are appended as leaf nodes so the
  // Gantt reflects the new activities too.
  try {
    const plans = await DataRecord.find({
      typeKey: 'project_planner',
      deletedAt: null,
      ...(instance.projectId ? { projectId: instance.projectId } : {}),
    })
      .select('data updatedAt')
      .sort({ updatedAt: -1 })
      .limit(1)
      .exec();
    const planDoc = plans[0];
    const plan = String(planDoc?.data?.plan ?? '');
    logger.info(
      {
        ref: instance.entityId,
        plannerRows: plans.length,
        hasPlanJson: plan.length > 0,
        nodeCount: plan ? (JSON.parse(plan) as unknown[]).length : 0,
      },
      'DSR progress sync: read planner row',
    );
    if (planDoc && plan) {
      const nodes: Array<{ id: number; p: number | null; name: string; dur?: number; pct: number; pred?: number[]; open?: boolean }> = JSON.parse(plan);
      const hit = new Set<number>();
      const matchedPlanNames = new Set<string>();
      for (const n of nodes) {
        const nm = String(n.name ?? '').trim();
        if (nm !== '') matchedPlanNames.add(nm.toLowerCase());
        const pct = nm !== '' ? pctByName.get(nm.toLowerCase()) : undefined;
        if (pct === undefined) continue;
        n.pct = pct;
        hit.add(n.id);
      }
      // Append unmatched tasks from the DSR as new leaf nodes so they
      // appear in the Gantt on the next open. Each lands under its main task
      // when that main task is already in the plan (or was just appended, so
      // the sub task nests under it); otherwise it is a new root.
      const idByName = new Map<string, number>(nodes.map((n) => [String(n.name ?? '').trim().toLowerCase(), n.id]));
      const unmatchedForPlanner = taskNames.filter((n) => !matchedPlanNames.has(n.toLowerCase()));
      let nextId = nodes.length > 0 ? Math.max(...nodes.map((n) => n.id)) + 1 : 1;
      for (const name of unmatchedForPlanner) {
        const pct = pctByName.get(name.toLowerCase()) ?? 0;
        const key = name.toLowerCase();
        const parentKey = taskParents.get(key);
        const parentId = parentKey !== undefined ? idByName.get(parentKey) ?? null : null;
        const newId = nextId++;
        idByName.set(key, newId);
        nodes.push({ id: newId, p: parentId ?? null, name, dur: 1, pct, pred: [], open: false });
      }
      logger.info(
        { ref: instance.entityId, planNodesHit: hit.size, planNodeIds: [...hit], planNodesAdded: unmatchedForPlanner.length },
        'DSR progress sync: planner nodes processed',
      );
      if (hit.size > 0 || unmatchedForPlanner.length > 0) {
        planDoc.set('data.plan', JSON.stringify(nodes));
        planDoc.markModified('data');
        await planDoc.save();
        logger.info({ ref: instance.entityId }, 'DSR progress sync: planner plan saved');
      }
    }
  } catch (err) {
    logger.warn({ ref: instance.entityId, entity: 'dsr_entries', err: String(err) }, 'DSR plan-node progress sync failed');
  }
}

/**
 * The next process after a raised PO is approved: the order's delivery moves
 * into the expediting log. The expediting row opens here — when the chain
 * clears — not only on the vendor's 'Accepted' word, so an approved order
 * is in the delivery process even before the vendor formally confirms. The
 * expeditingRef stamp makes it a one-shot: the secondary vendor-acceptance
 * trigger is a no-op once the row exists. Best-effort like the other record
 * hooks: a failure logs, the approval outcome is already recorded.
 */
async function openExpeditingOnPoApproval(
  instance: { entity: string; entityId: string },
  actor: { id: string; email: string; name: string },
): Promise<void> {
  if (instance.entity !== 'purchase_orders') return;
  try {
    const po = await DataRecord.findOne({
      typeKey: instance.entity,
      ref: instance.entityId,
      deletedAt: null,
    }).exec();
    if (!po) return;
    await openExpeditingForPo(po, actor);
  } catch (err) {
    logger.warn(
      { ref: instance.entityId, err: String(err) },
      'expediting row auto-open on PO approval failed',
    );
  }
}

async function syncRecordStatus(
  instance: { entity: string; entityId: string; workflowKey?: string },
  outcome: 'approved' | 'rejected' | 'returned',
): Promise<void> {
  const CHAIN_TYPES = new Set([
    'boq_register',
    'purchase_requirements',
    'purchase_orders',
    'ra_bills',
    // CR-30: the four missing procurement flows. Each is a register row whose
    // status the chain owns, so completion flips it like any other.
    'po_amendments',
    'vendor_payments',
    'advance_payments',
    'raise_po',
    // BOQ Indent Desk: the indent row's status the chain owns — Under
    // approval in flight, its own words on decision.
    'boq_indents',
    // Client matrix 18.1 row 6: the DSR report chain. The row's own status
    // vocabulary is WIP / Requesting / Approved / Query raised / Reversed,
    // so its sync map differs from the approval-word registers.
    'dsr_entries',
    // A commissioning test that clears its chain (lead, PM, client sign-off)
    // is a Passed test; a rejection or return sends it back to In progress /
    // Failed in the register's own words.
    'commissioning_tests',
    // The DCI row release chain (compliance -> PM -> client review code).
    // The row's vocabulary is WIP / Requesting / In client review /
    // Awaiting review / Issued / Overdue / Approved / IFC / AFC / Returned /
    // Superseded / Withdrawn, so it syncs into those words too.
    'dci_documents',
    // Goods receipt posting (store keeper -> PM). Approving the chain is what
    // books the receipt: the GRN flips to Accepted and the PO roll-up counts
    // it toward the PO's received quantity, closing the PO when fully met.
    'goods_receipts',
    // HSE permit to work (PM review of controls -> management sanction).
    // Sanctioning the permit is what makes it a live clearance: approved
    // reads Active for the validity window; a rejection closes the permit;
    // a return sends it back to Open for rework and resubmission.
    'hse_permits',
    // Handover acceptance gate (PM review -> management sign-off -> client
    // acknowledgment). The chain completing is the handover being accepted:
    // approved reads Accepted, a rejection reads Rejected, and a return
    // sends the row back to In progress for rework and resubmission.
    'handover_acceptance',
    // ITP hold point sign-off (QA/QC inspect -> client witness -> director
    // sign-off). A cleared hold point is a Passed inspection; a rejection or
    // failed witness reads Failed; a return sends it back to Open for
    // rework and re-inspection.
    'itp_plans',
    // Matrix row 5: a material issue slip (store / site -> PM). Approving the
    // chain is what actually releases the material: approved reads Issued;
    // a rejection reads Rejected; a return sends it back to Open for the
    // store to re-issue.
    'material_issue',
    // Client onboarding (commercial verification -> CEO approval). The row's
    // own words are Raised / Under approval / Approved / Rejected. The
    // auto-create-project hook on chain completion is separate and already
    // in act(); this sync is what flips the row itself.
    'onboarding',
    // CR-31: the client KYC file runs the same onboarding_approval chain.
    // Its approval hook (act()) creates the Client master; this sync covers
    // the rejection and return outcomes the hook does not see.
    'client_onboarding',
    // CR-28: vendor onboarding. Same Raised / Under approval / Approved /
    // Rejected vocabulary as the client onboarding row. Approval is handled
    // by the auto-create hook; rejection and return sync here.
    'vendor_onboarding',
    // Scope change (commercial verification -> CEO approval). The row's
    // words match onboarding's; the CR-25 apply hook on chain completion is
    // separate — this sync flips the row's own status.
    'scope_change',
    // Variation approval (matrix row 7, PM -> commercial / finance ->
    // management). The row's words are Raised / Under approval / Approved /
    // Rejected.
    'variation',
    // NCR / CAR closure (QA/QC verification -> PM acceptance -> director
    // sign-off). Verifying the corrective action closes the NCR; a rejection
    // reopens it; a return sends it back to In progress for rework.
    'ncr_register',
    // RFI closure (owner answer -> PM review -> raiser closure). Clearing the
    // chain is the RFI being Closed; a rejection reopens it; a return leaves
    // it Answered for the owner to answer again.
    'rfi_register',
    // Performance test witness (engineering record -> client witness -> PM
    // acceptance). A cleared guarantee test is an Achieved test; a rejection
    // reads Not achieved; a return re-runs the test (In progress).
    'performance_tests',
    // Pre-dispatch inspection (MDDC, QA/QC -> PM). Clearing it reads
    // Cleared; a rejection or a return sends the inspection back to Open
    // for re-check at the vendor works.
    'dispatch_clearances',
    // Document publication (CR-18, compliance -> PM). Publishing reads
    // Published; a rejection or a return sends the row back to Open for
    // rework and re-publication.
    'document_publication',
  ]);
  if (!CHAIN_TYPES.has(instance.entity)) return;

  // PR rows track their pipeline in data.stage, not data.status — the
  // register has no status field, so the generic sync below would write a
  // key the screen never reads. A standard-ladder PR that clears its chain
  // reads Mgmt approval (the top of the ladder, next stop RFQ). Two
  // routes end in the terminal Approved word instead: a DSR-raised,
  // BQ-tied requirement rode the DSR sign-off chain and graduated into the
  // BOQ register, and an indent (no BQ line) that rode the BOQ flow has
  // its review finished — the equipment requirement itself is done, and
  // the item enters procurement as a fresh PR / RFQ rather than moving
  // up this ladder. Rejection or a return sends the requirement back to
  // Site requirement for rework and re-raise either way.
  if (instance.entity === 'purchase_requirements') {
    const settledWord =
      instance.workflowKey === 'dsr_approval' || instance.workflowKey === 'boq_approval'
        ? 'Approved'
        : 'Mgmt approval';
    const prMap: Record<string, string> = {
      approved: settledWord,
      rejected: 'Site requirement',
      returned: 'Site requirement',
    };
    const prStage = prMap[outcome] ?? 'Site requirement';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.stage': prStage } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'PR stage sync failed',
      );
    }
    return;
  }

  // Indent / PR rows (BOQ Indent Desk) sync into the register's own status
  // column: the commercial + CEO / Director chain clearing is an Approved
  // indent; a rejection reads Rejected; a return sends the row back to
  // Returned — the rework word the raiser fixes and resubmits from the
  // approvals screen.
  if (instance.entity === 'boq_indents') {
    const indentMap: Record<string, string> = {
      approved: 'Approved',
      rejected: 'Rejected',
      returned: 'Returned',
    };
    const indentStatus = indentMap[outcome] ?? 'Under approval';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': indentStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'indent status sync failed',
      );
    }
    return;
  }

  // Performance test rows sync into their own vocabulary: the register reads
  // Not started / In progress / Achieved / Not achieved / Deferred / Closed,
  // so each outcome lands on its own word.
  if (instance.entity === 'performance_tests') {
    const perfMap: Record<string, string> = {
      approved: 'Achieved',
      rejected: 'Not achieved',
      returned: 'In progress',
    };
    const perfStatus = perfMap[outcome] ?? 'In progress';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': perfStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'performance test status sync failed',
      );
    }
    return;
  }

  // Pre-dispatch inspection (MDDC) rows sync into their own vocabulary:
  // Open (pre-chain or rework) / Requesting (in flight) / Cleared (approved)
  // / Rejected.
  if (instance.entity === 'dispatch_clearances') {
    const mddcMap: Record<string, string> = {
      approved: 'Cleared',
      rejected: 'Rejected',
      returned: 'Open',
    };
    const mddcStatus = mddcMap[outcome] ?? 'Open';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': mddcStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'pre-dispatch inspection status sync failed',
      );
    }
    return;
  }

  // Document publication (CR-18) rows sync into their own vocabulary:
  // Open (pre-chain or rework) / Requesting (in flight) / Published
  // (approved) / Rejected.
  if (instance.entity === 'document_publication') {
    const pubMap: Record<string, string> = {
      approved: 'Published',
      rejected: 'Rejected',
      returned: 'Open',
    };
    const pubStatus = pubMap[outcome] ?? 'Open';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': pubStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'document publication status sync failed',
      );
    }
    return;
  }

  // Material issue slips sync into their own vocabulary: Open (pre-chain or
  // rework) / Requesting (in flight) / Issued (approved) / Rejected.
  if (instance.entity === 'material_issue') {
    const materialMap: Record<string, string> = {
      approved: 'Issued',
      rejected: 'Rejected',
      returned: 'Open',
    };
    const materialStatus = materialMap[outcome] ?? 'Open';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': materialStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'material issue status sync failed',
      );
    }
    return;
  }

  // Client onboarding rows sync into Raised / Under approval / Approved /
  // Rejected. Approval already flips the row via the auto-create hook (the
  // project create is what the flip is gated on); this sync covers the
  // rejection and return outcomes the hook does not see. Vendor onboarding
  // (CR-28) shares the same vocabulary: its approval hook owns the
  // "approved" flip; this branch owns reject and return for both rows.
  if (instance.entity === 'onboarding' || instance.entity === 'vendor_onboarding') {
    const onboardingMap: Record<string, string> = {
      approved: 'Approved',
      rejected: 'Rejected',
      returned: 'Under approval',
    };
    const onboardingStatus = onboardingMap[outcome] ?? 'Under approval';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': onboardingStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'onboarding status sync failed',
      );
    }
    return;
  }

  // CR-31: the client KYC file (client_onboarding) shares the same chain
  // words, but a return must read Returned (not Under approval) so the
  // register keeps Edit on the row for the compliance user to fix and
  // resubmit. Approval already flips the row via runClientOnboardingCreate
  // (the Client master create is what the flip is gated on); the approved
  // word here is the safety net when that hook found the row already linked.
  if (instance.entity === 'client_onboarding') {
    const kycMap: Record<string, string> = {
      approved: 'Approved',
      rejected: 'Rejected',
      returned: 'Returned',
    };
    const kycStatus = kycMap[outcome] ?? 'Under approval';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': kycStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'client onboarding status sync failed',
      );
    }
    return;
  }

  // Scope change and variation rows share the Raised / Under approval /
  // Approved / Rejected vocabulary. Approving is the sanctioned outcome; a
  // rejection or a return sends the row back to Under approval for rework.
  // (Scope change's CR-25 apply hook on approval is separate and already in
  // act(); this sync flips the row's own status.)
  if (instance.entity === 'scope_change' || instance.entity === 'variation') {
    const sharedMap: Record<string, string> = {
      approved: 'Approved',
      rejected: 'Rejected',
      returned: 'Under approval',
    };
    const sharedStatus = sharedMap[outcome] ?? 'Under approval';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': sharedStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'scope change / variation status sync failed',
      );
    }
    return;
  }

  // NCR / CAR rows sync into their own vocabulary: verifying the corrective
  // action closes the NCR; a rejection reopens it; a return sends it back to
  // In progress so the owner can rework the action.
  if (instance.entity === 'ncr_register') {
    const ncrMap: Record<string, string> = {
      approved: 'Closed',
      rejected: 'Open',
      returned: 'In progress',
    };
    const ncrStatus = ncrMap[outcome] ?? 'In progress';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': ncrStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'NCR status sync failed',
      );
    }
    return;
  }

  // RFI rows sync into their own vocabulary: Open / Answered / Closed /
  // Withdrawn. The closure chain (owner answer -> PM review -> raiser
  // closure) completing is the RFI being Closed; a rejection reopens it; a
  // return leaves it Answered so the owner can answer again.
  if (instance.entity === 'rfi_register') {
    const rfiMap: Record<string, string> = {
      approved: 'Closed',
      rejected: 'Open',
      returned: 'Answered',
    };
    const rfiStatus = rfiMap[outcome] ?? 'Open';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': rfiStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'RFI status sync failed',
      );
    }
    return;
  }

  // RA / billing rows sync into their own vocabulary: the register reads
  // Awaiting certification / Certified / Overdue / Settled / Part received,
  // so each outcome lands on its own word. A cleared bill is Certified; a
  // rejection or a return sends it back to Awaiting certification for
  // rework and re-certification. The generic tail's Approved/Rejected
  // words are not RA's own, so this block must return before it.
  if (instance.entity === 'ra_bills') {
    const raMap: Record<string, string> = {
      approved: 'Certified',
      rejected: 'Awaiting certification',
      returned: 'Awaiting certification',
    };
    const raStatus = raMap[outcome] ?? 'Awaiting certification';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': raStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'RA bill status sync failed',
      );
    }
    return;
  }

  // ITP hold point rows sync into their own vocabulary: the register reads
  // Open / Passed / Failed / Closed / Deferred, so each outcome lands on
  // its own word — a cleared hold point is Passed, not a generic Approved.
  if (instance.entity === 'itp_plans') {
    const itpMap: Record<string, string> = {
      approved: 'Passed',
      rejected: 'Failed',
      returned: 'Open',
    };
    const itpStatus = itpMap[outcome] ?? 'Open';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': itpStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'ITP status sync failed',
      );
    }
    return;
  }

  // Handover acceptance rows sync into their own vocabulary: the register
  // reads In progress / Ready for acceptance / Accepted / Accepted with
  // comments / Rejected, so each outcome lands on its own word.
  if (instance.entity === 'handover_acceptance') {
    const handoverMap: Record<string, string> = {
      approved: 'Accepted',
      rejected: 'Rejected',
      returned: 'In progress',
    };
    const handoverStatus = handoverMap[outcome] ?? 'In progress';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': handoverStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'handover status sync failed',
      );
    }
    return;
  }

  // Permit rows sync into their own vocabulary: Open (pre-chain or rework)
  // / Active (sanctioned, valid for the window) / Closed (rejected).
  if (instance.entity === 'hse_permits') {
    const permitMap: Record<string, string> = {
      approved: 'Active',
      rejected: 'Closed',
      returned: 'Open',
    };
    const permitStatus = permitMap[outcome] ?? 'Open';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': permitStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'permit status sync failed',
      );
    }
    return;
  }

  // GRN rows sync into their own vocabulary: an accepted receipt is what
  // books the goods, so only the approved outcome flips the row to Accepted
  // and runs the PO roll-up. A rejection marks the receipt Rejected (nothing
  // books); a return sends it back to Pending inspection for re-check.
  if (instance.entity === 'goods_receipts') {
    const grnMap: Record<string, string> = {
      approved: 'Accepted',
      rejected: 'Rejected',
      returned: 'Pending inspection',
    };
    const grnStatus = grnMap[outcome] ?? 'Pending inspection';
    try {
      const record = await DataRecord.findOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
      ).exec();
      if (record) {
        record.data = { ...(record.data as Record<string, unknown>), status: grnStatus };
        await record.save();
        // The PO books only on an accepted receipt. This is the same roll-up
        // that runs on create/update; the approval path is what makes a GRN
        // that went through the chain actually close its PO.
        if (outcome === 'approved') await syncPoFromGrn(record);
      }
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'GRN status sync failed',
      );
    }
    return;
  }

  // DCI rows sync into their own vocabulary: a fully released document is
  // Approved (green, like every approved record); a client review code of
  // C/D or a PM rejection sends the document back to Returned, where it is
  // reworked and re-released.
  if (instance.entity === 'dci_documents') {
    const dciMap: Record<string, string> = {
      approved: 'Approved',
      rejected: 'Rejected',
      returned: 'Returned',
    };
    const dciStatus = dciMap[outcome] ?? 'Requesting';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': dciStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'record status sync failed',
      );
    }
    return;
  }

  // Commissioning test rows sync into their own status vocabulary: the
  // chain passing means the test Passed; a rejection means Failed; a return
  // puts the test back to In progress for the engineer.
  if (instance.entity === 'commissioning_tests') {
    const commMap: Record<string, string> = {
      approved: 'Passed',
      rejected: 'Failed',
      returned: 'In progress',
    };
    const commStatus = commMap[outcome] ?? 'Not started';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': commStatus, 'data.result': outcome === 'rejected' ? 'Failed' : 'Passed' } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'record status sync failed',
      );
    }
    return;
  }

  // DSR rows sync into their own status vocabulary: PM approval is a
  // Verified report; a return or rejection raises a query on the report,
  // which the site engineer answers by resubmitting.
  if (instance.entity === 'dsr_entries') {
    // Distinct words per outcome, so the DSR row tells you what happened:
    // the PM's approval is a Verified report; a return raises a query the
    // engineer answers by resubmitting; a rejection reverses the day's
    // entry entirely.
    const dsrMap: Record<string, string> = {
      approved: 'Approved',
      rejected: 'Rejected',
      returned: 'Query raised',
    };
    const dsrStatus = dsrMap[outcome] ?? 'Requesting';
    try {
      await DataRecord.updateOne(
        { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
        { $set: { 'data.status': dsrStatus } },
      ).exec();
    } catch (err) {
      logger.warn(
        { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
        'record status sync failed',
      );
    }
    return;
  }

  // "Return to the raiser" is vocabulary per register. The original four read
  // it "Pending approval" (unchanged); the CR-30 four read it "Under
  // approval". Approved and rejected are the same word on every one of them.
  const isCr30 =
    instance.entity === 'po_amendments' ||
    instance.entity === 'vendor_payments' ||
    instance.entity === 'advance_payments' ||
    instance.entity === 'raise_po';
  // raise_po reads its own in-flight word; the other three CR-30 registers
  // and the original four keep theirs.
  const pendingWord =
    instance.entity === 'raise_po' ? 'Waiting for approvals' : isCr30 ? 'Under approval' : 'Pending approval';
  const statusMap: Record<string, string> = {
    approved: 'Approved',
    rejected: 'Rejected',
    // A return is its own word, not "still under approval": the row is parked
    // with the raiser for fixes, and the register reads Returned until they
    // resend it.
    returned: isCr30 ? 'Returned' : pendingWord,
  };
  const newStatus = statusMap[outcome] ?? pendingWord;

  try {
    await DataRecord.updateOne(
      { typeKey: instance.entity, ref: instance.entityId, deletedAt: null },
      { $set: { 'data.status': newStatus } },
    ).exec();
  } catch (err) {
    logger.warn(
      { ref: instance.entityId, entity: instance.entity, outcome, err: String(err) },
      'record status sync failed',
    );
  }
}
