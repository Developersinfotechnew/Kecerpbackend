import { Types } from 'mongoose';

import { DataRecord } from '../records/record.model.js';
import { ApprovalInstance } from '../workflow/approval-instance.model.js';
import { IProject, Project } from './project.model.js';
import { computeProjectEvm } from './project.service.js';

/**
 * Portfolio MIS for leadership (PMO / CEO dashboard).
 *
 * Aggregates one row per project across the whole scope: physical progress,
 * SPI, CPI, open NCRs, open claims, and pending approvals. The result is a
 * roll-up, not a detail list — leadership reads the number, not the register.
 *
 * Counts come from live aggregation, not cached values, so the MIS reflects
 * the current state of every register in scope.
 */

export interface MisProjectRow {
  projectId: string;
  name: string;
  code: string;
  pm: string;
  status: IProject['status'];
  health: IProject['health'];
  progress: number;
  spi: number;
  cpi: number;
  eac: number;
  budget: number;
  openNcrs: number;
  openClaims: number;
  pendingApprovals: number;
  /** CR-08: open items waiting on the client, keyed by client_approvals rows in Pending. */
  pendingClientApprovals: number;
  /** Max ageing in days across this project's pending client approvals; 0 when none. */
  clientApprovalAgeDays: number;
  /** CR-13: DPR compliance for the month to date, 0-100. 100 when nothing is due yet. */
  dprCompliance: number;
  /** Net final account amount in ₹L, 0 when not yet agreed. */
  finalAccount: number;
  /** Number of final account rows in "Agreed" or "Paid" status. */
  closedAccounts: number;
}

export interface MisResult {
  totalProjects: number;
  activeProjects: number;
  delayedProjects: number;
  totalOpenNcrs: number;
  totalOpenClaims: number;
  totalPendingApprovals: number;
  totalPendingClientApprovals: number;
  /** CR-13: share of the month's due DPR days actually submitted, all projects. */
  totalDprCompliance: number;
  orderBook: number;
  totalEac: number;
  totalBudget: number;
  /** Sum of net final amounts across all agreed/paid final accounts. */
  totalFinalAccount: number;
  rows: MisProjectRow[];
}

const NCR_KEY = 'ncr_register';
const CLAIMS_KEY = 'claims_register';
const FINAL_ACCOUNT_KEY = 'final_accounts';
const CLIENT_APPROVAL_KEY = 'client_approvals';

/**
 * Pending client approvals per project, with the oldest submitted-on so the
 * MIS can show ageing. Rows stay Pending until the client records a decision;
 * a closed decision flips the row out of this query.
 */
/**
 * CR-13: DPR compliance per project for the current month.
 *
 * A day is "due" when it is in the past, or is today and the project's
 * cut-off time has passed. A due day is met when a non-Draft DPR row exists
 * for that date. Compliance = met / due, rounded. Projects with no due day
 * yet report 100 rather than 0, so a fresh project is not read as
 * non-compliant.
 */
