import { Types } from 'mongoose';

import { logger } from '../../core/logger/index.js';
import { Notification, type INotification } from './notification.model.js';
import { User } from '../admin/user.model.js';

export interface NotifyInput {
  /** The user to notify. */
  recipientId: Types.ObjectId | string;
  recipientEmail: string;
  actorId?: string | null;
  actorEmail: string;
  actorName: string;
  action: string;
  entity: string;
  entityId: string;
  remark: string;
}

/**
 * Writes a notification for one recipient. Never throws into the caller:
 * an approval decision must not fail because the notification could not be
 * written. It logs and returns the created doc or null.
 */
export async function notify(input: NotifyInput): Promise<INotification | null> {
  try {
    const doc = await Notification.create({
      userId: new Types.ObjectId(input.recipientId),
      actorId: input.actorId ? new Types.ObjectId(input.actorId) : null,
      actorEmail: input.actorEmail,
      actorName: input.actorName,
      action: input.action,
      entity: input.entity,
      entityId: input.entityId,
      remark: input.remark,
    });
    return doc;
  } catch (err) {
    logger.warn({ err: String(err), recipient: input.recipientId }, 'failed to write notification');
    return null;
  }
}

/**
 * The recipient's bell. Unread count plus the most recent notifications, newest
 * first. The count drives the red dot; the list drives the dropdown.
 */
export async function bell(
  userId: string,
  limit = 20,
): Promise<{
  unreadCount: number;
  items: Array<{
    id: string;
    actorName: string;
    actorEmail: string;
    action: string;
    entity: string;
    entityId: string;
    remark: string;
    read: boolean;
    createdAt: Date;
  }>;
}> {
  const user = await User.findOne({ _id: userId, deletedAt: null }).exec();
  if (!user) {
    return { unreadCount: 0, items: [] };
  }

  const [unreadCount, docs] = await Promise.all([
    Notification.countDocuments({ userId: user._id, read: false }).exec(),
    Notification.find({ userId: user._id })
      .sort({ read: 1, createdAt: -1 })
      .limit(limit)
      .exec(),
  ]);

  return {
    unreadCount,
    items: docs.map((n) => ({
      id: String(n._id),
      actorName: n.actorName,
      actorEmail: n.actorEmail,
      action: n.action,
      entity: n.entity,
      entityId: n.entityId,
      remark: n.remark,
      read: n.read,
      createdAt: n.createdAt,
    })),
  };
}

/** Marks every one of a user's notifications read. */
export async function markAllRead(userId: string): Promise<number> {
  const user = await User.findOne({ _id: userId, deletedAt: null }).exec();
  if (!user) return 0;

  const res = await Notification.updateMany(
    { userId: user._id, read: false },
    { $set: { read: true, readAt: new Date() } },
  ).exec();

  return res.modifiedCount;
}
