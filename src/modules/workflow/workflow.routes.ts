import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm, requireRole } from '../admin/authz.middleware.js';
import { act, awaitingFor, cancel, historyFor, queueFor, recordApprovalState, recordApprovalStatesFor, returnedBy, resubmit, start, getInstanceTrail, type HistoryStatus } from './workflow.service.js';
import { TRIGGER_TYPE_KEYS, recordPriority } from '../records/approval-trigger.js';
import { DataRecord } from '../records/record.model.js';
import { ApprovalInstance } from './approval-instance.model.js';
import {
  createChainController,
  deleteChainController,
  getInstanceController,
  listChainsController,
  listInstancesController,
  matrixController,
  updateChainController,
} from './workflow-admin.controller.js';
import { syncDsrProgress } from './workflow.service.js';

export const workflowRouter = Router();

workflowRouter.use(authenticate);

/**
 * The unified approval queue. Every module's pending items land here, so an
 * approver has one inbox instead of eight.
 */
workflowRouter.get(
  '/queue',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    // Role-based inbox: the actor's role decides which items show, no
    // project scope or team-membership narrowing.
    const items = await queueFor(user.role);

    res.json({ ok: true, data: items });
  }),
);

/**
 * The resubmission queue. Documents an approver returned to the caller for
 * correction, waiting on them to fix and send back into the chain.
 */
workflowRouter.get(
  '/awaiting',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const items = await awaitingFor(user.id);

    res.json({ ok: true, data: items });
  }),
);

/**
 * An approver's own returns still awaiting resubmission.
 *
 * The mirror of /awaiting. Where /awaiting answers "what is waiting on me,
 * the requester, to fix", this answers "what did I return that is still
 * sitting with someone". Same role gate: workflow:view.
 */
workflowRouter.get(
  '/returned-by-me',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const items = await returnedBy(user.id);

    res.json({ ok: true, data: items });
  }),
);

/**
 * Full lifecycle history for this user.
 *
 * Every instance the user raised or decided on, filterable by status. This is
 * the "maintain each record like pending, returned, rejected, approved" view:
 * one record's journey, per user. Gated on workflow:view.
 */
workflowRouter.get(
  '/history',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const status = req.query.status as HistoryStatus | undefined;
    const valid: Array<HistoryStatus | undefined> = [
      'pending', 'returned', 'rejected', 'approved', 'cancelled', undefined,
    ];
    const safeStatus = valid.includes(status) ? status : undefined;

    const items = await historyFor(user.id, safeStatus);

    res.json({ ok: true, data: items });
  }),
);

/**
 * Starts an approval chain. Modules call this; it is not a user-facing
 * endpoint. Gated on workflow:create so only a module or an admin can open a
 * chain directly.
 */
workflowRouter.post(
  '/instances',
  requirePerm('workflow:create'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const body = req.body as {
      workflowKey?: string;
      entity?: string;
      entityId?: string;
      projectId?: string | null;
      amount?: number;
    };

    if (!body.workflowKey || !body.entity || !body.entityId) {
      res.status(422).json({
        ok: false,
        error: {
          code: 'VALIDATION_FAILED',
          message: 'workflowKey, entity and entityId are required',
        },
      });
      return;
    }

    const result = await start({
      workflowKey: body.workflowKey,
      entity: body.entity,
      entityId: body.entityId,
      projectId: body.projectId ?? null,
      amount: body.amount ?? 0,
      requestedBy: user.id,
      requestedByEmail: user.email,
      // Only record-engine documents carry a priority. Project-creation chains
      // have no register behind them, so pass nothing and let the queue fall
      // back to Medium.
      priority: TRIGGER_TYPE_KEYS.includes(body.entity)
        ? recordPriority(
            await DataRecord.findOne({ typeKey: body.entity, ref: body.entityId, deletedAt: null }).select('data').exec(),
          )
        : undefined,
    });

    res.status(201).json({ ok: true, data: result });
  }),
);

/** Records one actor's decision on one step. */
/**
 * Manual send-for-approval: opens the register's mapped chain for a record
 * whose create-time trigger missed it (old row, or a server that had not
 * restarted with the trigger). The register key decides the chain — the
 * client never knows workflow keys. Gated on workflow:create, which every
 * raiser role carries. A register without a trigger mapping is a 404, not
 * a broken chain: the UI then simply shows no button.
 */
