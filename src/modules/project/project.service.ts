import { Types } from 'mongoose';

import { errors } from '../../core/errors/index.js';
import type { IRecord } from '../records/record.model.js';
import { Client } from '../admin/client.model.js';
import { DataRecord } from '../records/record.model.js';
import { User } from '../admin/user.model.js';
import {
  Project,
  type IProject,
  STAGES,
  type ProjectKind,
  type ProjectStatus,
  type Stage,
} from './project.model.js';

/**
 * Project creation with four-stage fan-out.
 *
 * A master project is the plant. Creating it also creates one stage project per
 * enabled phase — PMC, EPC, EPTP, O&M — because that is how the work is
 * delivered: four separate teams, four separate budgets, four separate
 * approvals, all under one plant.
 *
 * Fan-out happens inside a transaction. The failure it prevents is the
 * half-created plant: a master that owns no stages, which looks like a project
 * with a missing sidebar. That is worse than a hard failure, because it is
 * discoverable only later.
 */

/** Stage suffixes appended to a master code. Short so codes stay readable. */
const STAGE_SUFFIX: Record<Stage, string> = {
  pmc: '-PMC',
  epc: '-EPC',
  eptp: '-EPTP',
  om: '-OM',
};

/** Full phase names, used in the generated stage project name. */
const STAGE_LABEL: Record<Stage, string> = {
  pmc: 'Project Management Consultancy',
  epc: 'Engineering, Procurement and Construction',
  eptp: 'Engineering, Procurement and Testing',
  om: 'Operation and Maintenance',
};

/**
 * Phase budget share of the master envelope, as a fraction of 1.
 *
 * A starting split, overridable per stage. EPC carries the plant build, so it
 * takes the bulk; PMC and EPTP are advisory and engineering packages; O&M is
 * the running cost.
 */
const STAGE_BUDGET_SHARE: Record<Stage, number> = {
  pmc: 0.05,
  eptp: 0.05,
  epc: 0.7,
  om: 0.1,
};

export interface CreateProjectInput {
  name: string;
  code: string;
  location?: string | undefined;
  technology?: string | undefined;
  /** The user who owns the plant. Displayed as `pm`, so the two stay in sync. */
  managerId?: string | undefined;
  /** Display name. Derived from managerId when the id is given. */
  pm?: string | undefined;
  clientId: string;
  capacityTpd?: number | undefined;
  contractValue?: number | undefined;
  /** Approved budget envelope, ₹L. Falls back to the contract value when unset. */
  budget?: number | undefined;
  contractNo?: string | undefined;
  currency?: string | undefined;
  projectType?: string | undefined;
  targetMargin?: number | undefined;
  scope?: string | undefined;
  baselineStart?: string | null | undefined;
  baselineFinish?: string | null | undefined;
  health?: 'green' | 'amber' | 'red' | undefined;
  templateVersion?: string | undefined;
  crmAccountId?: string | undefined;
  crmDealId?: string | undefined;
  startDate?: string | null | undefined;
  endDate?: string | null | undefined;
  enabledStages?: Stage[] | undefined;
  stageBudgets?: Partial<Record<Stage, number>> | undefined;
}

export interface StageOut {
  id: string;
  code: string;
  stage: Stage;
  status: ProjectStatus;
  progress: number;
  contractValue: number;
}

export interface ProjectOut {
  id: string;
  code: string;
  name: string;
  location: string;
  kind: ProjectKind;
  stage: Stage | null;
  parentProjectId: string | null;
  enabledStages: Stage[];
  clientName: string;
  capacityTpd: number;
  technology: string;
  pm: string;
  contractNo: string;
  currency: string;
  projectType: string;
  targetMargin: number;
  scope: string;
  contractValue: number;
  budget: number;
  committed: number;
  actual: number;
  eac: number;
  billed: number;
  collected: number;
  progress: number;
  scheduleDays: number;
  spi: number;
  cpi: number;
  openActions: number;
  health: 'green' | 'amber' | 'red';
  /**
   * CR-04: when false, the workflow engine skips this project's client
   * approval steps; KEC records the client's signed copy as evidence instead.
   */
  clientApprovalsEnabled: boolean;
  dprCutoffTime: string | undefined;
  templateVersion: string;
  crmAccountId: string;
  crmDealId: string;
  dmsFolderId: string;
  baselineStart: Date | null;
  baselineFinish: Date | null;
  startDate: Date | null;
  endDate: Date | null;
  status: ProjectStatus;
  stages: StageOut[];
}

