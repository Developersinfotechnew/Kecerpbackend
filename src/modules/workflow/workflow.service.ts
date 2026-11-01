import { Types } from 'mongoose';

import { ApprovalInstance, IApprovalInstance } from './approval-instance.model.js';
import { Workflow } from './workflow.model.js';
import type { IWorkflowStep } from './workflow.model.js';
import { errors } from '../../core/errors/index.js';
import { logger } from '../../core/logger/index.js';
import { notify } from '../notifications/notification.service.js';
import { User } from '../admin/user.model.js';
import { ProjectTeam } from '../project/project-team.model.js';
import { Project } from '../project/project.model.js';
import { DataRecord, type IRecord } from '../records/record.model.js';
import { RecordType, type IRecordType } from '../records/record-type.model.js';
import type { Priority } from './approval-instance.model.js';
import { activateProject } from '../project/project-activation.service.js';
import { CLIENT_ROLES, ensureClientLogRow, recordClientDecision } from './client-approval.service.js';
import {
  openDocumentTransmittal,
  recordDocumentDecision,
  markMilestoneClaimed,
  certifyMilestonePayment,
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
  }
  await instance.save();
}

/** True when the given instance has reached its final step. */
function isLastRef(instance: IApprovalInstance, steps: IWorkflowStep[]): boolean {
  return instance.currentStep === steps[steps.length - 1]?.order;
}

