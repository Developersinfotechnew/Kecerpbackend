import { DataRecord } from './record.model.js';
import { Notification } from '../notifications/notification.model.js';
import { User, type IUser } from '../admin/user.model.js';
import { Project } from '../project/project.model.js';
import { logger } from '../../core/logger/index.js';

/**
 * CR-13: the DPR cut-off and escalation rules.
 *
 * The PM owns one progress report per project per day. Two rules live here:
 *   1. Cut-off. Each project carries dprCutoffTime (default "20:00",
 *      project-local). Past it, a missed day alerts the PM and the PMC
 *      director. Past the next morning (twelve hours later) the same alert
 *      escalates to the CEO / PMO.
 *   2. The checker runs hourly from the server and is idempotent: the alert
 *      carries a deterministic entityId per project-day-tier, so a second
 *      pass on the same day writes nothing.
 *
 * Escalations are in-app notifications only. Email/WhatsApp is the CR-15
 * phase; the notification rows are already there for it to read.
 */

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/** True when a submitted (non-Draft) DPR row exists for the project today. */
async function hasDprToday(projectId: string, today: string): Promise<boolean> {
  const rows = await DataRecord.find({
    typeKey: 'pm_daily_progress',
    projectId,
    deletedAt: null,
    isActive: true,
    'data.date': today,
    'data.status': { $ne: 'Draft' },
  }).select('data.status').limit(1).exec();
  return rows.length > 0;
}

/**
 * One pass of the escalation check. For every active project: submitted
 * today? If not and the cut-off has passed, tier 1 (PM + PMC director).
 * Twelve hours past the cut-off, tier 2 adds the CEO.
 */
export async function checkDprEscalations(): Promise<void> {
  const projects = await Project.find({
    deletedAt: null,
    status: 'active',
  }).exec();
  if (projects.length === 0) return;

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const today = todayKey();

  // Resolve the escalation recipients once, not per project.
  const users = await User.find({ deletedAt: null, isActive: true }).select('roleName name email').exec();
  const pmIds = users.filter((u) => u.roleName === 'projectmanager');
  const dirIds = users.filter((u) => u.roleName === 'pmcdirector');
  const ceoIds = users.filter((u) => u.roleName === 'ceo');

  for (const p of projects) {
    const cutoff = p.dprCutoffTime || '20:00';
    const [hh, mm] = cutoff.split(':');
    const cutoffMinutes = (Number(hh) || 0) * 60 + (Number(mm) || 0);
    if (nowMinutes < cutoffMinutes) continue;

    if (await hasDprToday(String(p._id), today)) continue;

    // Twelve hours after the cut-off the alert crosses into "next morning",
    // which is when the CEO tier joins.
    const tier = nowMinutes >= cutoffMinutes + 720 ? 2 : 1;
    const entityId = `dpr-escalation-${p._id}-${today}-t${tier}`;

    const exists = await Notification.findOne({
      entity: 'pm_daily_progress',
      entityId,
    }).exec();
    if (exists) continue;

    const remark =
      tier === 2
        ? `DPR for ${p.name} was not submitted by the ${cutoff} cut-off; escalated to the CEO / PMO.`
        : `DPR for ${p.name} is past the ${cutoff} cut-off and has not been submitted.`;

    const recipients: IUser[] = tier === 1 ? [...pmIds, ...dirIds] : [...pmIds, ...dirIds, ...ceoIds];
    for (const u of recipients) {
      try {
        await Notification.create({
          userId: u._id,
          actorId: null,
          actorEmail: 'system',
          actorName: 'System',
          action: 'dpr_missed_cutoff',
          entity: 'pm_daily_progress',
          entityId,
          remark,
        });
      } catch (err) {
        logger.warn({ project: String(p._id), user: u.id, err: String(err) }, 'dpr escalation notify failed');
      }
    }
  }
}
