import { Schema, model, type Document, type Types } from 'mongoose';

export type SafetyCheckStatus = 'scheduled' | 'in_progress' | 'completed' | 'overdue' | 'cancelled';

export interface ISafetyCheckItem {
  item: string;
  category: string;
  /** Whether the check was satisfactory. Null means not yet assessed. */
  result: 'ok' | 'not_ok' | 'na' | null;
  remarks: string;
  photoRef: string;
}

export interface ISafetyCheck extends Document {
  _id: Types.ObjectId;
  checkNo: string;

  projectId: Types.ObjectId;
  clientId: Types.ObjectId;

  type: string;
  area: string;

  scheduledDate: Date;
  completedDate: Date | null;

  inspectorId: Types.ObjectId | null;
  inspectorName: string;

  /** Checklist items, each with a result. */
  items: ISafetyCheckItem[];

  /** Number of items marked not_ok. */
  nonConformances: number;

  /** Summary finding text. */
  finding: string;

  status: SafetyCheckStatus;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const safetyCheckItemSchema = new Schema<ISafetyCheckItem>(
  {
    item: { type: String, required: true, trim: true },
    category: { type: String, default: '', trim: true },
    result: { type: String, enum: ['ok', 'not_ok', 'na', null], default: null },
    remarks: { type: String, default: '', trim: true },
    photoRef: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const safetyCheckSchema = new Schema<ISafetyCheck>(
  {
    checkNo: { type: String, required: true, uppercase: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    type: { type: String, required: true, trim: true, index: true },
    area: { type: String, default: '', trim: true },

    scheduledDate: { type: Date, required: true, index: true },
    completedDate: { type: Date, default: null },

    inspectorId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    inspectorName: { type: String, default: '', trim: true },

    items: { type: [safetyCheckItemSchema], default: [] },

    nonConformances: { type: Number, default: 0, min: 0 },

    finding: { type: String, default: '', trim: true },

    status: { type: String, enum: ['scheduled', 'in_progress', 'completed', 'overdue', 'cancelled'], default: 'scheduled', index: true },

    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'safety_checks' },
);

safetyCheckSchema.index({ projectId: 1, type: 1, status: 1 });
safetyCheckSchema.index({ checkNo: 1 }, { unique: true });

export const SafetyCheck = model<ISafetyCheck>('SafetyCheck', safetyCheckSchema);
