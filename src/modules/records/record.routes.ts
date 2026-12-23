import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm, scopeProjects } from '../admin/authz.middleware.js';
import { DataRecord } from './record.model.js';
import { computeCpm } from './wbs-cpm.service.js';
import { computeVendorScores } from './vendor-score.service.js';
import { computeDprPrefill } from './dpr-prefill.service.js';
import { computeProcurementMis } from './procurement-mis.service.js';
import { computeWipFinance } from './wip-finance.service.js';
import { computeDciMis } from './dci-mis.service.js';
import {
  createRecordController,
  createRecordsBulkController,
  createTypeController,
  deleteRecordController,
  deleteTypeController,
  fieldVocabularyController,
  getRecordController,
  getTypeController,
  injectPlannerTaskController,
  listRecordsController,
  listTypesController,
  searchRecordsController,
  updateRecordController,
  updateTypeController,
} from './record.controller.js';

/**
 * Record engine routes.
 *
 * Authentication is the only gate applied here at the router level. The
 * per-type permission is checked inside each controller, because it depends on
 * the type being addressed: a compliance register needs `compliance:create`,
 * a risk register needs `quality:create`. A static `requirePerm` on the route
 * cannot express that, since the type is a path parameter.
 *
 * Type management is different. Editing the metadata itself is a platform act,
 * so those routes gate on `admin:*` directly.
 */
export const recordRouter = Router();

recordRouter.use(authenticate);

// Field-type vocabulary for the admin type editor.
recordRouter.get('/vocabulary', asyncHandler(fieldVocabularyController));

// ---- type catalogue ----
recordRouter.get('/types', asyncHandler(listTypesController));
recordRouter.get('/types/:key', asyncHandler(getTypeController));

recordRouter.post(
  '/types',
  requirePerm('admin:create'),
  asyncHandler(createTypeController),
);
recordRouter.patch(
  '/types/:id',
  requirePerm('admin:update'),
  asyncHandler(updateTypeController),
);
recordRouter.delete(
  '/types/:id',
  requirePerm('admin:delete'),
  asyncHandler(deleteTypeController),
);

// ---- CPM: register before the generic routes so the path is not swallowed by :key ----

/**
 * Critical path computation for a project's WBS.
 *
 * Gated on engineering:view — the same permission that reads the WBS register.
 * Reads all WBS rows for the project and runs forward and backward pass.
 * The result is a live computation, not a stored value.
 */
recordRouter.get(
  '/wbs-critical-path',
  requirePerm('engineering:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const projectId = String(req.query.projectId ?? '');
    if (!projectId) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'projectId is required' } });
      return;
    }

    const result = await computeCpm(projectId);
    res.json({ ok: true, data: result });
  }),
);

// ---- vendor performance auto-score ----

/**
 * Computes and persists a vendor performance row for every vendor in scope.
 * Gated on procurement:view. Read-only from the caller's perspective: the
 * scores land in vendor_performance as rows; the endpoint returns them so a
 * screen can render the grade card immediately.
 */
recordRouter.get(
  '/vendor-scores',
  requirePerm('procurement:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const scope = scopeProjects(user);
    let projectIds: string[];
    if (scope.all) {
      const all = await DataRecord.distinct('projectId', { deletedAt: null, isActive: true });
      projectIds = all.filter((v) => v !== null).map((v) => String(v));
    } else {
      projectIds = scope.ids;
    }

    if (projectIds.length === 0) {
      res.json({ ok: true, data: { scored: [], noHistory: [] } });
      return;
    }

    const result = await computeVendorScores(projectIds);
    res.json({ ok: true, data: result });
  }),
);

/**
 * CR-11: prefill the PM daily progress report from the day's site data.
 * A screen reads this to open the DPR form with the day's DSR numbers,
 * planned progress and pending client inputs already filled. Gated on
 * project:view. The result is a suggestion the PM confirms, not a write.
 */
recordRouter.get(
  '/dpr-prefill',
  requirePerm('project:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const projectId = String(req.query.projectId ?? '');
    const date = String(req.query.date ?? '').slice(0, 10);
    if (!projectId || !date) {
      res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'projectId and date are required' } });
      return;
    }

    const prefill = await computeDprPrefill({ projectId, date });
    res.json({ ok: true, data: prefill });
  }),
);

/**
 * CR-26: the procurement department dashboard, cross project. Aggregates the
 * existing registers (PR stage, RFQ offers, PO approvals and delivery,
 * BOQ budget) into one view. Read-only; gated on procurement:view.
 */
recordRouter.get(
  '/procurement-mis',
  requirePerm('procurement:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const scope = scopeProjects(user);
    const projectIds = scope.all ? null : scope.ids;
    const data = await computeProcurementMis({
      projectIds,
      scopeLabel: scope.all ? 'All projects' : 'In-scope projects',
    });
    res.json({ ok: true, data });
  }),
);

/**
 * Project WIP Finance report: per project, per discipline — budget,
 * commitment (PR/PO made), actual (advance paid + GRN posted) and assigned
 * (actual + commitment + remaining order plan).
 *
 * Company-wide roll-up: it lists EVERY active project, not just the
 * sign-in's own — a finance view, like the procurement department screen.
 * Gated on procurement:view.
 */
recordRouter.get(
  '/wip-finance',
  requirePerm('procurement:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    // Not scoped to the user's projectIds: the WIP finance report is a
    // company roll-up, so it reads every active project in the system.
    const data = await computeWipFinance({
      projectIds: null,
      scopeLabel: 'All projects',
    });
    res.json({ ok: true, data });
  }),
);

recordRouter.get(
  '/dci-mis',
  requirePerm('dms:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const scope = scopeProjects(user);
    const projectIds = scope.all ? null : scope.ids;
    const data = await computeDciMis({
      projectIds,
      scopeLabel: scope.all ? 'All projects' : 'In-scope projects',
    });
    res.json({ ok: true, data });
  }),
);

// ---- records ----
// Global cross-register search. Gated per type inside the controller (the
// caller only sees registers they already have view permission on), so no
// static route-level permission here. Registered before the :key routes so
// "search" is not swallowed as a type key.
recordRouter.get('/search', asyncHandler(searchRecordsController));
recordRouter.get('/:key', asyncHandler(listRecordsController));
recordRouter.get('/:key/:id', asyncHandler(getRecordController));
recordRouter.post('/:key/bulk', asyncHandler(createRecordsBulkController));
recordRouter.post('/:key', asyncHandler(createRecordController));
recordRouter.patch('/:key/:id', asyncHandler(updateRecordController));
recordRouter.delete('/:key/:id', asyncHandler(deleteRecordController));

/**
 * Inject a new task into the project's saved plan. Called from the DSR /
 * Purchase Requirement forms when the engineer picks "Others" in the task
 * dropdown and submits a name that does not yet exist in the plan.
 */
recordRouter.post(
  '/project_planner/inject-task',
  requirePerm('engineering:create'),
  asyncHandler(injectPlannerTaskController),
);