workflowRouter.post(
  '/instances/send',
  requirePerm('workflow:create'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;
    const body = req.body as { entity?: string; entityId?: string; projectId?: string };
    const entity = String(body.entity ?? '');
    const entityId = String(body.entityId ?? '');
    if (!entity || !entityId) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'entity and entityId are required' } });
      return;
    }
    const rec = await DataRecord.findOne({ typeKey: entity, ref: entityId, deletedAt: null }).exec();
    if (!rec) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Record not found' } });
      return;
    }
    // An open or closed chain already owns this record; only send a chain-less row.
    const existing = await ApprovalInstance.findOne({
      entity,
      entityId,
      deletedAt: null,
    })
      .sort({ createdAt: -1 })
      .exec();
    if (existing) {
      res.status(409).json({ ok: false, error: { code: 'ALREADY_STARTED', message: 'This record already has an approval chain.' } });
      return;
    }
    const { startChainForRecord } = await import('../records/approval-trigger.js');
    const result = await startChainForRecord(entity, rec, { id: user.id, email: user.email });
    if (!result.id) {
      res.status(404).json({ ok: false, error: { code: 'NO_CHAIN', message: 'This register has no approval chain configured.' } });
      return;
    }
    res.status(201).json({ ok: true, data: result });
  }),
);

workflowRouter.post(
  '/instances/:id/act',
  requirePerm('workflow:approve'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const body = req.body as {
      action?: 'approve' | 'reject' | 'return';
      remark?: string;
      /** CR-02: evidence attachment (signed copy, marked-up drawing) filed with the decision. */
      evidence?: { url?: unknown; name?: unknown } | null;
    };

    const evidence =
      body.evidence &&
      typeof body.evidence === 'object' &&
      typeof body.evidence.url === 'string' &&
      typeof body.evidence.name === 'string'
        ? { url: body.evidence.url, name: body.evidence.name }
        : null;

    // CR-02: record where the decision was made from. X-Forwarded-For carries
    // the client address through the Vercel/Render proxies; req.ip is the
    // fallback when no proxy header is present.
    const forwarded = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim();
    const clientIp = forwarded || req.socket.remoteAddress || '';

    if (!body.action) {
      res.status(422).json({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'action is required' },
      });
      return;
    }

    // Express 5 types a route param as string | string[]; this route has a
    // single :id segment, so flatten to a string.
    const id = String(req.params.id ?? '');
    if (!id) {
      res.status(422).json({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'id is required' },
      });
      return;
    }

    // Role-based approval: owning the step's role is enough to act, no
    // project-team membership required.
    const result = await act({
      instanceId: id,
      actorId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      actorRole: user.role,
      action: body.action,
      remark: body.remark ?? '',
      evidence,
      ip: clientIp,
    });

    res.json({ ok: true, data: result });
  }),
);

/**
 * Resubmits a returned item back into the chain.
 *
 * Gated on workflow:view, not workflow:approve. Resubmission is the
 * requester acting on their own document — not an approver taking a step —
 * so it must not depend on the approver permission. The service enforces
 * ownership regardless: only the user the item is awaiting may resubmit.
 */
workflowRouter.post(
  '/instances/:id/resubmit',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const body = req.body as { remark?: string };

    const id = String(req.params.id ?? '');
    if (!id) {
      res.status(422).json({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'id is required' },
      });
      return;
    }

    const result = await resubmit({
      instanceId: id,
      actorId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      remark: body.remark ?? '',
    });

    res.json({ ok: true, data: result });
  }),
);

/**
 * The decision trail for one instance, without the admin gate.
 *
 * Any user who can view the workflow may read the notes that earlier
 * approvers left on a document. This is what the queue's "View earlier notes"
 * link uses; it is deliberately not under /admin so a regular approver is not
 * blocked by admin:view.
 */
workflowRouter.get(
  '/instances/:id/trail',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const id = String(req.params.id ?? '');
    if (!id) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'id is required' } });
      return;
    }

    const trail = await getInstanceTrail(id);
    res.json({ ok: true, data: trail });
  }),
);

