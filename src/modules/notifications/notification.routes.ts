import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { markAllRead, bell } from './notification.service.js';

/**
 * Notification endpoints. One router, two verbs.
 *
 * The bell is scoped to the caller only; there is no admin "all users" view
 * because that would leak remark text across users and break the "your
 * inbox" mental model.
 */
export const notificationRouter = Router();

notificationRouter.use(authenticate);

/** GET /api/notifications — the recipient's bell. */
notificationRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const limit = Math.min(Number(req.query.limit ?? 20), 50);
    const data = await bell(user.id, limit);

    res.json({ ok: true, data });
  }),
);

/** POST /api/notifications/read-all — clears the red dot. */
notificationRouter.post(
  '/read-all',
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const changed = await markAllRead(user.id);

    res.json({ ok: true, data: { changed } });
  }),
);