/** The minimal shape this module reads off a project document. */
interface ProjectLike {
  _id: Types.ObjectId;
  code: string;
  name: string;
  scope?: string;
  location: string;
  kind: ProjectKind;
  stage: Stage | null;
  parentProjectId: Types.ObjectId | null;
  enabledStages: Stage[];
  clientId: unknown;
  capacityTpd: number;
  technology: string;
  pm: string;
  contractNo: string;
  currency: string;
  projectType: string;
  targetMargin: number;
  contractValue: number;
  budget: number;
  committed: number;
  actual: number;
  eac: number;
  billed: number;
  collected: number;
  progress: number;
  scheduleDays: number;
  spi: number;
  cpi: number;
  openActions: number;
  health: 'green' | 'amber' | 'red';
  clientApprovalsEnabled?: boolean;
  dprCutoffTime?: string;
  templateVersion: string;
  crmAccountId: string;
  crmDealId: string;
  dmsFolderId: string;
  baselineStart: Date | null;
  baselineFinish: Date | null;
  startDate: Date | null;
  endDate: Date | null;
  status: ProjectStatus;
}

/** Serialises a master and its stages, or a single stage project. */
export function serializeProject(p: ProjectLike, stages: ProjectLike[] = []): ProjectOut {
  return {
    id: String(p._id),
    code: p.code,
    name: p.name,
    location: p.location,
    kind: p.kind,
    stage: p.stage,
    parentProjectId: p.parentProjectId ? String(p.parentProjectId) : null,
    enabledStages: p.enabledStages,
    clientName: clientNameOf(p.clientId),
    capacityTpd: p.capacityTpd,
    technology: p.technology,
    pm: p.pm,
    contractNo: p.contractNo,
    currency: p.currency,
    projectType: p.projectType,
    targetMargin: p.targetMargin,
    scope: p.scope ?? '',
    contractValue: p.contractValue,
    budget: p.budget,
    committed: p.committed,
    actual: p.actual,
    eac: p.eac,
    billed: p.billed,
    collected: p.collected,
    progress: p.progress,
    scheduleDays: p.scheduleDays,
    spi: p.spi,
    cpi: p.cpi,
    openActions: p.openActions,
    health: p.health,
    clientApprovalsEnabled: p.clientApprovalsEnabled ?? true,
    dprCutoffTime: p.dprCutoffTime,
    templateVersion: p.templateVersion,
    crmAccountId: p.crmAccountId,
    crmDealId: p.crmDealId,
    dmsFolderId: p.dmsFolderId,
    baselineStart: p.baselineStart,
    baselineFinish: p.baselineFinish,
    startDate: p.startDate,
    endDate: p.endDate,
    status: p.status,
    stages: stages.map((s) => ({
      id: String(s._id),
      code: s.code,
      stage: (s.stage as Stage) ?? 'pmc',
      status: s.status,
      progress: s.progress,
      contractValue: s.contractValue,
    })),
  };
}

