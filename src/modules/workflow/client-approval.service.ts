import { Types } from 'mongoose';

import { logger } from '../../core/logger/index.js';
import { DataRecord, type IRecord } from '../records/record.model.js';
import { getTypeOrFail, createRecord, updateRecord, type Actor } from '../records/record.service.js';
import { Project } from '../project/project.model.js';

/**
 * CR-08: auto-creation of client_approvals log rows.
 *
 * When an approval chain opens a step addressed to a client role
 * (clientengineer / clientmgmt), a row appears in the Client approvals log
 * automatically, Pending, so the log is the single record of what the client
 * is owed. When the client acts on that step, the row receives the decision,
 * decisionOn and a lock — corrections are new rows, never edits.
 *
 * Every function here never throws into the start/act path. A log-row
 * failure is a recoverable data gap, not a reason to reject a valid
 * approval action. Failures log and return.
 */

const CLIENT_ROLES = new Set(['clientengineer', 'clientmgmt']);

/** entity typeKey → log row item type + source register (CR-08 fields). */
const ENTITY_ITEM_TYPE: Record<string, { itemType: string; sourceRegister?: string }> = {
  drawing_register: { itemType: 'Drawing', sourceRegister: 'drawing_register' },
  dci_documents: { itemType: 'Document', sourceRegister: 'dci_documents' },
  boq_register: { itemType: 'BOQ', sourceRegister: 'boq_register' },
  ra_bills: { itemType: 'RA bill', sourceRegister: 'ra_bills' },
  schedule_milestones: { itemType: 'Milestone', sourceRegister: 'schedule_milestones' },
  payment_milestones: { itemType: 'Milestone', sourceRegister: 'payment_milestones' },
  itp_plans: { itemType: 'ITP hold point', sourceRegister: 'itp_plans' },
  commissioning_tests: { itemType: 'Commissioning test', sourceRegister: 'commissioning_tests' },
  performance_tests: { itemType: 'Performance test', sourceRegister: 'performance_tests' },
  handover_acceptance: { itemType: 'Handover', sourceRegister: 'handover_acceptance' },
};

/** The four client actions and the review code each one writes (CR-05). */
const ACTION_DECISION: Record<string, { decision: string; reviewCode: string }> = {
  approve: { decision: 'Approved', reviewCode: 'A' },
  return: { decision: 'Returned', reviewCode: 'C' },
  reject: { decision: 'Rejected', reviewCode: 'D' },
};

/** Project stage → service-line label used by the log row. */
const STAGE_TO_LINE: Record<string, string> = {
  epc: 'EPC',
  pmc: 'PMC',
  eptp: 'EPTP',
  om: 'O&M',
};

function asActor(email: string, name: string, userId: Types.ObjectId | string): Actor {
  const id = typeof userId === 'string' ? userId : String(userId);
  return { id, email, name };
}

async function sourceRecord(entity: string, entityId: string, projectId: Types.ObjectId | null) {
  const row = await DataRecord.findOne({
    ref: entityId,
    ...(projectId ? { projectId } : {}),
    deletedAt: null,
  }).select('data').exec();
  return row ? (row.data as Record<string, unknown>) : undefined;
}

async function findLogRow(
  instanceId: string,
  projectId: Types.ObjectId | null,
): Promise<IRecord | null> {
  return DataRecord.findOne({
    typeKey: 'client_approvals',
    ...(projectId ? { projectId } : {}),
    deletedAt: null,
    'data.instanceId': instanceId,
  }).exec();
}

/**
 * Create the Pending log row for a chain that just opened a client step.
 * Idempotent: a row is 1:1 with the approval instance, keyed by
 * data.instanceId. Safe to call on every re-open of the same step.
 */
