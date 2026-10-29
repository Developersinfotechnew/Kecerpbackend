import { DataRecord } from './record.model.js';
import { Project } from '../project/project.model.js';

/**
 * CR-11: prefill the PM daily progress report from the day's site data.
 *
 * The DPR is owned by the PM, but the site numbers come from the site
 * engineer's DSRs. This reads the DSR rows for the day and the project's
 * progress, and returns a data shape the form opens with. The PM confirms or
 * overrides every field — the prefill is a suggestion, not a write.
 *
 * - planned progress: baseline elapsed vs total days, clamped 0-100
 * - material received/consumed: DSR totals for the day, listed
 * - manpower: DSR sum
 * - hindrances: DSR rows with hours lost become rows the PM can complete
 * - client inputs pending: open client_approvals rows for the project
 */
export interface DprPrefill {
  date: string;
  serviceLine: string;
  weather: string;
  physicalProgress: number;
  plannedProgress: number;
  activitiesDone: Array<Record<string, unknown>>;
  planTomorrow: string;
  manpower: number;
  machinery: string;
  materialReceived: string;
  materialConsumed: string;
  hindrances: Array<Record<string, unknown>>;
  clientInputsPending: number;
  safety: string;
  quality: string;
  sitePhotos: unknown;
  visibleToClient: boolean;
  status: string;
}

export async function computeDprPrefill(params: {
  projectId: string;
  date: string;
}): Promise<DprPrefill | null> {
  const { projectId, date } = params;

  const project = await Project.findById(projectId).exec();
  if (!project) return null;

  const dsrs = await DataRecord.find({
    typeKey: 'dsr_entries',
    projectId,
    deletedAt: null,
    'data.date': date,
  }).select('data').exec();

  const manpower = dsrs.reduce((sum, r) => sum + (Number(r.data.manpower) || 0), 0);
  const received = dsrs
    .filter((r) => Number(r.data.received) > 0)
    .map((r) => `${r.data.item || r.data.activity || 'material'}: ${r.data.received}`);
  const consumed = dsrs
    .filter((r) => Number(r.data.consumed) > 0)
    .map((r) => `${r.data.item || r.data.activity || 'material'}: ${r.data.consumed}`);

  const activitiesDone = dsrs.map((r) => ({
    wbsCode: '',
    activity: String(r.data.activity ?? ''),
    qtyDone: Number(r.data.received) || 0,
    unit: '',
    cumulativeQty: '',
    percentComplete: '',
  }));

  const hindrances = dsrs
    .filter((r) => Number(r.data.hoursLost) > 0)
    .map((r) => ({
      issue: String(r.data.reason || r.data.activity || ''),
      hoursLost: Number(r.data.hoursLost) || 0,
      responsibility: 'KEC',
      action: '',
    }));

  const pendingClient = await DataRecord.countDocuments({
    typeKey: 'client_approvals',
    projectId,
    deletedAt: null,
    isActive: true,
    'data.decision': 'Pending',
    'data.status': { $in: ['Open', 'Overdue'] },
  });

  // Planned progress as of today: elapsed fraction of the schedule baseline.
  let plannedProgress = Number(project.progress) || 0;
  const start = project.baselineStart ? new Date(project.baselineStart).getTime() : 0;
  const end = project.baselineFinish ? new Date(project.baselineFinish).getTime() : 0;
  const dayMs = 86_400_000;
  const today = new Date(`${date}T00:00:00Z`).getTime();
  if (start > 0 && end > start) {
    const frac = (today - start) / (end - start);
    plannedProgress = Math.max(0, Math.min(100, Math.round(frac * 100)));
  }

  return {
    date,
    serviceLine: 'EPC',
    weather: 'Normal',
    physicalProgress: Number(project.progress) || 0,
    plannedProgress,
    activitiesDone,
    planTomorrow: '',
    manpower,
    machinery: '',
    materialReceived: received.join('; ') || '',
    materialConsumed: consumed.join('; ') || '',
    hindrances,
    clientInputsPending: pendingClient,
    safety: '',
    quality: '',
    sitePhotos: [],
    visibleToClient: true,
    status: 'Draft',
  };
}
