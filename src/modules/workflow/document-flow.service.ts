import { Types } from 'mongoose';

import { logger } from '../../core/logger/index.js';
import { DataRecord } from '../records/record.model.js';
import { getTypeOrFail, createRecord, updateRecord, type Actor } from '../records/record.service.js';

/**
 * CR-05: the document-control side of the drawing/document flow.
 *
 * The approval chain itself is the generic workflow engine. This module adds
 * the two document-control behaviours the chain cannot express:
 *   1. Every release opens (or reuses) the matching transmittal log row —
 *      sent on, due back, response, received on stay in step automatically.
 *   2. A client return (code C) raises a resubmission task for the raiser,
 *      and the new revision is a new register row that supersedes the old one.
 *
 * Both are best-effort: a document-control failure logs and never fails the
 * approval action that triggered it.
 */

/** Flows that run the transmittal discipline (DCI rows transmittal the same way). */
const DRAWING_FLOWS = new Set(['drawing_approval', 'dci_approval']);

/** entity → the register fields that carry the transmittal's doc reference. */
const DOC_FIELDS: Record<string, { docNo: string; title: string; rev?: string }> = {
  drawing_register: { docNo: 'drawingNo', title: 'drawingTitle', rev: 'rev' },
  dci_documents: { docNo: 'docNo', title: 'title', rev: 'rev' },
  submittals: { docNo: 'submittalNo', title: 'description', rev: 'rev' },
  engineering_deliverables: { docNo: 'documentNo', title: 'documentTitle', rev: 'rev' },
};

function asActor(email: string, name: string, userId?: string): Actor {
  return { id: userId ?? '', email, name };
}

async function sourceRow(entity: string, entityId: string, projectId: Types.ObjectId | null) {
  const row = await DataRecord.findOne({
    typeKey: entity,
    ref: entityId,
    ...(projectId ? { projectId: { $in: [projectId, null] } } : {}),
    deletedAt: null,
  }).select('data').exec();
  return row ? (row.data as Record<string, unknown>) : {};
}

