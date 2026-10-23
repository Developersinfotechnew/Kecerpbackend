import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import {
  createNavEntryController,
  deleteNavEntryController,
  listNavEntriesAdminController,
  updateNavEntryController,
} from './nav-admin.controller.js';
import { authenticate } from './auth.middleware.js';
import { requirePerm } from './authz.middleware.js';
import { navController } from './nav.controller.js';

export const navRouter = Router();

navRouter.use(authenticate);

/**
 * The read endpoint filters by the caller's client services and permissions,
 * because that is what the sidebar renders for them. The admin write endpoints
 * return and mutate the whole catalogue unconditionally — an admin editing the
 * menu should not be filtering against their own permissions.
 */
navRouter.get('/', asyncHandler(navController));

navRouter.get('/admin', requirePerm('admin:view'), asyncHandler(listNavEntriesAdminController));

navRouter.post('/admin', requirePerm('admin:create'), asyncHandler(createNavEntryController));

navRouter.patch(
  '/admin/:id',
  requirePerm('admin:update'),
  asyncHandler(updateNavEntryController),
);

navRouter.delete(
  '/admin/:id',
  requirePerm('admin:delete'),
  asyncHandler(deleteNavEntryController),
);
