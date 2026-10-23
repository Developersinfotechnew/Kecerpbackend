import { Schema, model, type Document, type Types } from 'mongoose';

export type MaintenanceType = 'preventive' | 'corrective' | 'inspection' | 'breakdown';
export type MaintenanceStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'overdue';

export interface IMaintenance extends Document {
  _id: Types.ObjectId;
  jobNo: string;

  assetId: Types.ObjectId;
  assetName: string;
  assetCode: string;

  projectId: Types.ObjectId | null;
  clientId: Types.ObjectId | null;

  type: MaintenanceType;

  /** The odometer / hour reading that triggered or is expected at this job. */
  readingAtJob: number;

  description: string;

  scheduledDate: Date;
  startedAt: Date | null;
  completedAt: Date | null;

  technicianId: Types.ObjectId | null;
  technicianName: string;

  /** Parts used on this job. */
  partsUsed: { partName: string; quantity: number; cost: number }[];

  /** Labour cost, in ₹L. */
  labourCost: number;
  /** Parts cost, in ₹L. */
  partsCost: number;
  totalCost: number;

  remarks: string;

  /** Odometer reading at job completion — updates the asset's last reading. */
  closingReading: number;

  status: MaintenanceStatus;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const maintenancePartSchema = new Schema(
  { partName: { type: String, required: true, trim: true }, quantity: { type: Number, required: true, min: 1 }, cost: { type: Number, required: true, min: 0 } },
  { _id: false },
);

const maintenanceSchema = new Schema<IMaintenance>(
  {
    jobNo: { type: String, required: true, uppercase: true, trim: true },

    assetId: { type: Schema.Types.ObjectId, ref: 'Asset', required: true, index: true },
    assetName: { type: String, required: true, trim: true },
    assetCode: { type: String, required: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null },

    type: { type: String, enum: ['preventive', 'corrective', 'inspection', 'breakdown'], required: true, index: true },

    readingAtJob: { type: Number, default: 0, min: 0 },

    description: { type: String, default: '', trim: true },

    scheduledDate: { type: Date, required: true, index: true },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },

    technicianId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    technicianName: { type: String, default: '', trim: true },

    partsUsed: { type: [maintenancePartSchema], default: [] },

    labourCost: { type: Number, default: 0, min: 0 },
    partsCost: { type: Number, default: 0, min: 0 },
    totalCost: { type: Number, default: 0, min: 0 },

    remarks: { type: String, default: '', trim: true },

    closingReading: { type: Number, default: 0, min: 0 },

    status: { type: String, enum: ['scheduled', 'in_progress', 'completed', 'cancelled', 'overdue'], default: 'scheduled', index: true },

    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'maintenance_jobs' },
);

maintenanceSchema.index({ assetId: 1, scheduledDate: 1 });
maintenanceSchema.index({ status: 1, scheduledDate: 1 });
maintenanceSchema.index({ jobNo: 1 }, { unique: true });

export const Maintenance = model<IMaintenance>('Maintenance', maintenanceSchema);
