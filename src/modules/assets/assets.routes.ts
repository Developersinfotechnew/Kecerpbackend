import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm } from '../admin/authz.middleware.js';
import {
  cancelMaintenanceController,
  completeMaintenanceController,
  createAssetController,
  createMaintenanceController,
  deleteAssetController,
  deleteMaintenanceController,
  deployAssetController,
  disposeAssetController,
  getAssetController,
  getMaintenanceController,
  listAssetsController,
  listDueForServiceController,
  listMaintenanceController,
  logReadingController,
  sellAssetController,
  startMaintenanceController,
  updateAssetController,
  updateMaintenanceController,
  writeOffAssetController,
} from './assets.controller.js';

/**
 * Assets and maintenance routes.
 *
 * Two resources, one router, mounted at /api/assets:
 *
 *   /assets        the register itself, gated on assets:*
 *   /assets/:id/*  lifecycle actions (reading, deploy, write-off, dispose,
 *                  sell), also gated on assets:*
 *   /maintenance   the CMMS job register, gated on cmms:*
 *
 * `due` is a static path and must be registered before `/:id`, or Express
 * would match it as an id.
 */
export const assetsRouter = Router();

assetsRouter.use(authenticate);

// Asset register
assetsRouter.get('/assets', requirePerm('assets:view'), asyncHandler(listAssetsController));
assetsRouter.get('/assets/:id', requirePerm('assets:view'), asyncHandler(getAssetController));
assetsRouter.post('/assets', requirePerm('assets:create'), asyncHandler(createAssetController));
assetsRouter.patch('/assets/:id', requirePerm('assets:update'), asyncHandler(updateAssetController));
assetsRouter.delete('/assets/:id', requirePerm('assets:delete'), asyncHandler(deleteAssetController));

// Asset lifecycle actions
assetsRouter.post('/assets/:id/reading', requirePerm('assets:update'), asyncHandler(logReadingController));
assetsRouter.post('/assets/:id/deploy', requirePerm('assets:update'), asyncHandler(deployAssetController));
assetsRouter.post('/assets/:id/write-off', requirePerm('assets:update'), asyncHandler(writeOffAssetController));
assetsRouter.post('/assets/:id/dispose', requirePerm('assets:update'), asyncHandler(disposeAssetController));
assetsRouter.post('/assets/:id/sell', requirePerm('assets:update'), asyncHandler(sellAssetController));

// CMMS register — static `due` before `/:id`
assetsRouter.get('/maintenance', requirePerm('cmms:view'), asyncHandler(listMaintenanceController));
assetsRouter.get('/maintenance/due', requirePerm('cmms:view'), asyncHandler(listDueForServiceController));
assetsRouter.get('/maintenance/:id', requirePerm('cmms:view'), asyncHandler(getMaintenanceController));
assetsRouter.post('/maintenance', requirePerm('cmms:create'), asyncHandler(createMaintenanceController));
assetsRouter.patch('/maintenance/:id', requirePerm('cmms:update'), asyncHandler(updateMaintenanceController));
assetsRouter.delete('/maintenance/:id', requirePerm('cmms:delete'), asyncHandler(deleteMaintenanceController));

// CMMS state machine
assetsRouter.post('/maintenance/:id/start', requirePerm('cmms:update'), asyncHandler(startMaintenanceController));
assetsRouter.post('/maintenance/:id/complete', requirePerm('cmms:update'), asyncHandler(completeMaintenanceController));
assetsRouter.post('/maintenance/:id/cancel', requirePerm('cmms:update'), asyncHandler(cancelMaintenanceController));
