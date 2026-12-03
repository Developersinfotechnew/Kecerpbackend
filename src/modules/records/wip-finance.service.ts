import { DataRecord, type IRecord } from './record.model.js';
import { Project, type IProject } from '../project/project.model.js';

/**
 * Project WIP Finance report (client).
 *
 * One read-only roll-up: per project, per discipline —
 *   Budget     the project's approved budget (decided at onboarding;
 *              carried on the project row, not per discipline).
 *   Commitment  the PO value made in the discipline (Raise PO rows past
 *              "Under approval").
 *   Actual      advance payments paid to the vendor + GRN amounts posted by
 *              the store keeper, both read per discipline.
 *   Assigned    Actual + Commitment + the discipline's remaining order plan
 *              (procurement plan lines not yet converted to a PO).
 *
 * Nothing is stored: the figures are computed on read, the same way the
 * procurement department view is. Discipline defaults to "Process" on rows
 * that predate the field.
 */

export interface WipFinanceRow {
  projectLabel: string;
  projectCode: string;
  discipline: string;
  /** Whole rows carry the project figure; discipline rows leave it null. */
  budgetL: number | null;
  commitmentL: number;
  actualL: number;
  /** The plan gap: remaining order plan in this discipline, in lakhs. */
  planL: number;
  assignedL: number;
}

export interface WipFinanceProject {
  projectId: string;
  name: string;
  code: string;
  budgetL: number;
  rows: WipFinanceRow[];
}

export interface WipFinanceReport {
  fyLabel: string;
  scopeLabel: string;
  projects: WipFinanceProject[];
  totals: {
    budgetL: number;
    commitmentL: number;
    actualL: number;
    planL: number;
    assignedL: number;
  };
}

export const WIP_DISCIPLINES = [
  'Process',
  'Civil',
  'Mechanical',
  'Electrical',
  'Instrumentation',
  'Commissioning',
];

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** The Indian FY label for "now": April starts the year. */
export function fyLabel(now = new Date()): string {
  const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return `FY ${y}-${String(y + 1).slice(-2)}`;
}

