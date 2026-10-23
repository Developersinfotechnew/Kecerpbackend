import { Schema, model, type Document, type Types } from 'mongoose';

export type IssueStatus = 'draft' | 'issued' | 'returned' | 'cancelled';

export interface IIssueLine {
  spareId: Types.ObjectId;
  spareName: string;
  spareCode: string;
  unit: string;

  requestedQty: number;
  issuedQty: number;
  returnedQty: number;

  rate: number;
  amount: number;
}

export interface IIssue extends Document {
  _id: Types.ObjectId;
  issueNo: string;

  projectId: Types.ObjectId | null;
  clientId: Types.ObjectId | null;

  /** Maintenance job this was issued against, if any. */
  maintenanceJobId: Types.ObjectId | null;

  requestedBy: string;
  issuedBy: string;
  issuedAt: Date | null;

  lines: IIssueLine[];

  totalAmount: number;

  status: IssueStatus;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const issueLineSchema = new Schema<IIssueLine>(
  {
    spareId: { type: Schema.Types.ObjectId, ref: 'Spare', required: true },
    spareName: { type: String, required: true, trim: true },
    spareCode: { type: String, required: true, trim: true },
    unit: { type: String, required: true, trim: true },
    requestedQty: { type: Number, required: true, min: 1 },
    issuedQty: { type: Number, required: true, min: 0 },
    returnedQty: { type: Number, default: 0, min: 0 },
    rate: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const issueSchema = new Schema<IIssue>(
  {
    issueNo: { type: String, required: true, uppercase: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null },

    maintenanceJobId: { type: Schema.Types.ObjectId, ref: 'Maintenance', default: null },

    requestedBy: { type: String, default: '', trim: true },
    issuedBy: { type: String, default: '', trim: true },
    issuedAt: { type: Date, default: null },

    lines: {
      type: [issueLineSchema],
      validate: {
        validator: (v: IIssueLine[]) => v.length > 0,
        message: 'An issue needs at least one line',
      },
    },

    totalAmount: { type: Number, default: 0, min: 0 },

    status: { type: String, enum: ['draft', 'issued', 'returned', 'cancelled'], default: 'draft', index: true },

    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'spare_issues' },
);

issueSchema.index({ projectId: 1, status: 1 });
issueSchema.index({ maintenanceJobId: 1 });
issueSchema.index({ issueNo: 1 }, { unique: true });

export const Issue = model<IIssue>('Issue', issueSchema);