export type ActInput = {
  instanceId: string;
  actorId: string;
  actorEmail: string;
  actorRole: string;
  /**
   * True when the actor is on the project's team for this step's role.
   * Computed by the route; when false, the action is refused regardless of
   * role match. Platform roles (superadmin, ceo) bypass the team check.
   */
  teamMember?: boolean;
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
 * Two gates, both server-side. Gate 5 is role: the actor's role must match
 * the step's role. Gate 6 is team: the actor must be a member of the
 * project's team with that role. A user whose role matches but who is not on
 * the project's team still cannot act. Platform roles skip the team gate.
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

  // Platform roles (superadmin, ceo) may act on any step: they are the
  // directors who intervene, so the role match is relaxed for them. A regular
  // user must own the step's role exactly.
  const isPlatformRole = input.actorRole === 'superadmin' || input.actorRole === 'ceo';
  if (!isPlatformRole && step.role !== input.actorRole) {
    throw errors.forbidden(
      `This step requires the role ${step.role}. You are ${input.actorRole}.`,
    );
  }

  // Gate 6: team membership. A role match alone is not enough — the approver
  // must be on this project's team for that role. Platform roles (superadmin,
  // ceo) skip the check so a director can always intervene.
  if (!isPlatformRole && !input.teamMember) {
    throw errors.forbidden(
      `You are not on the team for this project. Ask the project owner to add you before acting.`,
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

      // Record status sync: when a chain on a transaction register completes,
      // flip the underlying record from "Pending approval" to its terminal
      // status. The record's data.status is the field the BOQ screen reads to
      // decide what to show, so this is what makes the row change colour.
      await syncRecordStatus(instance, 'approved');
    } else {
      // Hand off to the next step in the LIVE chain, not order + 1. An
      // admin may have deleted a middle step, so the successor is the next
      // order that still exists in the sequence.
      const nextOrder = steps.find((st) => st.order > step.order)?.order;
      instance.currentStep = nextOrder ?? step.order + 1;
      instance.awaitingUser = null;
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
  projectScope: { all: true } | { all: false; ids: string[] },
): Promise<unknown[]> {
  const filter: Record<string, unknown> = {
    status: 'pending',
    awaitingUser: new Types.ObjectId(userId),
  };

  if (!projectScope.all) {
    filter.projectId = { $in: projectScope.ids };
  }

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
  projectScope: { all: true } | { all: false; ids: string[] },
): Promise<unknown[]> {
  // Find every pending instance with a "returned" action by this actor.
  const filter: Record<string, unknown> = {
    status: 'pending',
    'actions.actorId': new Types.ObjectId(actorId),
    'actions.action': 'returned',
  };

  if (!projectScope.all) {
    filter.projectId = { $in: projectScope.ids };
  }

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
  projectScope: { all: true } | { all: false; ids: string[] },
  status?: HistoryStatus,
): Promise<unknown[]> {
  const objectId = new Types.ObjectId(userId);

  // Involved with this user: they raised it, or they made a decision on it.
  const filter: Record<string, unknown> = {
    deletedAt: null,
    $or: [
      { requestedBy: objectId },
      { 'actions.actorId': objectId },
    ],
  };

  if (!projectScope.all) {
    filter.projectId = { $in: projectScope.ids };
  }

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
    fields: Array<{ label: string; value: string }>;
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
      .map(([k, v]) => ({
        label: fieldDefs.find((f) => f.key === k)?.label ?? k,
        value: v === null || v === undefined ? '' : String(v),
      }))
      .filter((f) => f.value !== ''),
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

  const instances = await ApprovalInstance.find({
    entity,
    entityId: { $in: refs },
    deletedAt: null,
  })
    .limit(500)
    .exec();

  // The newest instance per ref is the live one; older ones were resubmits.
  const latest = new Map<string, (typeof instances)[number]>();
  for (const inst of instances) {
    const cur = latest.get(inst.entityId);
    if (!cur || inst.updatedAt > cur.updatedAt) latest.set(inst.entityId, inst);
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
 * Returns instances where the actor's role owns the current step AND the actor
 * is a team member of that project. The queue spans every module, which is the
 * point: one inbox, not one per module. The team-membership gate is what makes
 * it plant-specific: a procurement user on Jaipur only sees Jaipur POs.
 */
export async function queueFor(
  actorId: string,
  actorRole: string,
  projectScope: { all: true } | { all: false; ids: string[] },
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

  if (!projectScope.all) {
    filter.projectId = { $in: projectScope.ids };
  }

  const instances = await ApprovalInstance.find(filter)
    .sort({ createdAt: 1 })
    .limit(200)
    .exec();

  // Fetch every workflow definition once, then narrow to instances whose
  // current step is owned by this role.
  const allWorkflows = await Workflow.find({ isActive: true, deletedAt: null })
    .select('key steps')
    .exec();
  const workflowMap = new Map(allWorkflows.map((w) => [w.key, w.steps]));

  // The set of (projectId, role) pairs this user holds. One query instead of
  // one per instance. An approval is project-specific: a PO raised on the
  // Delhi project goes only to Delhi's team for that step's role, so the
  // team gate applies to everyone except platform roles (superadmin, ceo),
  // who may intervene on any project.
  const memberships = await ProjectTeam.find({ userId: actorId, deletedAt: null })
    .select('projectId role')
    .exec();
  const teamRoles = new Set(memberships.map((m) => `${String(m.projectId)}:${m.role}`));

  const isPlatform = actorRole === 'superadmin' || actorRole === 'ceo';
  const skipTeamGate = isPlatform;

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
    // step.
    if (!skipTeamGate && step.role !== actorRole) continue;

    const projectId = instance.projectId ? String(instance.projectId) : '';
    if (!skipTeamGate && projectId && !teamRoles.has(`${projectId}:${step.role}`)) continue;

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
async function syncRecordStatus(
  instance: { entity: string; entityId: string },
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
  ]);
  if (!CHAIN_TYPES.has(instance.entity)) return;

  // "Return to the raiser" is vocabulary per register. The original four read
  // it "Pending approval" (unchanged); the CR-30 four read it "Under
  // approval". Approved and rejected are the same word on every one of them.
  const isCr30 =
    instance.entity === 'po_amendments' ||
    instance.entity === 'vendor_payments' ||
    instance.entity === 'advance_payments' ||
    instance.entity === 'raise_po';
  const pendingWord = isCr30 ? 'Under approval' : 'Pending approval';
  const statusMap: Record<string, string> = {
    approved: 'Approved',
    rejected: 'Rejected',
    returned: pendingWord,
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
