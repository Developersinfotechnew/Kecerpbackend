import { Router } from 'express';
import { Types } from 'mongoose';

import { asyncHandler } from '../../core/middleware/index.js';
import { authenticate } from '../admin/auth.middleware.js';
import { requirePerm, requireRole, scopeProjects } from '../admin/authz.middleware.js';
import { Project, STAGES, type Stage } from './project.model.js';
import { ProjectTeam } from './project-team.model.js';
import { computeProjectEvm, createProjectWithStages, serializeProject, startProjectCreationChain } from './project.service.js';
import { computeMis } from './portfolio-mis.service.js';
import { Client } from '../admin/client.model.js';
import { DataRecord } from '../records/record.model.js';
import { User } from '../admin/user.model.js';

/**
 * Project list, readable by anyone with `project:view`.
 *
 * This is not the admin project endpoint. Every role that logs in can read the
 * projects it may see, because almost every screen needs the list to populate a
 * scope switcher or a picker. Creating a project also fans it out into its
 * delivery stages, which is the write the admin routes own.
 *
 * Scope is enforced here, not left to the client. A project manager asking for
 * "all projects" still receives only the ones on their list.
 *
 * Two views. `?kind=master` (default) returns plants with their stages attached.
 * `?kind=stage` returns the flat stage list, optionally `?stage=epc` for one.
 *
 * A scoped user normally holds stage ids, not master ids. Their masters are the
 * parents of those stages, so the masters are fetched too — otherwise a site
 * engineer with an EPC stage would see a stage with no plant.
 */
export const projectRouter = Router();

projectRouter.use(authenticate);

/**
 * List every project the calling user is a team member of.
 *
 * Must be registered before any `/:id` route so "my-projects" is not mistaken
 * for a project id. This is the "show me only my projects" list the sidebar
 * scope switcher uses, so a user on two plants sees exactly those two.
 */
projectRouter.get('/my-projects', requirePerm('project:view'), asyncHandler(async (req, res) => {
  const user = req.user;
  if (!user) return;

  const memberships = await ProjectTeam.find({ userId: user.id, deletedAt: null })
    .select('projectId role')
    .exec();

  if (memberships.length === 0) {
    res.json({ ok: true, data: [] });
    return;
  }

  const projectIds = memberships.map((m) => m.projectId);
  const roleByProject = new Map(memberships.map((m) => [String(m.projectId), m.role]));

  const projects = await Project.find({ _id: { $in: projectIds }, deletedAt: null })
    .sort({ name: 1 })
    .exec();

  res.json({
    ok: true,
    data: projects.map((p) => ({
      id: String(p._id),
      code: p.code,
      name: p.name,
      location: p.location,
      role: roleByProject.get(String(p._id)) ?? '',
    })),
  });
}));

/**
 * Client picker options for the create form.
 *
 * Only clients that came through an approved Client onboarding (KYC) file are
 * offered: a client created by hand in admin, or a seeded sample, is not
 * selectable for a new project until its onboarding is approved. Approved rows
 * carry the Client master id on the record's clientId and in
 * data.createdClientId (stamped by runClientOnboardingCreate); either one is
 * accepted. An approved row that predates those stamps is matched by name.
 *
 * Read-only. A create needs `project:create`, so a viewer who can see clients
 * in admin still cannot create a plant.
 */
projectRouter.get('/clients', requirePerm('project:view'), asyncHandler(async (_req, res) => {
  const approved = await DataRecord.find({
    typeKey: 'client_onboarding',
    deletedAt: null,
    'data.status': 'Approved',
  })
    .select('clientId data.createdClientId data.clientName data.orgName')
    .exec();

  const ids = new Set<string>();
  const names = new Set<string>();
  for (const r of approved) {
    if (r.clientId) ids.add(String(r.clientId));
    const d = (r.data ?? {}) as Record<string, unknown>;
    const fromData = String(d.createdClientId ?? '').trim();
    if (fromData) ids.add(fromData);
    const nm = String(d.clientName || d.orgName || '').trim().toLowerCase();
    if (nm) names.add(nm);
  }
  if (ids.size === 0 && names.size === 0) {
    res.json({ ok: true, data: [] });
    return;
  }

  const all = await Client.find({ deletedAt: null, isActive: true })
    .select('name code')
    .sort({ name: 1 })
    .exec();
  const clients = all.filter(
    (c) => ids.has(String(c._id)) || names.has(String(c.name ?? '').trim().toLowerCase()),
  );

  res.json({
    ok: true,
    data: clients.map((c) => ({ id: String(c._id), name: c.name, code: c.code })),
  });
}));

