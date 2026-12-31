import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { logger } from '../../core/logger/index.js';
import { ApprovalInstance } from './approval-instance.model.js';
import { Workflow, type IWorkflowStep } from './workflow.model.js';
import { applicableSteps, queueFor } from './workflow.service.js';

/**
 * Admin endpoints for the approval chain engine.
 *
 * Read routes are gated on admin:view. Write routes (create, patch, delete)
 * are gated on the superadmin role — the approval matrix is the backbone of
 * who may approve what, so only the superadmin may reconfigure it.
 */

/**
 * The writable shape of a step, validated before it hits the DB. Amounts in
 * rupees; `maxAmount: 0` means no ceiling. `parallel` lets a step require all
 * of a role instead of one.
 */
interface StepInput {
  order: number;
  name: string;
  role: string;
  minAmount: number;
  maxAmount: number;
  parallel: boolean;
}

function parseStep(raw: Record<string, unknown>, idx: number): StepInput {
  const num = (v: unknown, d = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  return {
    order: num(raw.order, idx + 1),
    name: String(raw.name ?? '').trim(),
    role: String(raw.role ?? '').trim(),
    minAmount: num(raw.minAmount, 0),
    maxAmount: num(raw.maxAmount, 0),
    parallel: Boolean(raw.parallel ?? false),
  };
}

function validateSteps(steps: StepInput[]): StepInput[] {
  if (steps.length === 0) throw errors.validation('A chain needs at least one step');
  const seen = new Set<number>();
  for (const s of steps) {
    if (!s.role) throw errors.validation(`Step ${s.order}: role is required`);
    if (!s.name) throw errors.validation(`Step ${s.order}: name is required`);
    if (seen.has(s.order)) throw errors.validation(`Duplicate step order ${s.order}`);
    seen.add(s.order);
  }
  // Re-number in sequence so a reorder does not leave gaps the engine skips.
  return [...steps].sort((a, b) => a.order - b.order).map((s, i) => ({ ...s, order: i + 1 }));
}

/**
 * POST /api/workflow/admin/chains
 *
 * Creates a new approval chain. Body: { key, label, entity, description?, steps }.
 * Gated on superadmin. The key becomes the stable machine id modules trigger
 * against; it is lowercased and must be unique.
 */
export async function createChainController(
  req: Request,
  res: Response,
): Promise<void> {
  const body = req.body as {
    key?: string;
    label?: string;
    entity?: string;
    description?: string;
    steps?: Array<Record<string, unknown>>;
  };

  const key = String(body.key ?? '').trim().toLowerCase();
  const label = String(body.label ?? '').trim();
  const entity = String(body.entity ?? '').trim();
  if (!key || !label || !entity) {
    throw errors.validation('key, label and entity are required');
  }

  const parsed = validateSteps((body.steps ?? []).map((s, i) => parseStep(s, i)));

  const exists = await Workflow.exists({ key }).exec();
  if (exists) throw errors.conflict(`A chain named ${key} already exists`);

  const wf = await Workflow.create({
    key,
    label,
    description: String(body.description ?? ''),
    entity,
    steps: parsed,
    isActive: true,
    customized: true,
  });

  logger.info({ key, actor: req.user?.id }, 'approval chain created');

  res.status(201).json({ ok: true, data: serializeWorkflow(wf) });
}

/**
 * PATCH /api/workflow/admin/chains/:id
 *
 * Rewrites a chain's label, description, entity, and/or steps. Gated on
 * superadmin. Editing marks the chain `customized` so the boot seed stops
 * overwriting it. In-flight instances keep their own copy of the step list,
 * so an edit never rewrites a document already in the queue.
 */
export async function updateChainController(
  req: Request,
  res: Response,
): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id) throw errors.validation('id is required');

  const body = req.body as {
    label?: string;
    description?: string;
    entity?: string;
    steps?: Array<Record<string, unknown>>;
    isActive?: boolean;
  };

  const wf = await Workflow.findOne({ _id: id, deletedAt: null }).exec();
  if (!wf) throw errors.notFound('Chain not found');

  if (body.label !== undefined) wf.label = String(body.label).trim() || wf.label;
  if (body.description !== undefined) wf.description = String(body.description);
  if (body.entity !== undefined) wf.entity = String(body.entity).trim() || wf.entity;
  if (body.isActive !== undefined) wf.isActive = Boolean(body.isActive);

  if (body.steps !== undefined) {
    wf.steps = validateSteps((body.steps as Array<Record<string, unknown>>).map((s, i) => parseStep(s, i)));
  }

  wf.customized = true;
  await wf.save();

  logger.info({ id, actor: req.user?.id }, 'approval chain updated');

  res.json({ ok: true, data: serializeWorkflow(wf) });
}

