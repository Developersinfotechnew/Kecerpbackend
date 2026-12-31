import { Types } from 'mongoose';

import { logger } from '../../core/logger/index.js';
import { DataRecord, type IRecord } from '../records/record.model.js';
import { getTypeOrFail, createRecord, updateRecord, type Actor } from '../records/record.service.js';
import { notify } from '../notifications/notification.service.js';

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

/**
 * On the milestone release chain's final approval, hand the approved milestone
 * documents to procurement: raise a purchase requirement row so the team can
 * make the PO from it, and notify the procurement users.
 *
 * Best-effort like every other document hook — a handoff failure is logged
 * and must never fail the PM's approval decision. Idempotent: an already-
 * handed-off milestone (a PR that points back at it) is not raised twice.
 */
export async function raisePurchaseRequirementForMilestone(params: {
  entityId: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  try {
    const source = await DataRecord.findOne({
      typeKey: 'schedule_milestones',
      ref: params.entityId,
      deletedAt: null,
    })
      .select('data projectId')
      .exec();
    if (!source) return;

    const name = String((source.data as Record<string, unknown>).milestone ?? params.entityId);
    const planned = String((source.data as Record<string, unknown>).plannedDate ?? '');

    // Idempotency guard: if a purchase requirement already points back at this
    // milestone ref, a second approval must not raise a duplicate row.
    const prType = await getTypeOrFail('purchase_requirements');
    const existing = await DataRecord.findOne({
      typeKey: 'purchase_requirements',
      deletedAt: null,
      'data.boqRef': params.entityId,
    })
      .select('ref')
      .exec();
    if (existing) return;

    const pr = await createRecord(
      prType,
      {
        projectId: source.projectId ?? null,
        data: {
          item: `Milestone release: ${name}`,
          discipline: 'Process',
          priority: 'High',
          boqRef: params.entityId,
          requiredBy: planned || undefined,
          raisedBy: params.actor.name || params.actor.email,
          stage: 'Site requirement',
          budgetCheck: 'Pending',
        },
      },
      params.actor,
    );

    const { User } = await import('../admin/user.model.js');
    const owners = await User.find({ roleName: 'procurement', deletedAt: null })
      .select('id name email')
      .exec();
    for (const owner of owners) {
      await notify({
        recipientId: String(owner.id),
        recipientEmail: owner.email,
        actorId: params.actor.id,
        actorEmail: params.actor.email,
        actorName: params.actor.name,
        action: 'forwarded',
        entity: 'purchase_requirements',
        entityId: pr.ref,
        remark: `Milestone ${params.entityId} approved — raise the PO from ${pr.ref}.`,
      });
    }
    logger.info(
      { milestone: params.entityId, pr: pr.ref },
      'milestone release handed to procurement',
    );
  } catch (err) {
    logger.warn(
      { milestone: params.entityId, err: String(err) },
      'milestone release procurement handoff failed',
    );
  }
}

/**
 * A DSR-raised requirement that clears its DSR sign-off chain becomes BOQ:
 * the requirement graduates into the project's BOQ register, one line per
 * line item, each still pointing back at its source DSR day.
 *
 * Best-effort like the milestone handoff — a failure is logged and must
 * never fail the PM's final approval. Idempotent: the graduation stamps a
 * `graduatedToBoq` flag onto the requirement (a non-seeded data key, stored
 * the way `approvalId` is), so a second chain completion or a re-submitted
 * chain does not raise the same BOQ lines again. The requirement's own
 * `boqRef` column — the source line it buys from, picked on the form — is
 * left alone; it is the graduate, not the marker.
 *
 * No approval chain opens on the new BOQ lines: they are created through the
 * record service, not the controller's create path, so the boq_register
 * trigger never sees them. The DSR chain just sanctioned the requirement,
 * so a line born from it lands Approved — the register's own word for a
 * BOQ line RFQ / PO screens can already buy against — and must not park
 * behind a second chain. The requirement's own stage (already Mgmt
 * approval from the chain's standard status sync) is what tells the DSR
 * requirement register it has graduated.
 */
export async function createBoqLineFromRequirement(params: {
  prRef: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  try {
    const pr = await DataRecord.findOne({
      typeKey: 'purchase_requirements',
      ref: params.prRef,
      deletedAt: null,
    })
      .select('data projectId')
      .exec();
    if (!pr) return;
    const prd = pr.data as Record<string, unknown>;
    const dsrRef = String(prd.dsrRef ?? '').trim();
    if (!dsrRef) return; // not a DSR requirement — nothing to graduate.

    // Already graduated? The flag is a list of the BQ refs this requirement
    // already raised; a second completion of the chain must not raise them
    // again.
    if (Array.isArray(prd.graduatedToBoq) && prd.graduatedToBoq.length > 0) return;

    const projectId = pr.projectId ?? params.projectId;

    // One line per line item when the requirement carries a table, else the
    // head's single item / qty.
    type GradItem = { description: string; quantity?: number | undefined; unit?: string };
    const num = (v: unknown): number | undefined => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const lines = prd.lines as { item?: unknown; qty?: unknown; uom?: unknown }[] | undefined;
    const gradItems: GradItem[] =
      Array.isArray(lines) && lines.length > 0
        ? lines.map((l) => ({
            description: String(l.item ?? '').trim(),
            quantity: num(l.qty),
            unit: String(l.uom ?? '').trim(),
          }))
        : [{ description: String(prd.item ?? '').trim(), quantity: num(prd.quantity) }];

    // The register's own unit select (MT / Set / No / Sq m / …): the site's
    // free-text UoM is matched case-insensitively, and a word the register
    // knows no option for lands on 'No' — the generic count unit — rather
    // than failing the whole graduation on one unclassifiable line.
    const boqType = await getTypeOrFail('boq_register');
    const unitOptions: string[] =
      boqType.fields.find((f) => f.key === 'unit')?.options ?? [];
    const canonicalUnit = (raw: string): string => {
      const hit = unitOptions.find((o) => o.toLowerCase() === raw.toLowerCase());
      return hit ?? 'No';
    };

    const created: IRecord[] = [];
    for (const g of gradItems) {
      if (g.description === '') continue;
      const boq = await createRecord(
        boqType,
        {
          projectId: projectId ?? null,
          data: {
            // The graduate lines form their own BOQ document: the document
            // number is the source requirement's ref, so the desk's
            // document-grouped view shows them under it instead of sinking
            // them into the unnumbered tail where they go unnoticed.
            boqNo: params.prRef,
            description: g.description,
            unit: canonicalUnit(g.unit || ''),
            revision: 'Rev-A',
            // The requirement's value is the whole purchase, not this line's
            // price — the line's money stays blank for the BOQ desk to price.
            // `num` already dropped zero / blank quantities.
            ...(g.quantity !== undefined ? { quantity: g.quantity } : {}),
            status: 'Approved',
            // Which DSR day this line was raised from — the desk's own live
            // DSR picker reads it back.
            dsrRef,
          },
        },
        params.actor,
      );
      created.push(boq);
    }

    if (created.length === 0) return;

    // Mark the requirement graduated — the marker is the list of BQ refs it
    // raised, so a re-run chain cannot raise them again. The requirement's
    // own stage already moved to Mgmt approval via the chain's standard
    // status sync, and its source BOQ ref (if the site picked one) is left
    // intact; the graduate lines live in the BOQ register themselves.
    const createdRefs = created.map((c) => String(c.ref));
    prd.graduatedToBoq = createdRefs;
    pr.data = prd;
    pr.markModified('data');
    await pr.save();

    // The commercial desk owns the BOQ register, so it pings when a
    // requirement graduates into it — the same audience the milestone
    // handoff notifies.
    const owners = await (await import('../admin/user.model.js')).User.find(
      { roleName: 'commercialfinance', deletedAt: null },
    ).select('id name email').exec();
    for (const owner of owners) {
      await notify({
        recipientId: String(owner.id),
        recipientEmail: owner.email,
        actorId: params.actor.id,
        actorEmail: params.actor.email,
        actorName: params.actor.name,
        action: 'forwarded',
        entity: 'boq_register',
        entityId: createdRefs[0] ?? params.prRef,
        remark: `Requirement ${params.prRef} approved — its ${created.length} line${created.length > 1 ? 's' : ''} added to the BOQ register.`,
      });
    }

    logger.info(
      { pr: params.prRef, dsrRef, lines: created.map((c) => c.ref) },
      'requirement graduated into the BOQ register',
    );
  } catch (err) {
    logger.warn(
      { pr: params.prRef, err: String(err) },
      'requirement -> BOQ graduation failed',
    );
  }
}

/**
 * CR-11 / commercial hand-off: an indent (a `purchase_requirements` row that
 * carries no DSR and no BQ line) cleared the BOQ-flow chain — commercial
 * review is done. It graduates into the commercial `boq_indents` register,
 * the same way a DSR requirement graduates into the BOQ register: one indent
 * row per requirement, item lines carried over, the commercial side gets its
 * own document to price, run the RFQ against (`rfq_registers.prRef`) and
 * follow through to PO.
 *
 * `createRecord` hands out the next sequence ref (`IND-00NN`), so the row's
 * register ref is not known before the write; the requirement's PR ref rides
 * along as the document's PR number (`prNo`), exactly as a manual indent's
 * operator types it. Idempotent: the marker is a live ref check, so a
 * re-run chain graduates once. Best-effort like the DSR hook — a failure
 * logs; the approval itself already landed.
 */
export async function createIndentFromRequirement(params: {
  prRef: string;
  projectId: Types.ObjectId | null;
  actor: Actor;
}): Promise<void> {
  try {
    const pr = await DataRecord.findOne({
      typeKey: 'purchase_requirements',
      ref: params.prRef,
      deletedAt: null,
    })
      .select('data projectId')
      .exec();
    if (!pr) return;
    const prd = pr.data as Record<string, unknown>;

    // Only the plain indent graduates: a DSR requirement (graduated into the
    // BOQ register by the DSR chain) and a BQ-tied requirement (standard PR
    // flow) must not gain a duplicate commercial indent of themselves.
    if (String(prd.dsrRef ?? '').trim() !== '') return;
    if (String(prd.boqRef ?? '').trim() !== '') return;

    // Already graduated? The marker is the graduated indent's register ref;
    // a second completion of the chain must not raise it again.
    const prdRefs: string[] = Array.isArray(prd.graduatedToBoq)
      ? prd.graduatedToBoq.map(String)
      : [];
    const live = await DataRecord.find({
      typeKey: 'boq_indents',
      ref: { $in: prdRefs },
      deletedAt: null,
    }).select('ref').exec();
    if (live.length > 0) return;

    // One line per item, the same shape the desk's own dialog stores:
    // { boqRef, qty }. Indent items are not on the BOQ (that is what an
    // indent is), so the lines carry their own description and UoM on top of
    // the boqRef key the desk's line-join understands; the head item is the
    // fallback for legacy single-line rows.
    const num = (v: unknown): number | undefined => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const gradItems: { boqRef: string; qty: number; description: string; unit: string }[] = [];
    const rawLines = prd.lines;
    if (Array.isArray(rawLines) && rawLines.length > 0) {
      for (const l of rawLines) {
        const r = (l ?? {}) as Record<string, unknown>;
        const item = String(r.item ?? '').trim();
        if (item === '') continue;
        const qty = num(r.qty) ?? 1;
        gradItems.push({
          boqRef: params.prRef,
          qty,
          description: item,
          unit: String(r.uom ?? '').trim(),
        });
      }
    }
    if (gradItems.length === 0) {
      const head = String(prd.item ?? '').trim();
      if (head !== '') {
        gradItems.push({
          boqRef: params.prRef,
          qty: num(prd.quantity) ?? 1,
          description: head,
          unit: '',
        });
      }
    }
    if (gradItems.length === 0) return;

    const estValue = num(prd.value);

    const indentsType = await getTypeOrFail('boq_indents');
    const indent = await createRecord(
      indentsType,
      {
        projectId: pr.projectId ?? params.projectId ?? null,
        data: {
          // The requirement's PR number is the document's PR no — the desk
          // shows it in its first column and the RFQ screen links its `prRef`
          // back to this row's prNo / ref.
          prNo: params.prRef,
          date: new Date().toISOString().slice(0, 10),
          ...(prd.requiredBy ? { needBy: String(prd.requiredBy).slice(0, 10) } : {}),
          ...(prd.raisedBy ? { raisedBy: String(prd.raisedBy) } : {}),
          // The desk's indent priorities are Low / Normal / Urgent; a
          // requirement's High / Medium / Low maps down to that ladder.
          priority:
            String(prd.priority ?? '').trim() === 'High'
              ? 'Urgent'
              : String(prd.priority ?? '').trim() === 'Low'
                ? 'Low'
                : 'Normal',
          // Value (₹L) → the register's ₹ currency field. Blank when the
          // site left it — commercial prices it from here.
          ...(estValue !== undefined ? { estValue: estValue * 100000 } : {}),
          remarks:
            `Equipment requirement ${params.prRef} (equipment not in the BOQ) — ` +
            `approved through the BOQ flow: commercial review, PM sanction.`,
          status: 'Submitted',
          lines: gradItems,
        },
      },
      params.actor,
    );

    // Marker: the requirement's own DSR tab and the desk's PR picker read
    // this back — the DSR-side graduation uses the same list.
    prd.graduatedToBoq = [String(indent.ref)];
    pr.data = prd;
    pr.markModified('data');
    await pr.save();

    // The commercial desk owns the indent register, so it pings when a
    // requirement graduates into it — the audience the DSR graduation
    // notifies.
    const owners = await (await import('../admin/user.model.js')).User.find(
      { roleName: 'commercialfinance', deletedAt: null },
    ).select('id name email').exec();
    for (const owner of owners) {
      await notify({
        recipientId: String(owner.id),
        recipientEmail: owner.email,
        actorId: params.actor.id,
        actorEmail: params.actor.email,
        actorName: params.actor.name,
        action: 'forwarded',
        entity: 'boq_indents',
        entityId: String(indent.ref),
        remark: `Equipment requirement ${params.prRef} approved — it graduated into the indent register as ${indent.ref} for commercial processing.`,
      });
    }

    logger.info(
      { pr: params.prRef, indent: String(indent.ref), lines: gradItems.length },
      'requirement graduated into the indent register',
    );

    // The graduated indent is a commercial-row document, not a Draft: the
    // moment it lands in the register it walks its own chain (commercial
    // review -> CEO / Director sanction). Same open the desk's
    // Submitted-then-send path uses, so the row reads Under approval with
    // its status flipping live on each decision. Best-effort like the rest
    // of this hook: a failure leaves the row Submitted, and the desk's
    // "Send for approval" opens the chain later.
    try {
      const { startApprovalForRecord } = await import('../records/approval-trigger.js');
      const approvalId = await startApprovalForRecord(
        indent,
        'boq_indents',
        params.actor.id,
        params.actor.email,
      );
      if (approvalId) {
        indent.data = { ...(indent.data as Record<string, unknown>), approvalId };
        indent.markModified('data');
        await indent.save();
      }
    } catch (err) {
      logger.warn(
        { indent: String(indent.ref), err: String(err) },
        'graduated indent chain open failed — row stays Submitted for the manual send',
      );
    }
  } catch (err) {
    logger.warn(
      { pr: params.prRef, err: String(err) },
      'requirement -> indent graduation failed',
    );
  }
}