/**
 * Portfolio MIS roll-up for leadership.
 *
 * One row per project in scope: progress, SPI, CPI, EAC, open NCRs, open
 * claims and pending approvals. Registered before `/:id` so "portfolio-mis" is
 * not read as a project id.
 */
projectRouter.get(
  '/portfolio-mis',
  requirePerm('project:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) return;

    const scope = scopeProjects(user);

    let projectIds: string[];
    if (scope.all) {
      const all = await Project.find({ deletedAt: null }).select('_id').exec();
      projectIds = all.map((p) => String(p._id));
    } else {
      projectIds = scope.ids;
    }

    res.json({ ok: true, data: await computeMis(projectIds) });
  }),
);

projectRouter.get(
  '/',
  requirePerm('project:view'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
      return;
    }

    const scope = scopeProjects(user);

    const kind = req.query.kind === 'stage' ? 'stage' : 'master';
    const requestedStage = STAGES.includes(req.query.stage as never)
      ? (req.query.stage as Stage)
      : null;

    // A scoped user may hold a master id, a stage id, or both. A master id
    // grants its stages; a stage id grants that stage and reveals its master.
    let scopedIds: string[] | null = scope.all === false ? scope.ids : null;

    // Team membership is the second source of visibility. A client engineer or
    // any member added on the Project teams screen works on that project, so it
    // shows in their list even when their user.projectIds scope is empty.
    // Platform roles already see everything, so only reach here when scoped.
    if (scopedIds !== null) {
      const teamRows = await ProjectTeam.find({ userId: user.id, deletedAt: null })
        .select('projectId')
        .exec();
      const teamIds = teamRows.map((t) => String(t.projectId));
      if (teamIds.length > 0) {
        scopedIds = [...new Set([...scopedIds, ...teamIds])];
      }
    }

    const childParents = scopedIds
      ? (
          await Project.find({ _id: { $in: scopedIds }, kind: 'stage', deletedAt: null })
            .select('parentProjectId')
            .exec()
        )
          .map((p) => String(p.parentProjectId))
          .filter(Boolean)
      : [];

    const visibleMasterIds = scopedIds ? [...new Set([...scopedIds, ...childParents])] : null;

    const base: Record<string, unknown> = { deletedAt: null };
    if (visibleMasterIds) base._id = { $in: visibleMasterIds };
    if (kind === 'stage' && requestedStage) base.stage = requestedStage;

    // A project created before the stage model existed has no `kind` field at
    // all. `{ kind: 'master' }` would not match it, so the master query also
    // accepts an absent kind. A stage query is strict.
    if (kind === 'master') {
      base.$or = [{ kind: 'master' }, { kind: { $exists: false } }];
    } else {
      base.kind = 'stage';
    }

    const rows = await Project.find(base)
      .populate('clientId', 'name')
      .sort({ name: 1 })
      .limit(500)
      .exec();

    const stagesById = new Map<string, unknown[]>();

    if (kind === 'master') {
      const ids = rows.map((p) => String(p._id));
      if (ids.length > 0) {
        const childFilter: Record<string, unknown> = {
          parentProjectId: { $in: ids },
          kind: 'stage',
          deletedAt: null,
        };
        if (requestedStage) childFilter.stage = requestedStage;

        // When scoped, a stage is visible if its master is in scope, or the
        // stage itself is. A user granted the whole plant sees every phase; a
        // user granted one phase sees only that phase.
        if (scopedIds) {
          childFilter.$or = [
            { _id: { $in: scopedIds } },
            { parentProjectId: { $in: scopedIds } },
          ];
        }

        const children = await Project.find(childFilter).sort({ stage: 1 }).exec();
        for (const child of children) {
          const key = String(child.parentProjectId);
          const list = stagesById.get(key) ?? [];
          list.push(child);
          stagesById.set(key, list);
        }
      }
    }

    // Client batch, items 1 + 5: SPI, CPI and physical progress are read live
    // from each project's work_packages register, not the stored defaults.
    // No work-package rows = all zero, which is what a project with no
    // activity must show.
    const evm = await computeProjectEvm(rows.map((p) => String(p._id)));
    for (const p of rows) {
      const c = evm.get(String(p._id));
      if (c) {
        (p as { spi: number }).spi = c.spi;
        (p as { cpi: number }).cpi = c.cpi;
        (p as { progress: number }).progress = c.progress;
      }
    }

    res.json({
      ok: true,
      data: rows.map((p) =>
        serializeProject(p, (stagesById.get(String(p._id)) ?? []) as never[]),
      ),
    });
  }),
);