/**
 * DELETE /api/workflow/admin/chains/:id
 *
 * Soft-deletes a chain. In-flight instances survive — they carry their own
 * snapshot of the steps, so deleting the definition does not orphan the
 * queue. Gated on superadmin.
 */
export async function deleteChainController(
  req: Request,
  res: Response,
): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id) throw errors.validation('id is required');

  const wf = await Workflow.findOne({ _id: id, deletedAt: null }).exec();
  if (!wf) throw errors.notFound('Chain not found');

  wf.deletedAt = new Date();
  wf.isActive = false;
  await wf.save();

  logger.info({ id, actor: req.user?.id }, 'approval chain deleted');

  res.json({ ok: true, data: { id } });
}

/** Pluck the fields the UI needs, hiding Mongoose internals. */
function serializeWorkflow(w: { _id: unknown; key: string; label: string; description: string; entity: string; steps: IWorkflowStep[]; isActive: boolean; customized: boolean }) {
  return {
    id: String(w._id),
    key: w.key,
    label: w.label,
    description: w.description,
    entity: w.entity,
    isActive: w.isActive,
    customized: w.customized,
    totalSteps: w.steps.length,
    steps: w.steps.map((s) => ({
      order: s.order,
      name: s.name,
      role: s.role,
      minAmount: s.minAmount,
      maxAmount: s.maxAmount,
      parallel: s.parallel,
    })),
  };
}

/**
 * GET /api/workflow/admin/chains
 *
 * Returns every active workflow definition with its full step list.
 * This is what the "Approval matrix" page renders.
 */
export async function listChainsController(
  _req: Request,
  res: Response,
): Promise<void> {
  const workflows = await Workflow.find({ isActive: true, deletedAt: null })
    .sort({ label: 1 })
    .exec();

  res.json({
    ok: true,
    data: workflows.map((w) => ({
      id: String(w._id),
      key: w.key,
      label: w.label,
      description: w.description,
      entity: w.entity,
      isActive: w.isActive,
      totalSteps: w.steps.length,
      steps: w.steps.map((s: IWorkflowStep) => ({
        order: s.order,
        name: s.name,
        role: s.role,
        minAmount: s.minAmount,
        maxAmount: s.maxAmount,
        parallel: s.parallel,
      })),
    })),
  });
}

/**
 * GET /api/workflow/admin/instances?status=pending&entity=boq&limit=50
 *
 * Full instance history, filterable by status and entity.
 * Returns the full action trail for each instance so the UI can render
 * who acted at which step and when.
 */
export async function listInstancesController(
  req: Request,
  res: Response,
): Promise<void> {
  const status = String(req.query.status ?? '');
  const entity = String(req.query.entity ?? '');
  const limit = Math.min(Number(req.query.limit ?? 100), 500);
  const offset = Math.max(Number(req.query.offset ?? 0), 0);

  const filter: Record<string, unknown> = { deletedAt: null };
  if (status) filter.status = status;
  if (entity) filter.entity = entity;

  const [instances, total] = await Promise.all([
    ApprovalInstance.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .skip(offset)
      .exec(),
    ApprovalInstance.countDocuments(filter).exec(),
  ]);

  // Build workflow key → { label, steps } lookups once, not per instance.
  const workflows = await Workflow.find({ isActive: true, deletedAt: null })
    .select('key label steps')
    .exec();
  const workflowSteps = new Map(workflows.map((w) => [w.key, w.steps]));
  const workflowLabels = new Map(workflows.map((w) => [w.key, w.label]));

  res.json({
    ok: true,
    data: {
      total,
      limit,
      offset,
      items: instances.map((inst) => {
        const steps = workflowSteps.get(inst.workflowKey) ?? [];
        const applicable = applicableSteps(steps, inst.amount);

        return {
          id: String(inst._id),
          workflowKey: inst.workflowKey,
          workflowLabel: workflowLabels.get(inst.workflowKey) ?? inst.workflowKey,
          entity: inst.entity,
          entityId: inst.entityId,
          projectId: inst.projectId ? String(inst.projectId) : null,
          amount: inst.amount,
          priority: inst.priority ?? null,
          status: inst.status,
          totalSteps: inst.totalSteps,
          currentStep: inst.currentStep,
          requestedBy: String(inst.requestedBy),
          requestedByEmail: inst.requestedByEmail,
          completedAt: inst.completedAt,
          createdAt: inst.createdAt,
          // The full step chain as it applies to this amount.
          chain: applicable.map((s) => ({
            order: s.order,
            name: s.name,
            role: s.role,
          })),
          // What has actually been acted on so far.
          actions: inst.actions.map((a) => ({
            stepOrder: a.stepOrder,
            role: a.role,
            actorEmail: a.actorEmail,
            actorName: a.actorName,
            action: a.action,
            remark: a.remark,
            at: a.at,
          })),
          awaitingUser: inst.awaitingUser ? String(inst.awaitingUser) : null,
        };
      }),
    },
  });
}

