import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { loginController, logoutController, meController, refreshController } from './auth.controller.js';
import { authenticate } from './auth.middleware.js';

export const authRouter = Router();

authRouter.post('/login', asyncHandler(loginController));
authRouter.post('/refresh', asyncHandler(refreshController));
authRouter.post('/logout', asyncHandler(logoutController));
authRouter.get('/me', authenticate, asyncHandler(meController));