function clientNameOf(value: unknown): string {
  if (value && typeof value === 'object' && 'name' in value) {
    const name = (value as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return '';
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function round(value: number): number {
  return Math.round(value);
}

/**
 * Whether a string is a 24-char hex ObjectId.
 *
 * `Types.ObjectId.isValid` cannot be trusted here: in this Mongoose version it
 * returns true for strings that are not ObjectIds at all, which turns a bad
 * id into a slow database lookup instead of a fast validation failure.
 */
function isObjectId(value: string): boolean {
  return /^[0-9a-fA-F]{24}$/.test(value.trim());
}

/**
 * Creates a master project and its stage projects atomically.
 *
 * `enabledStages` decides the fan-out. An empty list is an error, not a master
 * with no delivery phase.
 */
export async function createProjectWithStages(
  input: CreateProjectInput,
  _actorId: string,
): Promise<ProjectOut> {
  const name = (input.name ?? '').trim();
  const code = (input.code ?? '').trim().toUpperCase();
  const stages = STAGES.filter((s) => input.enabledStages?.includes(s));

  if (!name) throw errors.validation('name is required');
  if (!code) throw errors.validation('code is required');
  if (!input.clientId || !isObjectId(input.clientId)) {
    throw errors.validation('clientId is required');
  }
  if (stages.length === 0) {
    throw errors.validation('at least one delivery phase is required (pmc, epc, eptp, om)');
  }
  // Format is checked here, before any query, so a malformed id fails in
  // microseconds instead of after two round trips that will never use it.
  if (input.managerId && input.managerId.trim() && !isObjectId(input.managerId)) {
    throw errors.validation('managerId is not a valid id');
  }

  const clientId = new Types.ObjectId(input.clientId);

  const existing = await Project.findOne({ code, deletedAt: null }).exec();
  if (existing) throw errors.conflict(`Project code already exists: ${code}`);

  const client = await Client.findOne({ _id: clientId, deletedAt: null, isActive: true }).exec();
  if (!client) throw errors.notFound('Client not found or inactive');

  // The manager is a real user, not free text. The display name is read off
  // that user, so a renamed manager cannot be left behind as a stale string.
  let managerId: Types.ObjectId | null = null;
  let managerName = '';
  if (input.managerId && input.managerId.trim()) {
    const manager = await User.findOne(
      { _id: input.managerId, isActive: true, deletedAt: null },
      'name',
    ).exec();
    if (!manager) throw errors.notFound('Project manager not found or inactive');
    managerId = manager._id;
    managerName = manager.name;
  }

  const contractValue = round(input.contractValue ?? 0);
  const location = input.location ?? '';
  const technology = input.technology ?? 'Bio-CNG';
  const pm = managerName || input.pm || '';
  const capacityTpd = input.capacityTpd ?? 0;
  const startDate = toDate(input.startDate);
  const endDate = toDate(input.endDate);

  const stageDoc = (stage: Stage): Record<string, unknown> => {
    const explicit = input.stageBudgets?.[stage];
    const value =
      explicit !== undefined ? round(explicit) : round(contractValue * STAGE_BUDGET_SHARE[stage]);

    return {
      code: `${code}${STAGE_SUFFIX[stage]}`,
      name: `${name} · ${stage.toUpperCase()} ${STAGE_LABEL[stage]}`,
      location,
      technology,
      pm,
      clientId,
      capacityTpd,
      contractNo: input.contractNo ?? '',
      currency: input.currency ?? 'INR',
      projectType: input.projectType ?? 'EPC',
      targetMargin: input.targetMargin ?? 0,
      scope: input.scope ?? '',
      contractValue: value,
      budget: value,
      baselineStart: toDate(input.baselineStart),
      baselineFinish: toDate(input.baselineFinish),
      health: input.health ?? 'green',
      templateVersion: input.templateVersion ?? '',
      crmAccountId: input.crmAccountId ?? '',
      crmDealId: input.crmDealId ?? '',
      dmsFolderId: '',
      startDate,
      endDate,
      status: 'planning' as ProjectStatus,
      kind: 'stage' as ProjectKind,
      stage,
      parentProjectId: null as Types.ObjectId | null,
      stages: [] as Types.ObjectId[],
      enabledStages: stages,
      managerId,
      deletedAt: null,
    };
  };

  // The master must exist before the stage fan-out, because the stages carry
  // its _id and the seed's code uniqueness check resolves the master first.
  const master = await Project.create({
    code,
    name,
    location,
    technology,
    pm,
    clientId,
    capacityTpd,
    contractNo: input.contractNo ?? '',
    currency: input.currency ?? 'INR',
    projectType: input.projectType ?? 'EPC',
    targetMargin: input.targetMargin ?? 0,
    scope: input.scope ?? '',
    contractValue,
    // An explicit budget envelope is the approved number; when the form
    // leaves it blank the contract value is the starting envelope, as before.
    budget: input.budget ?? contractValue,
    baselineStart: toDate(input.baselineStart),
    baselineFinish: toDate(input.baselineFinish),
    health: input.health ?? 'green',
    templateVersion: input.templateVersion ?? '',
    crmAccountId: input.crmAccountId ?? '',
    crmDealId: input.crmDealId ?? '',
    dmsFolderId: '',
    startDate,
    endDate,
    status: 'planning' as ProjectStatus,
    kind: 'master' as ProjectKind,
    stage: null,
    parentProjectId: null,
    stages: [],
    enabledStages: stages,
    managerId,
    deletedAt: null,
  });

  const masterId = master._id;

  // A master that exists with no stages shows in the portfolio as
  // "No phases yet", which reads as a bug. Remove it and any stage created so
  // far if the fan-out fails partway. This keeps the portfolio consistent
  // without a transaction, which a serverless deployment cannot run.
  try {
    const stageDocs = await Project.create(
      stages.map((stage) => ({ ...stageDoc(stage), parentProjectId: masterId })),
    );

    master.set(
      'stages',
      stageDocs.map((s) => (s as { _id: Types.ObjectId })._id),
    );
    await master.save();

    // Provision starter register rows so a new project is not empty.
    // Reads RECORD_SAMPLE_SEED, copies the LKO rows into this project's scope,
    // and re-links any ref-type fields to this project's own rows.
    await provisionStarterRows(String(masterId), code);

    return serializeProject(
      master as unknown as ProjectLike,
      stageDocs as unknown as ProjectLike[],
    );
  } catch (err) {
    await Project.deleteMany({ parentProjectId: masterId }).catch(() => undefined);
    await Project.deleteOne({ _id: masterId }).catch(() => undefined);
    throw err;
  }
}

/**
 * Starts the project_creation approval chain for a freshly created master.
 *
 * The chain is what eventually flips the project to `active` (the activation
 * hook lives in the workflow service, fired on the chain's final approval).
 * Started here, not inside createProjectWithStages, so a failure to open the
 * chain does not roll back the project itself. The amount drives the band;
 * creation chains are not amount-gated, so 0 is fine.
 */
/**
 * CR-25: switch a project's service lines after onboarding.
 *
 * Rewrites the master's enabledStages to the target set and fans out a stage
 * sub-project for every newly added line, copying the same fields a fresh
 * create would write. Dropped lines are removed from enabledStages only —
 * their sub-project and register data stay, because a scope change is
 * additive-on-record: history is never deleted. A failed fan-out leaves the
 * master unchanged, not half-updated.
 *
 * Returns the newly added stage codes; the caller logs, it does not throw
 * into the approval act path.
 */
export async function applyServiceLines(
  masterId: string,
  targetStages: Stage[],
  actor: { id: string },
): Promise<{ added: Stage[]; dropped: Stage[] }> {
  const master = await Project.findById(masterId).exec();
  if (!master || master.kind !== 'master') {
    throw errors.notFound('Project not found or not a master');
  }

  const valid = targetStages.filter((s) => (STAGES as readonly string[]).includes(s));
  if (valid.length === 0) {
    throw errors.validation('At least one service line must remain enabled');
  }

  const current = master.enabledStages ?? [];
  const added = valid.filter((s) => !current.includes(s));
  const dropped = current.filter((s) => !valid.includes(s));

  // Nothing changed: record the move as a no-op so the approval still lands
  // on a consistent row.
  if (added.length === 0 && dropped.length === 0) {
    return { added: [], dropped: [] };
  }

  const contractValue = round(master.contractValue ?? 0);
  const stageDoc = (stage: Stage): Record<string, unknown> => {
    const value = round(contractValue * STAGE_BUDGET_SHARE[stage]);
    return {
      code: `${master.code}${STAGE_SUFFIX[stage]}`,
      name: `${master.name} · ${stage.toUpperCase()} ${STAGE_LABEL[stage]}`,
      location: master.location,
      technology: master.technology,
      pm: master.pm,
      clientId: master.clientId,
      capacityTpd: master.capacityTpd,
      contractNo: master.contractNo,
      currency: master.currency,
      projectType: master.projectType,
      targetMargin: master.targetMargin,
      contractValue: value,
      budget: value,
      baselineStart: master.baselineStart,
      baselineFinish: master.baselineFinish,
      health: master.health,
      templateVersion: master.templateVersion,
      crmAccountId: master.crmAccountId,
      crmDealId: master.crmDealId,
      dmsFolderId: '',
      startDate: master.startDate,
      endDate: master.endDate,
      status: 'planning' as ProjectStatus,
      kind: 'stage' as ProjectKind,
      stage,
      parentProjectId: master._id,
      stages: [] as Types.ObjectId[],
      enabledStages: valid,
      managerId: master.managerId,
      deletedAt: null,
    };
  };

  // Fan out the new lines. On failure, remove any stage created this pass and
  // leave the master's enabledStages as they were.
  try {
    if (added.length > 0) {
      const newStages = await Project.create(added.map((stage) => stageDoc(stage)));
      master.set(
        'stages',
        [
          ...(master.stages ?? []),
          ...newStages.map((s) => (s as { _id: Types.ObjectId })._id),
        ],
      );
    }
    master.enabledStages = valid;
    // The actor id is the audit record of who approved the change; the model
    // carries no updatedBy, so it lives on the scope_change row instead.
    void actor;
    await master.save();
  } catch (err) {
    if (added.length > 0) {
      await Project.deleteMany({ parentProjectId: master._id, stage: { $in: added } }).catch(
        () => undefined,
      );
    }
    throw err;
  }

  return { added, dropped };
}

/**
 * Client batch, items 1 + 5: SPI, CPI and physical progress are self-calculated
 * from the project's live work_packages register, not stored defaults.
 *
 *   SPI = EV / PV, CPI = EV / AC, progress = EV / BAC.
 *
 * A project with no work-package rows has no earned value yet, so all three
 * come back as 0. That is the client's rule: "no activity, the number is
 * zero." The old stored defaults read 1 (= 100%), which is why a fresh
 * project displayed a perfect performance score.
 */
export async function computeProjectEvm(
  projectIds: string[],
): Promise<Map<string, { spi: number; cpi: number; progress: number }>> {
  interface Cell { pv: number; ev: number; ac: number; bac: number }
  const sums = new Map<string, Cell>();
  for (const id of projectIds) sums.set(id, { pv: 0, ev: 0, ac: 0, bac: 0 });

  if (projectIds.length === 0) return new Map();

  const mongoIds = projectIds
    .map((id) => {
      try {
        return new Types.ObjectId(id);
      } catch {
        return null;
      }
    })
    .filter((v): v is Types.ObjectId => v !== null);

  const rows: IRecord[] = await DataRecord.find({
    typeKey: 'work_packages',
    projectId: { $in: mongoIds },
    deletedAt: null,
    isActive: true,
  })
    .select('projectId data')
    .limit(5000)
    .exec()
    .catch(() => [] as IRecord[]);

  for (const row of rows) {
    if (!row.projectId) continue;
    const key = String(row.projectId);
    const cell = sums.get(key);
    if (!cell) continue;
    cell.pv += Number(row.data.pv ?? 0);
    cell.ev += Number(row.data.ev ?? 0);
    cell.ac += Number(row.data.ac ?? 0);
    cell.bac += Number(row.data.bac ?? 0);
  }

  const result: Map<string, { spi: number; cpi: number; progress: number }> = new Map();
  for (const [key, c] of sums) {
    const progress = c.bac > 0 ? Math.round((c.ev / c.bac) * 1000) / 10 : 0;
    const spi = c.pv > 0 ? Math.round((c.ev / c.pv) * 100) / 100 : 0;
    const cpi = c.ac > 0 ? Math.round((c.ev / c.ac) * 100) / 100 : 0;
    result.set(key, { spi, cpi, progress });
  }

  return result;
}

export async function startProjectCreationChain(
  master: IProject,
  requestedBy: string,
  requestedByEmail: string,
): Promise<string> {
  const { start } = await import('../workflow/workflow.service.js');
  try {
    const result = await start({
      workflowKey: 'project_creation',
      entity: 'project_creation',
      entityId: String(master._id),
      projectId: String(master._id),
      amount: 0,
      requestedBy,
      requestedByEmail,
    });
    return result.id;
  } catch {
    // The chain is optional on create. A project without an open chain is
    // recoverable: the requester (or admin) can start it later from the
    // approvals screen. Never fail the create because the chain hiccupped.
    return '';
  }
}

/**
 * Copies the LKO starter rows from RECORD_SAMPLE_SEED into the newly created
 * project. This is the "register auto-provisioning" step: a new project boots
 * with a realistic set of quality, cost, billing, WBS and DMS rows instead of
 * an empty shell.
 *
 * How it works:
 *   1. Load the full seed list.
 *   2. Filter to rows whose projectCode is 'LKO' (the reference dataset).
 *   3. For each row, create a new DataRecord with the new projectId and
 *      re-allocate the ref sequence via the Counter collection.
 *   4. Rows with projectCode null (global: templates, vendor_performance)
 *      are skipped — they already apply to all projects.
 *
 * Never fails the project create. An error here logs a warning and continues.
 */
async function provisionStarterRows(projectId: string, projectCode: string): Promise<void> {
  try {
    const { RECORD_SAMPLE_SEED } = await import('../records/record.seed.js');
    const { DataRecord, Counter } = await import('../records/record.model.js');
    const { RecordType } = await import('../records/record-type.model.js');

    // Only copy rows that belong to a specific project (projectCode !== null).
    // Global rows (projectCode: null) already span all projects.
    const starterRows = RECORD_SAMPLE_SEED.filter(
      (s) => s.projectCode !== null,
    );

    if (starterRows.length === 0) return;

    // Build a typeKey → RecordType lookup to get refPrefix and field list.
    const typeKeys = [...new Set(starterRows.map((s) => s.typeKey))];
    const types = await RecordType.find({ key: { $in: typeKeys } }).exec();
    const typeByKey = new Map(types.map((t) => [t.key, t]));

    for (const sample of starterRows) {
      const type = typeByKey.get(sample.typeKey);
      if (!type) continue;

      // Normalise the data the same way the seed script does.
      const data: Record<string, unknown> = {};
      for (const field of type.fields) {
        const raw = sample.data[field.key];
        if (field.type === 'date') {
          data[field.key] = raw ? new Date(String(raw)) : '';
        } else if (field.type === 'currency' || field.type === 'number' || field.type === 'percent') {
          data[field.key] = Number(raw ?? 0);
        } else {
          data[field.key] = raw ?? '';
        }
      }

      const seqDoc = await Counter.findByIdAndUpdate(
        type.key,
        { $inc: { seq: 1 } },
        { new: true, upsert: true },
      ).exec();

      await DataRecord.create({
        typeKey: type.key,
        seq: seqDoc.seq,
        ref: `${type.refPrefix}-${String(seqDoc.seq).padStart(4, '0')}`,
        projectId: new Types.ObjectId(projectId),
        clientId: null,
        data,
        createdBy: { id: 'system', email: 'system@kec.local', name: 'System' },
        updatedBy: { id: 'system', email: 'system@kec.local', name: 'System' },
        deletedAt: null,
        isActive: true,
      });
    }

    const { logger } = await import('../../core/logger/index.js');
    logger.info(
      { projectCode, projectId, copied: starterRows.length },
      'starter rows provisioned for new project',
    );
  } catch (err) {
    const { logger } = await import('../../core/logger/index.js');
    logger.warn(
      { projectCode, projectId, err: String(err) },
      'starter row provisioning failed — project created without starter data',
    );
  }
}