async function dprCompliance(oids: Types.ObjectId[]): Promise<Map<string, number>> {
  if (oids.length === 0) return new Map();

  const now = new Date();
  // Local calendar, not UTC: data.date is stored as a local yyyy-mm-dd, so a
  // UTC toISOString() would shift the month boundary forward a day on any
  // non-UTC server clock.
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthPrefixLocal =
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  // The cut-off is per project, so read it off the project documents here —
  // this keeps the function self-contained for the MIS parallel block.
  const projDocs = await Project.find({ _id: { $in: oids }, deletedAt: null })
    .select('dprCutoffTime')
    .exec();

  const submitted = await DataRecord.find({
    typeKey: 'pm_daily_progress',
    projectId: { $in: oids },
    deletedAt: null,
    isActive: true,
    'data.status': { $ne: 'Draft' },
    'data.date': { $gte: monthPrefixLocal },
  }).select('projectId data.date').exec();

  const byProject = new Map<string, Set<string>>();
  for (const r of submitted) {
    const pid = String(r.projectId);
    const day = String(r.data?.date ?? '').slice(0, 10);
    if (!day) continue;
    const set = byProject.get(pid) ?? new Set<string>();
    set.add(day);
    byProject.set(pid, set);
  }

  // Due days: each calendar day of the month before today, plus today when
  // its cut-off has passed. Read per project so the configurable time works.
  const out = new Map<string, number>();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const monthPrefix = monthPrefixLocal;

  for (const doc of projDocs) {
    const pid = String(doc._id);
    const cutoff = doc.dprCutoffTime || '20:00';
    const cutoffMinutes = Number(cutoff.slice(0, 2)) * 60 + Number(cutoff.slice(3));
    const todayDue = nowMinutes >= cutoffMinutes;

    const due: string[] = [];
    for (let day = 1; day <= now.getDate(); day++) {
      const key = `${monthPrefix}-${String(day).padStart(2, '0')}`;
      if (day < now.getDate()) due.push(key);
      else if (todayDue) due.push(key);
    }

    if (due.length === 0) {
      out.set(pid, 100);
      continue;
    }
    const met = due.filter((k) => byProject.get(pid)?.has(k)).length;
    out.set(pid, Math.round((met / due.length) * 100));
  }
  return out;
}

async function clientApprovalStats(
  oids: Types.ObjectId[],
): Promise<Map<string, { pending: number; ageDays: number }>> {
  const now = new Date();
  const rows = await DataRecord.find(
    {
      typeKey: CLIENT_APPROVAL_KEY,
      projectId: { $in: oids },
      deletedAt: null,
      isActive: true,
      'data.decision': 'Pending',
    },
  )
    .select('projectId data.submittedOn')
    .exec();

  const byProject = new Map<string, { pending: number; ageDays: number }>();
  for (const r of rows) {
    const pid = String(r.projectId);
    const prev = byProject.get(pid) ?? { pending: 0, ageDays: 0 };
    prev.pending += 1;
    if (typeof r.data?.submittedOn === 'string' || r.data?.submittedOn instanceof Date) {
      const submitted = new Date(r.data.submittedOn);
      if (!Number.isNaN(submitted.getTime())) {
        const days = Math.floor((now.getTime() - submitted.getTime()) / 86_400_000);
        prev.ageDays = Math.max(prev.ageDays, days);
      }
    }
    byProject.set(pid, prev);
  }
  return byProject;
}

async function countByProject(
  typeKey: string,
  projectIds: Types.ObjectId[],
  statusFilter: Record<string, string[]>,
): Promise<Map<string, number>> {
  const open = statusFilter.$in ?? [];
  const notOpen = statusFilter.$nin ?? [];

  const rows = await DataRecord.aggregate(
    [
      {
        $match: {
          typeKey,
          projectId: { $in: projectIds },
          deletedAt: null,
          isActive: true,
          ...(open.length > 0 ? { 'data.status': { $in: open } } : {}),
          ...(notOpen.length > 0 ? { 'data.status': { $nin: notOpen } } : {}),
        },
      },
      { $group: { _id: '$projectId', count: { $sum: 1 } } },
    ],
  ).exec();

  return new Map(rows.map((r) => [String(r._id), r.count as number]));
}

async function approvalCountByProject(projectIds: string[]): Promise<Map<string, number>> {
  const rows = await ApprovalInstance.aggregate(
    [
      {
        $match: {
          projectId: { $in: projectIds.map((id) => new Types.ObjectId(id)) },
          status: 'pending',
          deletedAt: null,
        },
      },
      { $group: { _id: '$projectId', count: { $sum: 1 } } },
    ],
  ).exec();

  return new Map(rows.map((r) => [String(r._id), r.count as number]));
}

