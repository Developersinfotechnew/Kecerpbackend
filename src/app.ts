import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
// helmet v8 ESM entry exports the factory as the default export. Under NodeNext
// type resolution in some build environments the call signature is lost, so we
// widen through `any` to keep both the type check and the runtime import clean.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const createHelmet = helmet as any;
import { pinoHttp } from 'pino-http';

import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './core/middleware/index.js';
import { logger } from './core/logger/index.js';
import { authRouter } from './modules/admin/auth.routes.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { navRouter } from './modules/admin/nav.routes.js';
import { workflowRouter } from './modules/workflow/workflow.routes.js';
import { financeRouter } from './modules/finance/finance.routes.js';
// HR routes unmounted — HR cluster moving to a separate CRM/HR app.
// import { hrRouter } from './modules/hr/hr.routes.js';
import { assetsRouter } from './modules/assets/assets.routes.js';
import { ehsRouter } from './modules/ehs/ehs.routes.js';
import { inventoryRouter } from './modules/inventory/inventory.routes.js';
import { notificationRouter } from './modules/notifications/notification.routes.js';
import { recordRouter } from './modules/records/record.routes.js';
import { uploadRouter } from './modules/uploads/upload.routes.js';
import { projectRouter } from './modules/project/project.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { clientPortalRouter } from './modules/client-portal/client-portal.controller.js';

/**
 * Express application.
 *
 * Middleware order is the security order:
 *   1. helmet      response headers
 *   2. cors        origin allowlist
 *   3. body parser bounded size
 *   4. request log
 *   5. routes      each route applies authenticate, requirePerm, scopeProjects
 *   6. 404
 *   7. error
 */
export function createApp(): express.Express {
  const app = express();

  // Do not advertise the framework. Express answers with X-Powered-By by default.
  app.disable('x-powered-by');

  // No etags, no store, on every API response.
  //
  // Express generates an ETag by default and, with no Cache-Control present,
  // browsers apply heuristic caching and answer 304 from their own store. In
  // this app that is a data leak, not just staleness: /api/nav and /api/projects
  // return different data per user and per scope. If a branch head logs out and
  // a site engineer logs in on the same browser, a 304 serves the branch head's
  // navigation to the site engineer. The same goes for the auth/me payload.
  //
  // Disabling etags removes the conditional-request path entirely; no-store
  // tells the browser not to keep the body either.
  app.disable('etag');

  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });

  app.use(
    createHelmet({
      // Spread the CSP key only in production. Under exactOptionalPropertyTypes
      // a literal `undefined` is not assignable to helmet's option type, and in
      // dev we want CSP off entirely rather than set to some empty default.
      ...(env.isProduction ? {} : { contentSecurityPolicy: false }),
      crossOriginResourcePolicy: { policy: 'same-site' },
      hsts: env.isProduction ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );

  app.use(
    cors({
      origin: env.corsOrigin.split(',').map((o) => o.trim()),
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  );

  // express.json() only reads application/json bodies, so a multipart upload
  // passes through untouched and the uploads module reads the stream itself.
  // Verified: with json() mounted first, a multipart body still arrives in
  // full. Do not add a second json() scoped to /api/uploads — it would read
  // the stream before the parser does.
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(cookieParser());

  app.use(
    pinoHttp({
      logger,
      autoLogging: {
        ignore: (req) => req.url === '/api/health',
      },
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    }),
  );

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/nav', navRouter);
  app.use('/api/workflow', workflowRouter);
  app.use('/api/finance', financeRouter);
  // HR routes unmounted — see import comment above.
  // app.use('/api/hr', hrRouter);
  app.use('/api/assets', assetsRouter);
  app.use('/api/ehs', ehsRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/notifications', notificationRouter);
  app.use('/api/records', recordRouter);
  app.use('/api/uploads', uploadRouter);
  app.use('/api/projects', projectRouter);
  app.use('/api/client-portal', clientPortalRouter());

  app.get('/api', (_req, res) => {
    res.json({ ok: true, data: { name: 'kec-erp-api', version: '0.1.0' } });
  });

  // A route that throws synchronously must not crash the process.
  app.get('/api/_boom', () => {
    throw new Error('deliberate test error');
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