/**
 * GET /api/workflow/admin/instances/:id
 *
 * One instance with full detail.
 */
export async function getInstanceController(
  req: Request,
  res: Response,
): Promise<void> {
  const id = String(req.params.id ?? '');
  if (!id) throw errors.validation('id is required');

  const inst = await ApprovalInstance.findOne({ _id: id, deletedAt: null }).exec();
  if (!inst) throw errors.notFound('Approval not found');

  const wf = await Workflow.findOne({ key: inst.workflowKey }).exec();
  const steps = wf ? applicableSteps(wf.steps, inst.amount) : [];

  res.json({
    ok: true,
    data: {
      id: String(inst._id),
      workflowKey: inst.workflowKey,
      workflowLabel: wf?.label ?? inst.workflowKey,
      entity: inst.entity,
      entityId: inst.entityId,
      projectId: inst.projectId ? String(inst.projectId) : null,
      amount: inst.amount,
      priority: inst.priority ?? null,
      status: inst.status,
      totalSteps: inst.totalSteps,
      currentStep: inst.currentStep,
      requestedBy: String(inst.requestedBy),
      requestedByEmail: inst.requestedByEmail,
      completedAt: inst.completedAt,
      createdAt: inst.createdAt,
      chain: steps.map((s) => ({ order: s.order, name: s.name, role: s.role })),
      actions: inst.actions.map((a) => ({
        stepOrder: a.stepOrder,
        role: a.role,
        actorEmail: a.actorEmail,
        actorName: a.actorName,
        action: a.action,
        remark: a.remark,
        at: a.at,
      })),
      awaitingUser: inst.awaitingUser ? String(inst.awaitingUser) : null,
    },
  });
}

/**
 * GET /api/workflow/admin/matrix
 *
 * The exact 13-row matrix from the spec, rendered as a flat list.
 * Each row is a workflow definition with its role chain.
 */
export async function matrixController(
  _req: Request,
  res: Response,
): Promise<void> {
  const workflows = await Workflow.find({ isActive: true, deletedAt: null })
    .sort({ key: 1 })
    .exec();

  const matrix = [
    { transaction: 'Project creation',  key: 'project_creation' },
    { transaction: 'BOQ',               key: 'boq_approval' },
    { transaction: 'PR',                key: 'purchase_requirement' },
    // The desk's Indent / PR chain: commercial review, then the CEO /
    // Director sanction. Any user may raise the indent; only the chain's
    // steps may decide it.
    { transaction: 'Indent / PR',       key: 'boq_indent' },
    { transaction: 'PO',                key: 'po_approval' },
    { transaction: 'Material issue',    key: 'material_issue' },
    { transaction: 'DSR',               key: 'dsr_approval' },
    { transaction: 'Variation',         key: 'variation_approval' },
    { transaction: 'RA / Billing',      key: 'ra_bill' },
    { transaction: 'Commissioning',     key: 'commissioning_approval' },
    { transaction: 'Handover',          key: 'handover_approval' },
    { transaction: 'Closure',           key: 'closure_approval' },
  ];

  const wfMap = new Map(workflows.map((w) => [w.key, w]));

  res.json({
    ok: true,
    data: matrix.map((row) => {
      const wf = wfMap.get(row.key);
      return {
        transaction: row.transaction,
        key: row.key,
        exists: Boolean(wf),
        chain: wf
          ? wf.steps.map((s) => s.role).join('  →  ')
          : 'Not yet defined',
        stepCount: wf?.steps.length ?? 0,
      };
    }),
  });
}