export async function computeMis(projectIds: string[]): Promise<MisResult> {
  const oidSet = new Set(
    projectIds.map((id) => {
      try { return new Types.ObjectId(id); } catch { return null; }
    }).filter((v): v is Types.ObjectId => v !== null),
  );
  const oids = [...oidSet];

  if (oids.length === 0) {
    return {
      totalProjects: 0, activeProjects: 0, delayedProjects: 0,
      totalOpenNcrs: 0, totalOpenClaims: 0, totalPendingApprovals: 0, totalPendingClientApprovals: 0, totalDprCompliance: 0,
      orderBook: 0, totalEac: 0, totalBudget: 0, totalFinalAccount: 0,
      rows: [],
    };
  }

  const [projects, ncrMap, claimsMap, approvalsMap, caStats, dprMap, faRows] = await Promise.all([
    // Master rows only — stage sub-projects would inflate the counts and
    // make the RAG donut meaningless.
    Project.find({ _id: { $in: oids }, deletedAt: null, $or: [{ kind: 'master' }, { kind: { $exists: false } }] }).exec(),
    countByProject(NCR_KEY, oids, { $in: ['Open', 'In progress', 'Overdue'] }),
    countByProject(CLAIMS_KEY, oids, { $nin: ['Closed', 'Withdrew', 'Rejected'] }),
    approvalCountByProject(projectIds),
    clientApprovalStats(oids),
    dprCompliance(oids),
    DataRecord.find({
      typeKey: FINAL_ACCOUNT_KEY,
      projectId: { $in: oids },
      deletedAt: null,
      isActive: true,
      'data.status': { $in: ['Agreed', 'Paid'] },
    }).select('data projectId').exec(),
  ]);

  // Client batch, items 1 + 5: SPI / CPI / progress come from the live
  // work_packages EVM, not the stored defaults. No activity = zero.
  const evm = await computeProjectEvm(oids.map((id) => String(id)));

  const faByProject = new Map<string, { total: number; count: number }>();
  for (const fa of faRows) {
    const pid = fa.projectId ? String(fa.projectId) : 'global';
    const net = Number(fa.data.netFinalAmount ?? 0);
    const prev = faByProject.get(pid) ?? { total: 0, count: 0 };
    faByProject.set(pid, { total: prev.total + net, count: prev.count + 1 });
  }

  const totalFinalAccount = [...faByProject.values()].reduce((s, v) => s + v.total, 0);

  const rows: MisProjectRow[] = projects.map((p) => {
    const pid = String(p._id);
    const fa = faByProject.get(pid);
    return {
      projectId: pid,
      name: p.name,
      code: p.code,
      pm: p.pm,
      status: p.status,
      health: p.health,
      progress: evm.get(pid)?.progress ?? 0,
      spi: evm.get(pid)?.spi ?? 0,
      cpi: evm.get(pid)?.cpi ?? 0,
      eac: p.eac,
      budget: p.budget,
      openNcrs: ncrMap.get(pid) ?? 0,
      openClaims: claimsMap.get(pid) ?? 0,
      pendingApprovals: approvalsMap.get(pid) ?? 0,
      pendingClientApprovals: caStats.get(pid)?.pending ?? 0,
      clientApprovalAgeDays: caStats.get(pid)?.ageDays ?? 0,
      dprCompliance: dprMap.get(pid) ?? 100,
      finalAccount: fa?.total ?? 0,
      closedAccounts: fa?.count ?? 0,
    };
  });

  return {
    totalProjects: projects.length,
    activeProjects: projects.filter((p) => p.status === 'active').length,
    delayedProjects: projects.filter((p) => p.status === 'onhold').length,
    totalOpenNcrs: [...ncrMap.values()].reduce((s, n) => s + n, 0),
    totalOpenClaims: [...claimsMap.values()].reduce((s, n) => s + n, 0),
    totalPendingApprovals: [...approvalsMap.values()].reduce((s, n) => s + n, 0),
    totalPendingClientApprovals: [...caStats.values()].reduce((s, v) => s + v.pending, 0),
    totalDprCompliance:
      projects.length > 0
        ? Math.round(
            projects.reduce((sum, p) => sum + (dprMap.get(String(p._id)) ?? 100), 0) /
              projects.length,
          )
        : 0,
    orderBook: projects.reduce((s, p) => s + p.contractValue, 0),
    totalEac: rows.reduce((s, r) => s + r.eac, 0),
    totalBudget: rows.reduce((s, r) => s + r.budget, 0),
    totalFinalAccount,
    rows,
  };
}
