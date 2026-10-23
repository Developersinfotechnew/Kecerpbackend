import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm } from '../admin/authz.middleware.js';
import {
  closeIncidentController,
  completeSafetyCheckController,
  createIncidentController,
  createSafetyCheckController,
  getIncidentController,
  getSafetyCheckController,
  listIncidentsController,
  listSafetyChecksController,
  updateIncidentController,
  updateSafetyCheckController,
} from './ehs.controller.js';

/**
 * EHS routes: incidents and safety checks, mounted at /api/ehs.
 *
 * Both registers gate on the same `she` module. There is no delete route —
 * an incident record is a statutory document and a completed check is history,
 * so they are closed or corrected, never removed.
 */
export const ehsRouter = Router();

ehsRouter.use(authenticate);

// Incidents
ehsRouter.get('/incidents', requirePerm('she:view'), asyncHandler(listIncidentsController));
ehsRouter.get('/incidents/:id', requirePerm('she:view'), asyncHandler(getIncidentController));
ehsRouter.post('/incidents', requirePerm('she:create'), asyncHandler(createIncidentController));
ehsRouter.patch('/incidents/:id', requirePerm('she:update'), asyncHandler(updateIncidentController));
ehsRouter.post('/incidents/:id/close', requirePerm('she:update'), asyncHandler(closeIncidentController));

// Safety checks
ehsRouter.get('/safety-checks', requirePerm('she:view'), asyncHandler(listSafetyChecksController));
ehsRouter.get('/safety-checks/:id', requirePerm('she:view'), asyncHandler(getSafetyCheckController));
ehsRouter.post('/safety-checks', requirePerm('she:create'), asyncHandler(createSafetyCheckController));
ehsRouter.patch('/safety-checks/:id', requirePerm('she:update'), asyncHandler(updateSafetyCheckController));
ehsRouter.post('/safety-checks/:id/complete', requirePerm('she:update'), asyncHandler(completeSafetyCheckController));