export async function computeWipFinance(params: {
  projectIds: string[] | null; // null = every project in scope
  scopeLabel: string;
}): Promise<WipFinanceReport> {
  const inScope: Record<string, unknown> = { deletedAt: null };
  if (params.projectIds !== null) {
    inScope._id = params.projectIds.length > 0 ? { $in: params.projectIds } : { $in: ['__none__'] };
  }
  // Master rows only — stage sub-projects would each get a button of their
  // own and double-count their parent's discipline spend, the same reason
  // the MIS roll-up filters on kind here.
  inScope.$or = [{ kind: 'master' }, { kind: { $exists: false } }];
  const projects: IProject[] = await Project.find(inScope).select('name code budget').exec();

  const pids = projects.map((p) => String(p._id));
  // Register rows filed under a stage sub-project (KV-101-EPC) must fold
  // into the master's button — otherwise this masters-only filter drops
  // that spend from the report. Map each stage id to its master id.
  const stages = await Project.find({ parentProjectId: { $in: pids }, deletedAt: null })
    .select('_id parentProjectId')
    .exec();
  const stageOwner = new Map<string, string>();
  for (const s of stages) {
    if (s.parentProjectId) stageOwner.set(String(s._id), String(s.parentProjectId));
  }
  const ownerOf = (pid: unknown): string => stageOwner.get(String(pid)) ?? String(pid);
  const recordsFilter: Record<string, unknown> = {
    deletedAt: null,
    ...(pids.length > 0 ? { projectId: { $in: pids } } : {}),
  };

  const [prs, raisePos, legacyPos, advances, grns, plans] = await Promise.all([
    // Commitment (client): the amount where a PR/PO has been made. A PR is
    // the committed demand from the moment it is raised, up to (and
    // including) its PO-raised stage; the two failure stages are not
    // committed money.
    DataRecord.find({ ...recordsFilter, typeKey: 'purchase_requirements' })
      .select('projectId data.discipline data.value data.stage')
      .exec(),
    DataRecord.find({ ...recordsFilter, typeKey: 'raise_po' })
      .select('projectId data.discipline data.value data.status')
      .exec(),
    DataRecord.find({ ...recordsFilter, typeKey: 'purchase_orders' })
      .select('projectId data.discipline data.value data.status')
      .exec(),
    DataRecord.find({ ...recordsFilter, typeKey: 'advance_payments' })
      .select('projectId data.discipline data.amount data.status')
      .exec(),
    DataRecord.find({ ...recordsFilter, typeKey: 'goods_receipts' })
      .select('projectId data.discipline data.amount data.status')
      .exec(),
    DataRecord.find({ ...recordsFilter, typeKey: 'procurement_plan' })
      .select('projectId data.discipline data.value data.status')
      .exec(),
  ]);

  // Commitment by discipline: PRs that are still demand (their stage has
  // not reached "PO raised" — once converted, the PO itself is the
  // committed money, so the PR stops counting to avoid a double count),
  // plus every decided PO of either register. The two PR failure stages
  // are not committed money.
  const PR_DEMAND_STAGES = [
    'Site requirement',
    'BOQ check',
    'Commercial approval',
    'PM approval',
    'Mgmt approval',
    'RFQ sent',
    'Quotes received',
  ];
  const poByDisc = new Map<string, number>();
  for (const r of prs) {
    const stage = String(r.data?.stage ?? '');
    if (!PR_DEMAND_STAGES.includes(stage)) continue;
    const k = `${ownerOf(r.projectId)}::${discOf(r)}`;
    poByDisc.set(k, (poByDisc.get(k) ?? 0) + num(r.data?.value));
  }
  for (const r of raisePos) {
    // raise_po: a PO that has actually been raised (past the not-yet-made
    // Draft, excluding Returned/Rejected) is committed money. "Waiting for
    // approvals" is the register's own in-flight word for a raised PO.
    const status = String(r.data?.status ?? '');
    if (!['Waiting for approvals', 'Under approval', 'Approved', 'Released', 'Locked', 'Closed'].includes(status)) continue;
    const k = `${ownerOf(r.projectId)}::${discOf(r)}`;
    poByDisc.set(k, (poByDisc.get(k) ?? 0) + num(r.data?.value));
  }
  for (const r of legacyPos) {
    // purchase_orders: any PO once in the works (Draft not made yet).
    const status = String(r.data?.status ?? '');
    if (!['In production', 'Part received', 'On track', 'Delayed', 'Delivered', 'Closed'].includes(status)) continue;
    const k = `${ownerOf(r.projectId)}::${discOf(r)}`;
    poByDisc.set(k, (poByDisc.get(k) ?? 0) + num(r.data?.value));
  }
  const actByDisc = new Map<string, number>();
  for (const r of advances) {
    if (String(r.data?.status ?? '') !== 'Approved') continue;
    const k = `${ownerOf(r.projectId)}::${discOf(r)}`;
    actByDisc.set(k, (actByDisc.get(k) ?? 0) + num(r.data?.amount));
  }
  for (const r of grns) {
    const status = String(r.data?.status ?? '');
    if (!['Accepted', 'Part accepted'].includes(status)) continue;
    const k = `${ownerOf(r.projectId)}::${discOf(r)}`;
    actByDisc.set(k, (actByDisc.get(k) ?? 0) + num(r.data?.amount));
  }
  // The remaining order plan: lines still planned (a planned line that got a
  // PO is now commitment, not plan — no double count).
  const planByDisc = new Map<string, number>();
  for (const r of plans) {
    if (String(r.data?.status ?? '') !== 'Planned') continue;
    const k = `${ownerOf(r.projectId)}::${discOf(r)}`;
    planByDisc.set(k, (planByDisc.get(k) ?? 0) + num(r.data?.value));
  }

  const totals = { budgetL: 0, commitmentL: 0, actualL: 0, planL: 0, assignedL: 0 };
  const reportProjects: WipFinanceProject[] = projects.map((p) => {
    const pid = String(p._id);
    const rows: WipFinanceRow[] = WIP_DISCIPLINES.map((discipline) => {
      const k = `${pid}::${discipline}`;
      const commitmentL = poByDisc.get(k) ?? 0;
      const actualL = actByDisc.get(k) ?? 0;
      const planL = planByDisc.get(k) ?? 0;
      return {
        projectLabel: discipline,
        projectCode: '',
        discipline,
        budgetL: null,
        commitmentL,
        actualL,
        planL,
        assignedL: actualL + commitmentL + planL,
      };
    });
    const budgetL = num(p.budget);
    const c = sum(rows, 'commitmentL');
    const a = sum(rows, 'actualL');
    const pl = sum(rows, 'planL');
    const asg = sum(rows, 'assignedL');
    totals.budgetL += budgetL;
    totals.commitmentL += c;
    totals.actualL += a;
    totals.planL += pl;
    totals.assignedL += asg;
    return {
      projectId: pid,
      name: p.name,
      code: p.code,
      budgetL,
      rows: [
        {
          projectLabel: `${p.name}${p.code ? ` (${p.code})` : ''}`,
          projectCode: p.code,
          discipline: '',
          budgetL,
          commitmentL: c,
          actualL: a,
          planL: pl,
          assignedL: asg,
        },
        ...rows,
      ],
    };
  });

  return { fyLabel: fyLabel(), scopeLabel: params.scopeLabel, projects: reportProjects, totals };
}

function discOf(r: IRecord): string {
  return String(r.data?.discipline ?? '') || 'Process';
}

function sum(rows: WipFinanceRow[], key: 'commitmentL' | 'actualL' | 'planL' | 'assignedL'): number {
  return rows.reduce((s, r) => s + r[key], 0);
}
