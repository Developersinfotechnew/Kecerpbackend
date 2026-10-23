import { Types } from 'mongoose';

import { DataRecord } from '../records/record.model.js';
import { ApprovalInstance } from '../workflow/approval-instance.model.js';
import { IProject, Project } from './project.model.js';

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
      totalOpenNcrs: 0, totalOpenClaims: 0, totalPendingApprovals: 0,
      orderBook: 0, totalEac: 0, totalBudget: 0, totalFinalAccount: 0,
      rows: [],
    };
  }

  const [projects, ncrMap, claimsMap, approvalsMap, faRows] = await Promise.all([
    // Master rows only — stage sub-projects would inflate the counts and
    // make the RAG donut meaningless.
    Project.find({ _id: { $in: oids }, deletedAt: null, $or: [{ kind: 'master' }, { kind: { $exists: false } }] }).exec(),
    countByProject(NCR_KEY, oids, { $in: ['Open', 'In progress', 'Overdue'] }),
    countByProject(CLAIMS_KEY, oids, { $nin: ['Closed', 'Withdrew', 'Rejected'] }),
    approvalCountByProject(projectIds),
    DataRecord.find({
      typeKey: FINAL_ACCOUNT_KEY,
      projectId: { $in: oids },
      deletedAt: null,
      isActive: true,
      'data.status': { $in: ['Agreed', 'Paid'] },
    }).select('data projectId').exec(),
  ]);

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
      progress: p.progress,
      spi: p.spi,
      cpi: p.cpi,
      eac: p.eac,
      budget: p.budget,
      openNcrs: ncrMap.get(pid) ?? 0,
      openClaims: claimsMap.get(pid) ?? 0,
      pendingApprovals: approvalsMap.get(pid) ?? 0,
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
    orderBook: projects.reduce((s, p) => s + p.contractValue, 0),
    totalEac: rows.reduce((s, r) => s + r.eac, 0),
    totalBudget: rows.reduce((s, r) => s + r.budget, 0),
    totalFinalAccount,
    rows,
  };
}
