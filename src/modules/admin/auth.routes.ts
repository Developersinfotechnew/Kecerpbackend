import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import {
  loginController,
  logoutController,
  meController,
  refreshController,
  requestPasswordResetController,
  verifyPasswordResetController,
} from './auth.controller.js';
import { authenticate } from './auth.middleware.js';

export const authRouter = Router();

authRouter.post('/login', asyncHandler(loginController));
authRouter.post('/refresh', asyncHandler(refreshController));
authRouter.post('/logout', asyncHandler(logoutController));
authRouter.get('/me', authenticate, asyncHandler(meController));

// Password reset (public): request an OTP to both email and phone, then
// verify it with a new password. Neither route requires a session.
authRouter.post('/reset/request', asyncHandler(requestPasswordResetController));
authRouter.post('/reset/verify', asyncHandler(verifyPasswordResetController));
