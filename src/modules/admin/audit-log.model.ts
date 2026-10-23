import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Audit log. Append-only.
 *
 * Insert only. Never update, never delete. This is the trail that proves who
 * approved what, when, and at what amount.
 *
 * `before` and `after` hold only the fields that changed. Storing a whole
 * document per mutation triples the collection size for no forensic gain.
 */
export interface IAuditLog extends Document {
  _id: Types.ObjectId;

  actorId: Types.ObjectId | null;
  actorEmail: string;
  actorRole: string;

  action: string;
  entity: string;
  entityId: string;

  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;

  ip: string;
  userAgent: string;

  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    actorEmail: { type: String, default: '', index: true },
    actorRole: { type: String, default: '' },

    action: { type: String, required: true, index: true },
    entity: { type: String, required: true, index: true },
    entityId: { type: String, default: '' },

    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },

    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'audit_logs',
  },
);

auditLogSchema.index({ entity: 1, entityId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

export const AuditLog = model<IAuditLog>('AuditLog', auditLogSchema);