export async function ensureClientLogRow(params: {
  instanceId: string;
  entity: string;
  entityId: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  try {
    const { instanceId, entity, entityId, projectId, actor } = params;
    if (await findLogRow(instanceId, projectId)) return;

    const type = await getTypeOrFail('client_approvals');
    const mapping = ENTITY_ITEM_TYPE[entity] ?? { itemType: 'Other' };
    const source = await sourceRecord(entity, entityId, projectId);

    const project = projectId ? await Project.findById(projectId).select('clientId enabledStages').exec() : null;
    const serviceLine =
      project?.enabledStages.map((s) => STAGE_TO_LINE[s]).find((l) => l) ?? 'EPC';

    const title = String(source?.[type.titleField] ?? '').trim() || entityId;

    await createRecord(
      type,
      {
        projectId: projectId ?? undefined,
        clientId: project?.clientId ? String(project.clientId) : undefined,
        data: {
          instanceId,
          project: projectId ? String(projectId) : '',
          client: project?.clientId ? String(project.clientId) : '',
          serviceLine,
          itemType: mapping.itemType,
          linkedRef: entityId,
          sourceRegister: mapping.sourceRegister ?? '',
          revision: source?.revision ? String(source.revision) : '',
          description: `${mapping.itemType} ${entityId} — ${title}`,
          value: source?.value ?? source?.amount ?? '',
          submittedBy: actor.name || actor.email,
          submittedOn: new Date().toISOString().slice(0, 10),
          decision: 'Pending',
          status: 'Open',
          mode: 'Portal',
        },
      },
      actor,
    );
    logger.info({ instanceId, entity, entityId }, 'client approval log row created');
  } catch (err) {
    logger.warn({ ...params, err: String(err) }, 'client approval log row create failed');
  }
}

/**
 * Record the client's decision on the log row and lock it. The row's own
 * update path runs the CR-08 source-register status sync, so the source row
 * flips when the client decides — nothing here touches the source register.
 */
export async function recordClientDecision(params: {
  instanceId: string;
  entity: string;
  entityId: string;
  projectId: Types.ObjectId | null;
  action: string;
  remark?: string;
  /** CR-02: the signed copy / marked-up drawing / letter the client filed. */
  evidence?: { url: string; name: string } | null;
  /** CR-02: device IP the decision was made from. */
  ip?: string;
  actor: Actor;
}): Promise<void> {
  try {
    const { instanceId, entity, projectId, action, remark, evidence, ip, actor } = params;
    const row = await findLogRow(instanceId, projectId);
    if (!row) return;

    const outcome = ACTION_DECISION[action];
    if (!outcome) return;

    // CR-02: an approval that carries remarks is an "approved with comments"
    // decision — the comment becomes an action point on the raiser. A plain
    // approve records a clean decision.
    const decision =
      action === 'approve' && (remark ?? '').trim() !== ''
        ? 'Approved with comments'
        : outcome.decision;

    const mapping = ENTITY_ITEM_TYPE[entity] ?? { itemType: 'Other' };
    // The A-D codes apply to drawings and documents only (CR-05). B is the
    // code for a commented approval. For other item types the decision is
    // recorded but the review code stays blank.
    const isDoc = mapping.itemType === 'Drawing' || mapping.itemType === 'Document';
    const reviewCode = isDoc
      ? decision === 'Approved with comments'
        ? 'B'
        : outcome.reviewCode
      : '';

    await updateRecord(
      await getTypeOrFail('client_approvals'),
      row,
      {
        data: {
          decision,
          reviewCode,
          decisionOn: new Date().toISOString(),
          remarks: remark ?? '',
          clientApprover: actor.name || actor.email,
          mode: evidence ? 'Site sign-off' : 'Portal',
          evidence: evidence ?? undefined,
          ip: ip ?? undefined,
          status: 'Closed',
        },
      },
      actor,
    );
    logger.info({ instanceId: params.instanceId, decision }, 'client decision recorded on log row');
  } catch (err) {
    logger.warn({ instanceId: params.instanceId, action: params.action, err: String(err) }, 'client decision record failed');
  }
}

export { CLIENT_ROLES };
