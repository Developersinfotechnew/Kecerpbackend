import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * NCR — Non-Conformance Report.
 *
 * This is a typed model (not a record type) because:
 * 1. NCR status transitions are state-machine governed: Open → Under Review →
 *    Corrective Action Raised → Closed/Rejected. A generic record cannot enforce this.
 * 2. NCR links to a QA/QC inspection, a project and optionally a CAR.
 * 3. NCR has a lifecycle that triggers a workflow approval when it escalates.
 */

export type NCRStatus =
  | 'open'
  | 'under_review'
  | 'corrective_action_raised'
  | 'closed'
  | 'rejected';

export type NCRSeverity = 'minor' | 'major' | 'critical';

export interface INCR extends Document {
  _id: Types.ObjectId;
  ncrNo: string;

  projectId: Types.ObjectId;
  clientId: Types.ObjectId;

  /** Reference to a QA/QC inspection that raised this NCR, if any. */
  inspectionId: Types.ObjectId | null;

  /** Reference to a CAR raised from this NCR, if any. */
  carId: Types.ObjectId | null;

  description: string;
  severity: NCRSeverity;
  raisedBy: string;
  raisedDate: Date;

  rootCause: string;
  correctiveAction: string;
  preventiveAction: string;
  responsiblePerson: string;
  targetDate: Date | null;
  actualClosureDate: Date | null;

  status: NCRStatus;

  rejectedAt: Date | null;
  rejectedReason: string;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const ncrSchema = new Schema<INCR>(
  {
    ncrNo: { type: String, required: true, uppercase: true, trim: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },
    inspectionId: { type: Schema.Types.ObjectId, ref: 'Record', default: null },
    carId: { type: Schema.Types.ObjectId, default: null },
    description: { type: String, required: true, trim: true },
    severity: {
      type: String,
      enum: ['minor', 'major', 'critical'],
      default: 'minor',
      index: true,
    },
    raisedBy: { type: String, required: true, trim: true },
    raisedDate: { type: Date, required: true, index: true },
    rootCause: { type: String, default: '', trim: true },
    correctiveAction: { type: String, default: '', trim: true },
    preventiveAction: { type: String, default: '', trim: true },
    responsiblePerson: { type: String, default: '', trim: true },
    targetDate: { type: Date, default: null },
    actualClosureDate: { type: Date, default: null },
    status: {
      type: String,
      enum: ['open', 'under_review', 'corrective_action_raised', 'closed', 'rejected'],
      default: 'open',
      index: true,
    },
    rejectedAt: { type: Date, default: null },
    rejectedReason: { type: String, default: '', trim: true },
    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'nc_reports',
  },
);

ncrSchema.index({ projectId: 1, status: 1 });
ncrSchema.index({ ncrNo: 1 }, { unique: true });

export const NCR = model<INCR>('NCR', ncrSchema);
