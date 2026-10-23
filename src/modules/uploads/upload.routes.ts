import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { downloadController, uploadController } from './upload.controller.js';

/**
 * Upload routes.
 *
 * Only POST authenticates. GET /download is deliberately unauthenticated: its
 * token is the credential, and the browser opens that URL in a bare request with
 * no Authorization header available to send.
 *
 * POST does not take a `requirePerm` here, because the register a file belongs
 * to is only known to the caller. The controller checks the permission the
 * caller names in ?perm=, which keeps upload permission tied to the register's
 * own create permission rather than a separate grant.
 */
export const uploadRouter = Router();

uploadRouter.post('/', authenticate, asyncHandler(uploadController));
uploadRouter.get('/download', asyncHandler(downloadController));