async function today(): Promise<string> {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Open the transmittal row when a drawing/document chain starts. One row per
 * document ref; a re-submission is a new ref, so it gets its own row. The row
 * stays "Open / Pending" until the client decision closes it.
 */
export async function openDocumentTransmittal(params: {
  workflowKey: string;
  entity: string;
  entityId: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  if (!DRAWING_FLOWS.has(params.workflowKey)) return;
  const fields = DOC_FIELDS[params.entity];
  if (!fields) return;

  try {
    const source = await sourceRow(params.entity, params.entityId, params.projectId);
    const docNo = String(source[fields.docNo] ?? params.entityId).trim();
    const title = String(source[fields.title] ?? '').trim();
    const rev = fields.rev ? String(source[fields.rev] ?? '').trim() : '';

    // One open transmittal per document ref. A resubmission carries a new ref
    // and lands here again as a fresh row.
    const existing = await DataRecord.findOne({
      typeKey: 'transmittal_log',
      'data.docNo': docNo,
      ...((params.projectId as unknown) ? { projectId: params.projectId } : {}),
      deletedAt: null,
      'data.status': { $in: ['Open', 'In review'] },
    }).exec();

    const type = await getTypeOrFail('transmittal_log');
    const sentOn = await today();

    if (existing) {
      await updateRecord(type, existing, {
        data: {
          response: 'Pending',
          status: 'Open',
          sentOn,
          remarks: 'Reopened on resubmission.',
        },
      }, params.actor);
      logger.info({ docNo, transmittal: existing.ref }, 'transmittal row reopened on resubmission');
      return;
    }

    await createRecord(
      type,
      {
        projectId: params.projectId ?? undefined,
        data: {
          transmittalNo: `TTL-${params.entityId}`,
          docNo,
          title,
          rev,
          purpose: 'For approval',
          recipient: 'Client',
          sentOn,
          response: 'Pending',
          status: 'Open',
        },
      },
      params.actor,
    );
    logger.info({ docNo, sentOn }, 'transmittal row opened on release');
  } catch (err) {
    logger.warn({ ...params, err: String(err) }, 'transmittal open failed');
  }
}

const RESPONSE_BY_DECISION: Record<string, string> = {
  Approved: 'Approved',
  'Approved with comments': 'Approved with comments',
  Returned: 'Returned for resubmission',
  Rejected: 'Rejected',
};

/**
 * Close the transmittal row when the client decides, and raise the
 * resubmission task when the code is C (Returned).
 */
export async function recordDocumentDecision(params: {
  entity: string;
  entityId: string;
  decision: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
  /** The user who raised the document — the resubmission task lands on them. */
  requester: { email: string; name: string };
}): Promise<void> {
  const fields = DOC_FIELDS[params.entity];
  if (!fields) return;

  try {
    const source = await sourceRow(params.entity, params.entityId, params.projectId);
    const docNo = String(source[fields.docNo] ?? params.entityId).trim();
    const rev = fields.rev ? String(source[fields.rev] ?? '').trim() : '';
    const response = RESPONSE_BY_DECISION[params.decision];
    if (!response) return;

    const type = await getTypeOrFail('transmittal_log');
    const receivedOn = await today();

    const transmittal = await DataRecord.findOne({
      typeKey: 'transmittal_log',
      'data.docNo': docNo,
      ...((params.projectId as unknown) ? { projectId: params.projectId } : {}),
      deletedAt: null,
      'data.status': { $in: ['Open', 'In review'] },
    }).sort({ createdAt: -1 }).exec();

    if (transmittal) {
      await updateRecord(type, transmittal, {
        data: {
          rev,
          response,
          receivedOn,
          status: 'Closed',
        },
      }, params.actor);
      logger.info({ docNo, response, transmittal: transmittal.ref }, 'transmittal closed on decision');
    }

    // Code C: the return is not just a status flip. The raiser gets a task to
    // produce the next revision, which goes back into the chain at step 1.
    if (params.decision === 'Returned') {
      const taskType = await getTypeOrFail('tasks');
      await createRecord(
        taskType,
        {
          projectId: params.projectId ?? undefined,
          data: {
            title: `Resubmit ${docNo} rev ${rev || '—'} — client returned for new revision`,
            owner: params.requester.name || params.requester.email,
            linkedTo: params.entityId,
            priority: 'High',
            dueDate: receivedOn,
            status: 'Open',
          },
        },
        params.actor,
      );
      logger.info({ docNo, requester: params.requester.email }, 'resubmission task created on client return');
    }
  } catch (err) {
    logger.warn({ ...params, err: String(err) }, 'document decision record failed');
  }
}

/**
 * CR-06: milestone completion & certification.
 *
 * The chain is milestone_certification (PM claims with evidence, director
 * confirms, client certifies). This module owns the two side effects the
 * chain cannot express:
 *   1. On the PM's claim, the milestone row moves to "Completion claimed".
 *   2. On the client's certification, a schedule milestone moves to
 *      "Client certified" and its linked payment milestone moves to
 *      "Due", so commercial can raise the invoice. On a client return the
 *      schedule row goes "Returned by client".
 *
 * Best-effort: every failure logs and never fails the approval action.
 */

const MILESTONE_CERT_FLOW = 'milestone_certification';

/** Flip a milestone row to "Completion claimed" when the PM's claim passes. */
export async function markMilestoneClaimed(params: {
  entity: string;
  entityId: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  if (params.entity !== 'schedule_milestones') return;
  try {
    const type = await getTypeOrFail('schedule_milestones');
    const row = await DataRecord.findOne({
      typeKey: 'schedule_milestones',
      ref: params.entityId,
      ...(params.projectId ? { projectId: params.projectId } : {}),
      deletedAt: null,
      'data.status': { $ne: 'Completion claimed' },
    }).exec();
    if (!row) return;
    await updateRecord(type, row, { data: { status: 'Completion claimed' } }, params.actor);
    logger.info({ ref: params.entityId }, 'milestone marked completion claimed');
  } catch (err) {
    logger.warn({ ...params, err: String(err) }, 'milestone claim flip failed');
  }
}

/**
 * On the client's certification of a schedule milestone, move the linked
 * payment milestone to "Due" so commercial can invoice. Reads the
 * milestone row's linkedPayment ref (a payment_milestones ref).
 */
export async function certifyMilestonePayment(params: {
  entity: string;
  entityId: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  if (params.entity !== 'schedule_milestones') return;
  try {
    const source = await DataRecord.findOne({
      typeKey: 'schedule_milestones',
      ref: params.entityId,
      deletedAt: null,
    }).select('data projectId').exec();
    if (!source) return;

    const link = String((source.data as Record<string, unknown>).linkedPayment ?? '').trim();
    if (!link) return;

    const paymentType = await getTypeOrFail('payment_milestones');
    const payment = await DataRecord.findOne({
      typeKey: 'payment_milestones',
      ref: link,
      ...(source.projectId ? { projectId: source.projectId } : {}),
      deletedAt: null,
    }).exec();
    if (!payment) return;

    // Certification is what releases the money: the milestone is done, so
    // the linked payment is now payable. Already-invoiced rows are not
    // rewound.
    const status = String((payment.data as Record<string, unknown>).status ?? '');
    if (['Invoiced', 'Paid'].includes(status)) return;

    await updateRecord(paymentType, payment, { data: { status: 'Due' } }, params.actor);
    logger.info({ milestone: params.entityId, payment: link }, 'linked payment milestone moved to Due');
  } catch (err) {
    logger.warn({ ...params, err: String(err) }, 'milestone payment certification failed');
  }
}

export { MILESTONE_CERT_FLOW };
export { asActor, DRAWING_FLOWS };
