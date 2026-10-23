import { Schema, model, type Document, type Types } from 'mongoose';

export type IncidentSeverity = 'near_miss' | 'minor' | 'major' | 'fatal';
export type IncidentStatus =
  | 'reported'
  | 'under_investigation'
  | 'corrective_action_pending'
  | 'closed'
  | 'escalated_regulator';

export interface IIncident extends Document {
  _id: Types.ObjectId;
  incidentNo: string;

  projectId: Types.ObjectId;
  clientId: Types.ObjectId;

  reportedBy: string;
  reportedDate: Date;

  /** Date and time the incident actually occurred. */
  occurredAt: Date;
  location: string;

  severity: IncidentSeverity;

  /** Short description. Full detail in description. */
  headline: string;
  description: string;

  /** Persons involved, with their injury/damage status. */
  personsInvolved: {
    name: string;
    empNo: string;
    injury: string;
    actionTaken: string;
  }[];

  /** Immediate actions taken on site. */
  immediateActions: string;

  rootCause: string;
  correctiveAction: string;
  preventiveAction: string;

  responsiblePerson: string;
  targetDate: Date | null;
  actualClosureDate: Date | null;

  status: IncidentStatus;

  /** Whether this must be reported to the regulator (for major and fatal). */
  regulatoryReportable: boolean;
  reportedToRegulatorAt: Date | null;
  regulatoryRefNo: string;

  closedBy: string;
  closedAt: Date | null;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const incidentPersonSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    empNo: { type: String, default: '', trim: true },
    injury: { type: String, default: '', trim: true },
    actionTaken: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const incidentSchema = new Schema<IIncident>(
  {
    incidentNo: { type: String, required: true, uppercase: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    reportedBy: { type: String, required: true, trim: true },
    reportedDate: { type: Date, required: true, index: true },

    occurredAt: { type: Date, required: true },
    location: { type: String, default: '', trim: true },

    severity: { type: String, enum: ['near_miss', 'minor', 'major', 'fatal'], required: true, index: true },

    headline: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    personsInvolved: { type: [incidentPersonSchema], default: [] },

    immediateActions: { type: String, default: '', trim: true },

    rootCause: { type: String, default: '', trim: true },
    correctiveAction: { type: String, default: '', trim: true },
    preventiveAction: { type: String, default: '', trim: true },

    responsiblePerson: { type: String, default: '', trim: true },
    targetDate: { type: Date, default: null },
    actualClosureDate: { type: Date, default: null },

    status: {
      type: String,
      enum: ['reported', 'under_investigation', 'corrective_action_pending', 'closed', 'escalated_regulator'],
      default: 'reported',
      index: true,
    },

    regulatoryReportable: { type: Boolean, default: false },
    reportedToRegulatorAt: { type: Date, default: null },
    regulatoryRefNo: { type: String, default: '', trim: true },

    closedBy: { type: String, default: '', trim: true },
    closedAt: { type: Date, default: null },

    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'ehs_incidents' },
);

incidentSchema.index({ projectId: 1, severity: 1 });
incidentSchema.index({ projectId: 1, status: 1 });
incidentSchema.index({ incidentNo: 1 }, { unique: true });

export const Incident = model<IIncident>('Incident', incidentSchema);
