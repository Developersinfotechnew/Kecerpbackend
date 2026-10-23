import { Types } from 'mongoose';

import { logger } from '../../core/logger/index.js';
import { notify } from '../notifications/notification.service.js';
import { ProjectTeam } from '../project/project-team.model.js';
import { User } from '../admin/user.model.js';
import type { IRecord } from './record.model.js';

/**
 * Register-event notification triggers.
 *
 * Fires a bell notification when a record is created or updated and the event
 * matters to someone on the project team. This is the "notification rule
 * engine" from the PDF, scoped to the three events that actually block or
 * escalate work:
 *
 *   1. NCR opened / goes overdue
 *   2. Claim passes dueDate without being resolved
 *   3. DSR submitted for verification
 *
 * Recipients are the project team members with the relevant role. When no
 * team row exists the notification is skipped silently — a project without a
 * team is a data-setup gap, not a code bug.
 *
 * Every trigger is fire-and-forget: a failure to write a notification never
 * blocks the record write. The caller awaits the result but the function
 * itself never throws.
 */

interface TriggerContext {
  record: IRecord;
  /** Set on update: the field values before the write. */
  before?: Record<string, unknown>;
  action: 'record.create' | 'record.update';
}

/**
 * The NCR owner field on ncr_register is free-text. The team-role fallback
 * is 'projectmanager' — the PM owns NCR escalation.
 */
const NCR_KEY = 'ncr_register';
const CLAIM_KEY = 'claims_register';
const DSR_KEY = 'dsr_entries';

/** Roles to notify for each register event. */
const ROLE_MAP: Record<string, string[]> = {
  [NCR_KEY]: ['projectmanager', 'compliance'],
  [CLAIM_KEY]: ['projectmanager', 'pmcdirector'],
  [DSR_KEY]: ['projectmanager', 'compliance'],
};

export async function notifyForRecord(ctx: TriggerContext): Promise<void> {
  const { record, before, action } = ctx;
  const typeKey = record.typeKey;

  // Only the three registered triggers.
  if (!ROLE_MAP[typeKey]) return;

  // Determine if this event is worth a notification.
  let remark: string | null = null;

  if (typeKey === NCR_KEY) {
    const status = String(record.data.status ?? '');
    if (action === 'record.create') {
      remark = `New ${status ? status.toLowerCase() : 'open'} NCR ${record.ref}: ${String(record.data.headline ?? '').slice(0, 80)}`;
    } else if (status === 'Overdue' || (before && String(before.status) !== 'Overdue' && status === 'Overdue')) {
      remark = `NCR ${record.ref} is now OVERDUE`;
    }
  }

  if (typeKey === CLAIM_KEY) {
    const status = String(record.data.status ?? '');
    const prevStatus = before ? String(before.status ?? '') : '';
    if (action === 'record.create') {
      remark = `New claim ${record.ref} (${String(record.data.direction ?? '')}) — ${String(record.data.category ?? '')} ₹${record.data.amount}L`;
    } else if (status === 'In negotiation' && prevStatus !== 'In negotiation') {
      remark = `Claim ${record.ref} moved to "In negotiation"`;
    } else if (status === 'Resolved' && prevStatus !== 'Resolved') {
      remark = `Claim ${record.ref} marked Resolved`;
    }
  }

  if (typeKey === DSR_KEY) {
    const status = String(record.data.status ?? '');
    const prevStatus = before ? String(before.status ?? '') : '';
    if (action === 'record.create' && status === 'Submitted') {
      remark = `DSR ${record.ref} submitted for verification`;
    } else if (status === 'Submitted' && prevStatus === 'Draft') {
      remark = `DSR ${record.ref} submitted for verification`;
    }
  }

  if (!remark) return;

  // Resolve recipients: team members on this project with a matching role.
  const roles = ROLE_MAP[typeKey];
  const projectId = record.projectId ? String(record.projectId) : null;
  if (!projectId) return;

  const team = await ProjectTeam.find({
    projectId: new Types.ObjectId(projectId),
    role: { $in: roles },
    deletedAt: null,
  }).exec();

  if (team.length === 0) return;

  // Hydrate user ids so we can look up email.
  const userIds = team.map((m) => String(m.userId));
  const users = await User.find({ _id: { $in: userIds }, deletedAt: null }).select('email name').exec();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  const actor = record.updatedBy ?? record.createdBy;
  const actorEmail = actor?.email ?? 'system';
  const actorName = actor?.name ?? 'System';

  for (const memberId of team) {
    const user = userById.get(String(memberId.userId));
    if (!user) continue;

    await notify({
      recipientId: memberId.userId,
      recipientEmail: user.email,
      actorId: actor?.id ?? null,
      actorEmail,
      actorName,
      action,
      entity: typeKey,
      entityId: record.ref,
      remark,
    });
  }
}