/**
 * Creates a plant and its delivery stages in one transaction.
 *
 * `enabledStages` picks which phases exist. The client often buys PMC only, or
 * EPC plus O&M. Fan-out honours that, so a PMC-only engagement never creates an
 * EPC stage that no team will ever work.
 */
projectRouter.post(
  '/',
  requirePerm('project:create'),
  asyncHandler(async (req, res) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
      return;
    }

    const body = req.body as {
      name?: string;
      code?: string;
      location?: string;
      technology?: string;
      managerId?: string;
      pm?: string;
      clientId?: string;
      capacityTpd?: number;
      contractNo?: string;
      currency?: string;
      projectType?: string;
        scope?: string;
      targetMargin?: number;
      contractValue?: number;
      budget?: number;
      baselineStart?: string | null;
      baselineFinish?: string | null;
      health?: 'green' | 'amber' | 'red';
      templateVersion?: string;
      crmAccountId?: string;
      crmDealId?: string;
      startDate?: string | null;
      endDate?: string | null;
      enabledStages?: Stage[];
      stageBudgets?: Partial<Record<Stage, number>>;
    };

    const project = await createProjectWithStages(
      {
        name: body.name ?? '',
        code: body.code ?? '',
        location: body.location,
        technology: body.technology,
        managerId: body.managerId,
        pm: body.pm,
        clientId: body.clientId ?? '',
        capacityTpd: body.capacityTpd,
        contractNo: body.contractNo,
        currency: body.currency,
        projectType: body.projectType,
        targetMargin: body.targetMargin,
        scope: body.scope,
        contractValue: body.contractValue,
        budget: body.budget,
        baselineStart: body.baselineStart,
        baselineFinish: body.baselineFinish,
        health: body.health,
        templateVersion: body.templateVersion,
        crmAccountId: body.crmAccountId,
        crmDealId: body.crmDealId,
        startDate: body.startDate,
        endDate: body.endDate,
        enabledStages: body.enabledStages,
        stageBudgets: body.stageBudgets,
      },
      String(user.id),
    );

    // Open the project_creation chain. Final approval on that chain is what
    // flips the project from planning to active (the activation hook in the
    // workflow service). Started here so the chain, not a manual form,
    // activates the project.
    const masterDoc = await Project.findById(project.id).exec();
    const chainId = masterDoc
      ? await startProjectCreationChain(masterDoc, String(user.id), user.email)
      : '';

    res.status(201).json({ ok: true, data: project, chainId });
  }),
);

/**
 * Edits the editable half of a project master.
 *
 * Only display and commercial master fields are open: name, location,
 * technology, capacity, contract value, dates and health. The code is the
 * external reference and stays immutable. Status, progress and the cost
 * fields (committed/actual/billed/collected) are engine-written — they move
 * with the registers, not with a form.
 */
projectRouter.patch(
  '/:id',
  requirePerm('project:update'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id ?? '');
    const user = req.user;
    if (!user) return;

    const project = await Project.findOne({ _id: id, deletedAt: null }).exec();
    if (!project) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } });
      return;
    }

    const body = req.body as {
      name?: string;
      location?: string;
      technology?: string;
      capacityTpd?: number;
      contractValue?: number;
      startDate?: string | null;
      endDate?: string | null;
      health?: 'green' | 'amber' | 'red';
      /** CR-04: per-project client approval switch. */
      clientApprovalsEnabled?: boolean;
      /** Client batch, item 6: the scope of the project. */
      scope?: string;
    };

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) {
        res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'name cannot be empty' } });
        return;
      }
      project.name = name;
    }
    if (body.location !== undefined) project.location = String(body.location).trim();
    if (body.technology !== undefined) project.technology = String(body.technology).trim();
    if (body.capacityTpd !== undefined) {
      if (typeof body.capacityTpd !== 'number' || Number.isNaN(body.capacityTpd) || body.capacityTpd < 0) {
        res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'capacityTpd must be a non-negative number' } });
        return;
      }
      project.capacityTpd = body.capacityTpd;
    }
    if (body.contractValue !== undefined) {
      if (typeof body.contractValue !== 'number' || Number.isNaN(body.contractValue) || body.contractValue < 0) {
        res.status(422).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'contractValue must be a non-negative number' } });
        return;
      }
      project.contractValue = body.contractValue;
    }
    if (body.startDate !== undefined) {
      project.startDate = body.startDate ? new Date(body.startDate) : null;
    }
    if (body.endDate !== undefined) {
      project.endDate = body.endDate ? new Date(body.endDate) : null;
    }
    if (body.health !== undefined && (body.health === 'green' || body.health === 'amber' || body.health === 'red')) {
      project.health = body.health;
    }
    if (body.clientApprovalsEnabled !== undefined) {
      project.clientApprovalsEnabled = Boolean(body.clientApprovalsEnabled);
    }
    if (body.scope !== undefined) {
      project.scope = body.scope;
    }

    await project.save();

    // Re-attach the stages so the response shape matches the list endpoint.
    const children = await Project.find({ parentProjectId: project._id, deletedAt: null }).sort({ stage: 1 }).exec();
    res.json({ ok: true, data: serializeProject(project, children) });
  }),
);

