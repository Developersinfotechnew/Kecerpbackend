import { Router } from 'express';

import { asyncHandler } from '../../core/middleware/index.js';
import { isMongoConnected } from '../../core/db/index.js';

export const healthRouter = Router();

/**
 * Liveness. Reports whether the process is up and the database is reachable.
 *
 * Returns 503 when the database is down, so a load balancer or container
 * orchestrator stops sending traffic to a node that cannot serve it.
 */
healthRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const mongo = isMongoConnected();

    res.status(mongo ? 200 : 503).json({
      ok: mongo,
      data: {
        status: mongo ? 'up' : 'degraded',
        uptimeSeconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
        checks: { mongo },
      },
    });
  }),
);
