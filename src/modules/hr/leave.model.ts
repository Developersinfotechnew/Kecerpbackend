import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Leave application.
 *
 * Typed because the approval chain is the product. A leave request walks up
 * the reporting line: reporting manager, then department head, then HR. The
 * current approver is stored, not computed per render, so the pending list is
 * one indexed query.
 *
 * `approvalChain` is the resolved chain at the time of application. It is a
 * snapshot: if the employee is reassigned mid-request, the request still
 * completes with the approvers it started with.
 */

export type LeaveType = 'casual' | 'sick' | 'earned' | 'unpaid' | 'comp_off' | 'maternity' | 'paternity';
export type LeaveStatus =
  | 'draft'
  | 'pending_manager'
  | 'pending_hod'
  | 'pending_hr'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'withdrawn';

export interface ILeaveApprovalStep {
  order: number;
  role: string;

  /** Employee id of the approver resolved at application time. */
  approverId: Types.ObjectId;
  approverName: string;

  action: 'pending' | 'approved' | 'rejected';
  actedAt: Date | null;
  remarks: string;
}

export interface ILeave extends Document {
  _id: Types.ObjectId;
  leaveNo: string;

  employeeId: Types.ObjectId;
  employeeName: string;
  projectId: Types.ObjectId | null;
  clientId: Types.ObjectId | null;

  type: LeaveType;
  fromDate: Date;
  toDate: Date;

  /** Days requested, including half days expressed as 0.5. */
  days: number;

  reason: string;

  /** Contact number to reach the employee while on leave. */
  contactDuringLeave: string;

  /** Who the work is handed to. Required above three days. */
  handoverTo: Types.ObjectId | null;
  handoverNotes: string;

  approvalChain: ILeaveApprovalStep[];

  /** Index into `approvalChain` of the step awaiting action. */
  currentStep: number;

  status: LeaveStatus;

  finalApprovedBy: string;
  finalApprovedAt: Date | null;
  rejectedBy: string;
  rejectedAt: Date | null;
  rejectionReason: string;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const leaveApprovalStepSchema = new Schema<ILeaveApprovalStep>(
  {
    order: { type: Number, required: true, min: 1 },
    role: { type: String, required: true, trim: true },

    approverId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    approverName: { type: String, required: true, trim: true },

    action: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    actedAt: { type: Date, default: null },
    remarks: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const leaveSchema = new Schema<ILeave>(
  {
    leaveNo: { type: String, required: true, uppercase: true, trim: true },

    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    employeeName: { type: String, required: true, trim: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null },

    type: { type: String, enum: ['casual', 'sick', 'earned', 'unpaid', 'comp_off', 'maternity', 'paternity'], required: true, index: true },
    fromDate: { type: Date, required: true, index: true },
    toDate: { type: Date, required: true },

    days: { type: Number, required: true, min: 0.5 },

    reason: { type: String, default: '', trim: true },

    contactDuringLeave: { type: String, default: '', trim: true },

    handoverTo: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    handoverNotes: { type: String, default: '', trim: true },

    approvalChain: { type: [leaveApprovalStepSchema], default: [] },

    currentStep: { type: Number, default: 0, min: 0 },

    status: {
      type: String,
      enum: ['draft', 'pending_manager', 'pending_hod', 'pending_hr', 'approved', 'rejected', 'cancelled', 'withdrawn'],
      default: 'draft',
      index: true,
    },

    finalApprovedBy: { type: String, default: '', trim: true },
    finalApprovedAt: { type: Date, default: null },
    rejectedBy: { type: String, default: '', trim: true },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: '', trim: true },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'leaves',
  },
);

// The pending-approvals inbox: everything awaiting this approver.
leaveSchema.index({ 'approvalChain.approverId': 1, status: 1 });
leaveSchema.index({ employeeId: 1, status: 1 });
leaveSchema.index({ leaveNo: 1 }, { unique: true });

export const Leave = model<ILeave>('Leave', leaveSchema);