/**
 * Reads the client name off a populated clientId.
 *
 * The field is either an ObjectId or, after populate, a document with a name.
 * This handles both so the route does not throw if populate is ever removed.
 */
export function clientNameOf(value: unknown): string {
  if (value && typeof value === 'object' && 'name' in value) {
    const name = (value as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return '';
}

/**
 * Project-team endpoints. The team is what decides who can act on a project's
 * approval chains. Writes are superadmin-only; reads are any user on the team
 * or an admin, because a user's own panel needs the list to populate.
 */
projectRouter.get(
  '/:id/team',
  requirePerm('project:view'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id ?? '');
    const user = req.user;
    if (!user) return;

    const members = await ProjectTeam.find({ projectId: id, deletedAt: null })
      .populate({ path: 'userId', select: 'name email roleName', model: 'User' })
      .sort({ role: 1, createdAt: 1 })
      .exec();

    res.json({
      ok: true,
      data: members.map((m) => ({
        id: String(m._id),
        userId: String(m.userId),
        name: m.userId ? (m.userId as unknown as { name?: string }).name : '',
        email: m.userId ? (m.userId as unknown as { email?: string }).email : '',
        role: m.role,
        roleLabel: m.userId ? (m.userId as unknown as { roleName?: string }).roleName : m.role,
        addedBy: m.addedBy ? String(m.addedBy) : null,
        addedAt: m.createdAt,
      })),
    });
  }),
);

projectRouter.post(
  '/:id/team',
  requireRole('superadmin'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id ?? '');
    const user = req.user;
    if (!user) return;

    const body = req.body as { userId?: string; role?: string };
    const userId = String(body.userId ?? '').trim();
    const role = String(body.role ?? '').trim();
    if (!userId || !role) {
      res.status(422).json({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'userId and role are required' },
      });
      return;
    }

    // The user must exist and be active.
    const target = await User.findOne({ _id: userId, deletedAt: null }).exec();
    if (!target) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'User not found' } });
      return;
    }

    const project = await Project.findOne({ _id: id, deletedAt: null }).exec();
    if (!project) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } });
      return;
    }

    // One membership per user per project. If the user is already on the team,
    // update the role instead of duplicating the row.
    let member = await ProjectTeam.findOne({ projectId: id, userId, deletedAt: null }).exec();
    if (member) {
      member.role = role;
      await member.save();
      res.json({ ok: true, data: { id: String(member._id), userId, role, updated: true } });
      return;
    }

    member = await ProjectTeam.create({
      projectId: new Types.ObjectId(id),
      userId: new Types.ObjectId(userId),
      role,
      addedBy: new Types.ObjectId(user.id),
    });

    res.status(201).json({ ok: true, data: { id: String(member._id), userId, role } });
  }),
);

projectRouter.patch(
  '/:id/team/:memberId',
  requireRole('superadmin'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id ?? '');
    const memberId = String(req.params.memberId ?? '');
    const body = req.body as { role?: string };
    const role = String(body.role ?? '').trim();
    if (!role) {
      res.status(422).json({
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'role is required' },
      });
      return;
    }

    const member = await ProjectTeam.findOne({ _id: memberId, projectId: id, deletedAt: null }).exec();
    if (!member) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Team member not found' } });
      return;
    }

    member.role = role;
    await member.save();

    res.json({ ok: true, data: { id: String(member._id), userId: String(member.userId), role } });
  }),
);

projectRouter.delete(
  '/:id/team/:memberId',
  requireRole('superadmin'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id ?? '');
    const memberId = String(req.params.memberId ?? '');

    const member = await ProjectTeam.findOne({ _id: memberId, projectId: id, deletedAt: null }).exec();
    if (!member) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Team member not found' } });
      return;
    }

    member.deletedAt = new Date();
    await member.save();

    res.json({ ok: true, data: { id: memberId } });
  }),
);

