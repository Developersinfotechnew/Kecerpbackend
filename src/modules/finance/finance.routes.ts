import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm } from '../admin/authz.middleware.js';
import {
  listGrnsController,
  getGrnController,
  createGrnController,
  updateGrnController,
  deleteGrnController,
  listPaymentsController,
  getPaymentController,
  createPaymentController,
  updatePaymentController,
  listInvoicesController,
  getInvoiceController,
  createInvoiceController,
  updateInvoiceController,
} from './finance.controller.js';

/**
 * Finance routes.
 *
 * Three typed documents, one router. The path prefix carries the resource, so
 * /api/finance/grn, /api/finance/payments and /api/finance/invoices are
 * separate collections with separate permission gates.
 *
 * GET routes are gated on the module's `view` permission at the router level.
 * POST and PATCH gate on `create` and `update`. The project-scope filter is
 * applied inside each controller from req.user, never from the request body.
 */
export const financeRouter = Router();

financeRouter.use(authenticate);

// GRN
financeRouter.get('/grn', requirePerm('procurement:view'), asyncHandler(listGrnsController));
financeRouter.get('/grn/:id', requirePerm('procurement:view'), asyncHandler(getGrnController));
financeRouter.post('/grn', requirePerm('procurement:create'), asyncHandler(createGrnController));
financeRouter.patch('/grn/:id', requirePerm('procurement:update'), asyncHandler(updateGrnController));
financeRouter.delete('/grn/:id', requirePerm('procurement:delete'), asyncHandler(deleteGrnController));

// Payments
financeRouter.get('/payments', requirePerm('billing:view'), asyncHandler(listPaymentsController));
financeRouter.get('/payments/:id', requirePerm('billing:view'), asyncHandler(getPaymentController));
financeRouter.post('/payments', requirePerm('billing:create'), asyncHandler(createPaymentController));
financeRouter.patch('/payments/:id', requirePerm('billing:update'), asyncHandler(updatePaymentController));

// Invoices
financeRouter.get('/invoices', requirePerm('billing:view'), asyncHandler(listInvoicesController));
financeRouter.get('/invoices/:id', requirePerm('billing:view'), asyncHandler(getInvoiceController));
financeRouter.post('/invoices', requirePerm('billing:create'), asyncHandler(createInvoiceController));
financeRouter.patch('/invoices/:id', requirePerm('billing:update'), asyncHandler(updateInvoiceController));
