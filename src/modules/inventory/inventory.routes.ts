import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm } from '../admin/authz.middleware.js';
import {
  adjustSpareController,
  createIssueController,
  createSpareController,
  getIssueController,
  getSpareController,
  listIssuesController,
  listSparesController,
  markIssuedController,
  markReturnedController,
  updateIssueController,
  updateSpareController,
} from './inventory.controller.js';

/**
 * Inventory routes: spares and issues, mounted at /api/inventory.
 *
 * Both resources gate on the `spares` module. The `adjust` action and the two
 * issue state transitions (issue, return) are the points at which stock moves,
 * so they gate on `spares:update` even though the underlying operation is a
 * stock deduction, not a plain field edit.
 */
export const inventoryRouter = Router();

inventoryRouter.use(authenticate);

// Spares
inventoryRouter.get('/spares', requirePerm('spares:view'), asyncHandler(listSparesController));
inventoryRouter.get('/spares/:id', requirePerm('spares:view'), asyncHandler(getSpareController));
inventoryRouter.post('/spares', requirePerm('spares:create'), asyncHandler(createSpareController));
inventoryRouter.patch('/spares/:id', requirePerm('spares:update'), asyncHandler(updateSpareController));
inventoryRouter.post('/spares/:id/adjust', requirePerm('spares:update'), asyncHandler(adjustSpareController));

// Issues
inventoryRouter.get('/issues', requirePerm('spares:view'), asyncHandler(listIssuesController));
inventoryRouter.get('/issues/:id', requirePerm('spares:view'), asyncHandler(getIssueController));
inventoryRouter.post('/issues', requirePerm('spares:create'), asyncHandler(createIssueController));
inventoryRouter.patch('/issues/:id', requirePerm('spares:update'), asyncHandler(updateIssueController));
inventoryRouter.post('/issues/:id/issue', requirePerm('spares:update'), asyncHandler(markIssuedController));
inventoryRouter.post('/issues/:id/return', requirePerm('spares:update'), asyncHandler(markReturnedController));
