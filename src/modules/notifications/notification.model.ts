import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * One in-app notification for a user.
 *
 * Write-once, read-many. The actor writes it on a decision; the recipient
 * reads it in their bell. No update path except marking read.
 *
 * `entity` + `entityId` is the reference the recipient can deep-link back to
 * the approval that triggered it, so the note is contextual, not a bare
 * string in a void.
 */
export interface INotification extends Document {
  _id: Types.ObjectId;

  /** The user this notification belongs to. */
  userId: Types.ObjectId;

  /** The actor who caused it, e.g. an approver. */
  actorId: Types.ObjectId | null;
  actorEmail: string;
  actorName: string;

  /** A short, human action label: "approved", "rejected", "returned". */
  action: string;

  /** The workflow entity, e.g. "boq_register". */
  entity: string;
  entityId: string;

  /** The approver's note, sent to the requester. */
  remark: string;

  read: boolean;
  readAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    actorEmail: { type: String, default: '' },
    actorName: { type: String, default: '' },

    action: { type: String, default: '' },

    entity: { type: String, default: '' },
    entityId: { type: String, default: '' },

    remark: { type: String, default: '' },

    read: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'notifications',
  },
);

// The bell query: unread count and recent unread per user.
notificationSchema.index({ userId: 1, read: 1, createdAt: -1 });

export const Notification = model<INotification>('Notification', notificationSchema);