/**
 * The live approval state of one record, for a register's detail view.
 *
 * A register row shows its status word; this answers the full question: is a
 * chain open, where it sits, who owns the step now, who is next, and what
 * earlier steps decided. workflow:view, like the trail route: a regular
 * approver on the record's project may read it, an admin is not required.
 */
workflowRouter.get(
  '/records/:entity/:ref',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const entity = String(req.params.entity ?? '');
    const ref = String(req.params.ref ?? '');
    if (!entity || !ref) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'entity and ref are required' } });
      return;
    }

    const state = await recordApprovalState(entity, ref);
    if (!state) {
      res.json({ ok: true, data: null });
      return;
    }

    res.json({ ok: true, data: state });
  }),
);

/**
 * Manually re-trigger DSR → Planning sync for an approved DSR whose sync
 * previously failed (e.g. storage quota full at approval time).
 */
workflowRouter.post(
  '/dsr-entries/:ref/sync-planning',
  requirePerm('workflow:create'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const ref = String(req.params.ref ?? '');
    if (!ref) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'ref is required' } });
      return;
    }

    const dsr = await DataRecord.findOne({ typeKey: 'dsr_entries', ref, deletedAt: null }).exec();
    if (!dsr) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'DSR not found' } });
      return;
    }

    // Find the approval instance to get projectId and requestedBy.
    const instance = await ApprovalInstance.findOne({ entity: 'dsr_entries', entityId: ref, deletedAt: null })
      .sort({ createdAt: -1 })
      .exec();
    if (!instance) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'No approval instance found for this DSR' } });
      return;
    }

    await syncDsrProgress({
      entity: 'dsr_entries',
      entityId: ref,
      projectId: instance.projectId,
      requestedBy: instance.requestedBy,
    });

    res.json({ ok: true, data: { message: 'DSR progress synced to planning' } });
  }),
);

/**
 * Bulk live chain position for a register's rows: where each record's
 * approval sits right now, plus who owns the next step. One request, so
 * the list view does not fan out to N detail calls.
 */
workflowRouter.get(
  '/records/:entity/states',
  requirePerm('workflow:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const entity = String(req.params.entity ?? '');
    if (!entity) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'entity is required' } });
      return;
    }
    const rawRefs = String(req.query.refs ?? '');
    const refs = rawRefs
      ? rawRefs.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200)
      : [];

    const states = await recordApprovalStatesFor(entity, refs);
    res.json({ ok: true, data: states });
  }),
);

workflowRouter.post(
  '/instances/:id/cancel',
  requirePerm('admin:update'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const id = String(req.params.id ?? '');
    if (!id) {
      res.status(422).json({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'id is required' },
      });
      return;
    }

    await cancel(id, user.role);
    res.json({ ok: true, data: { id } });
  }),
);

/**
 * Admin surface for the approval chain engine.
 *
 * Gated on admin:view — the chain definitions and full instance history are
 * management data, not the daily queue any approver uses.
 */
workflowRouter.get(
  '/admin/chains',
  requirePerm('admin:view'),
  asyncHandler(listChainsController),
);

workflowRouter.get(
  '/admin/matrix',
  requirePerm('admin:view'),
  asyncHandler(matrixController),
);

workflowRouter.get(
  '/admin/instances',
  requirePerm('admin:view'),
  asyncHandler(listInstancesController),
);

workflowRouter.get(
  '/admin/instances/:id',
  requirePerm('admin:view'),
  asyncHandler(getInstanceController),
);

/**
 * Chain configuration writes. The approval matrix is the backbone of who may
 * approve what, so reconfiguring it is reserved to the superadmin role. Every
 * write marks the chain `customized`, which the boot seed then respects.
 */
workflowRouter.post(
  '/admin/chains',
  requireRole('superadmin'),
  asyncHandler(createChainController),
);

workflowRouter.patch(
  '/admin/chains/:id',
  requireRole('superadmin'),
  asyncHandler(updateChainController),
);

workflowRouter.delete(
  '/admin/chains/:id',
  requireRole('superadmin'),
  asyncHandler(deleteChainController),
);

