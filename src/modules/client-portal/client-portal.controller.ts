import { Router, type Request, type Response, type NextFunction } from 'express';
import { asyncHandler } from '../../core/middleware/asyncHandler.js';
import { errors } from '../../core/errors/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { ProjectUpdate, SiteGallery } from './index.js';
import { ApprovalInstance } from '../workflow/approval-instance.model.js';
import type { AuthUser } from '../../core/types/auth.js';
import { Types } from 'mongoose';

function requireClient(req: Request, res: Response, next: NextFunction): void {
  const u = req.user as AuthUser | undefined;
  if (!u || !u.clientIds || u.clientIds.length === 0) {
    res.status(403).json({ ok: false as const, error: { code: 'FORBIDDEN', message: 'Client access required' } });
    return;
  }
  next();
}

function clientFilter(req: Request): Record<string, string> {
  const u = req.user as AuthUser;
  const filter: Record<string, unknown> = {};
  const pid = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
  const cid = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;
  if (pid) filter.projectId = pid;
  if (cid) filter.clientId = cid;
  return filter as Record<string, string>;
}

export function clientPortalRouter(): Router {
  const router = Router();

  // All routes require a valid JWT + at least one client assignment
  router.use(authenticate);
  router.use(requireClient);

  // ── Project Updates ──────────────────────────────────────────────────────

  router.get(
    '/updates',
    asyncHandler(async (req: Request, res: Response) => {
      const updates = await ProjectUpdate.find(clientFilter(req))
        .sort({ isPinned: -1, createdAt: -1 })
        .limit(100)
        .lean()
        .exec();
      res.json({ ok: true as const, data: updates });
    }),
  );

  router.post(
    '/updates',
    asyncHandler(async (req: Request, res: Response) => {
      const { projectId, title, body, isPinned } = req.body;
      if (!projectId || !title || !body) {
        res.status(400).json({ ok: false as const, error: { code: 'BAD', message: 'projectId, title, body required' } });
        return;
      }
      const u = req.user as AuthUser;
      const update = await ProjectUpdate.create({
        projectId,
        clientId: u.clientIds[0],
        title,
        body,
        postedBy: u.id,
        postedByName: u.name,
        isPinned: isPinned ?? false,
      });
      res.status(201).json({ ok: true as const, data: update });
    }),
  );

  // ── Site Gallery ─────────────────────────────────────────────────────────

  router.get(
    '/gallery',
    asyncHandler(async (req: Request, res: Response) => {
      const images = await SiteGallery.find(clientFilter(req))
        .sort({ date: -1, createdAt: -1 })
        .limit(200)
        .lean()
        .exec();
      res.json({ ok: true as const, data: images });
    }),
  );

  router.post(
    '/gallery',
    asyncHandler(async (req: Request, res: Response) => {
      const { projectId, date, caption, imageUrl, thumbnailUrl } = req.body;
      if (!projectId || !date || !imageUrl) {
        res.status(400).json({ ok: false as const, error: { code: 'BAD', message: 'projectId, date, imageUrl required' } });
        return;
      }
      const u = req.user as AuthUser;
      const entry = await SiteGallery.create({
        projectId,
        clientId: u.clientIds[0],
        date,
        caption: caption || '',
        imageUrl,
        thumbnailUrl,
        uploadedBy: u.id,
        uploadedByName: u.name,
      });
      res.status(201).json({ ok: true as const, data: entry });
    }),
  );

  router.delete(
    '/gallery/:id',
    asyncHandler(async (req: Request, res: Response) => {
      await SiteGallery.findByIdAndDelete(req.params.id).exec();
      res.json({ ok: true as const, data: null });
    }),
  );

  // ── Approvals ────────────────────────────────────────────────────────────

  router.get(
    '/approvals',
    asyncHandler(async (req: Request, res: Response) => {
      const u = req.user as AuthUser;
      const projectFilter = typeof req.query.projectId === 'string' ? { projectId: req.query.projectId } : {};
      const instances = await ApprovalInstance.find({
        ...projectFilter,
        projectId: { $in: u.projectIds },
        status: { $in: ['pending', 'in_progress'] },
        deletedAt: null,
      })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()
        .exec();
      res.json({ ok: true as const, data: instances });
    }),
  );

  router.post(
    '/approvals/:id/act',
    asyncHandler(async (req: Request, res: Response) => {
      const { action, remark } = req.body;
      if (!['approved', 'rejected'].includes(action)) {
        res.status(400).json({ ok: false as const, error: { code: 'BAD', message: 'action must be approved or rejected' } });
        return;
      }
      const u = req.user as AuthUser;
      const instance = await ApprovalInstance.findById(req.params.id).exec();
      if (!instance || instance.deletedAt) {
        res.status(404).json({ ok: false as const, error: { code: 'NOT_FOUND', message: 'Approval not found' } });
        return;
      }
      if (!u.projectIds.includes(String(instance.projectId))) {
        res.status(403).json({ ok: false as const, error: { code: 'FORBIDDEN', message: 'Not your project' } });
        return;
      }
      if (instance.status !== 'pending') {
        res.status(400).json({ ok: false as const, error: { code: 'BAD', message: 'Already resolved' } });
        return;
      }

      instance.actions.push({
        stepOrder: instance.currentStep,
        role: 'client',
        actorId: new Types.ObjectId(u.id),
        actorEmail: u.email,
        actorName: u.name,
        action: action as 'approved' | 'rejected',
        remark: remark || '',
        at: new Date(),
      });

      if (action === 'rejected') {
        instance.status = 'rejected';
        instance.completedAt = new Date();
      } else {
        // Client approval advances to next step or closes
        if (instance.currentStep >= instance.totalSteps) {
          instance.status = 'approved';
          instance.completedAt = new Date();
        } else {
          instance.currentStep += 1;
        }
      }

      await instance.save();
      res.json({ ok: true as const, data: instance });
    }),
  );

  return router;
}
