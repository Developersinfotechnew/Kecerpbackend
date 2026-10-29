import { DataRecord } from './record.model.js';

/**
 * DCI dashboard (KEC spec, High): the document position across the scope.
 *
 * Counts of Document Control Index rows by status (total, WIP, internal
 * review, client review, approved, IFC, AFC, overdue, superseded), a
 * breakdown by discipline, and the oldest open transmittals so the
 * document controller can chase what has been waiting longest.
 *
 * A view only — nothing here is stored.
 */

export interface DciMis {
  scopeLabel: string;
  total: number;
  byStatus: Array<{ status: string; count: number }>;
  byDiscipline: Array<{ discipline: string; count: number }>;
  overdue: number;
  openTransmittals: number;
  oldestOpenTransmittal: { transmittalNo: string; sentOn: string; daysOpen: number } | null;
}

/** The status values the DCI register carries, in display order. */
const DCI_STATUSES = [
  'WIP',
  'Internal review',
  'In client review',
  'Awaiting review',
  'Issued',
  'Overdue',
  'Approved',
  'IFC',
  'AFC',
  'Returned',
  'Superseded',
  'Withdrawn',
];

export async function computeDciMis(params: {
  projectIds: string[] | null; // null = every project in scope
  scopeLabel: string;
}): Promise<DciMis> {
  const filter: Record<string, unknown> = {
    typeKey: 'dci_documents',
    deletedAt: null,
    isActive: true,
  };
  if (params.projectIds) filter.projectId = { $in: params.projectIds };

  const rows = await DataRecord.find(filter).select('data projectId').exec();

  const statusCounts = new Map<string, number>();
  const disciplineCounts = new Map<string, number>();
  let overdue = 0;
  let openTransmittals = 0;

  for (const row of rows) {
    const data = (row.data ?? {}) as Record<string, unknown>;
    const status = String(data.status ?? '').trim() || 'WIP';
    statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
    if (status === 'Overdue') overdue += 1;

    const discipline = String(data.discipline ?? '').trim() || 'Unassigned';
    disciplineCounts.set(discipline, (disciplineCounts.get(discipline) ?? 0) + 1);

    // An open transmittal is a DCI row in the review pipeline: it has been
    // issued or is still moving through review and has not reached a terminal
    // state.
    if (['Issued', 'In client review', 'Awaiting review', 'Internal review'].includes(status)) {
      openTransmittals += 1;
    }
  }

  // Oldest open transmittal: the earliest issuedOn among open rows.
  let oldest: DciMis['oldestOpenTransmittal'] = null;
  for (const row of rows) {
    const data = (row.data ?? {}) as Record<string, unknown>;
    if (!['Issued', 'In client review', 'Awaiting review'].includes(String(data.status ?? ''))) continue;
    const sent = String(data.issuedOn ?? '').trim();
    if (!sent) continue;
    if (!oldest || sent < oldest.sentOn) {
      const days = Math.max(
        0,
        Math.round((Date.now() - new Date(sent).getTime()) / 86_400_000),
      );
      oldest = {
        transmittalNo: String(data.transmittal ?? data.docNo ?? '—'),
        sentOn: sent,
        daysOpen: days,
      };
    }
  }

  const byStatus = DCI_STATUSES.map((status) => ({
    status,
    count: statusCounts.get(status) ?? 0,
  }));
  const byDiscipline = [...disciplineCounts.entries()]
    .map(([discipline, count]) => ({ discipline, count }))
    .sort((a, b) => b.count - a.count);

  return {
    scopeLabel: params.scopeLabel,
    total: rows.length,
    byStatus,
    byDiscipline,
    overdue,
    openTransmittals,
    oldestOpenTransmittal: oldest,
  };
}
