import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Employee master.
 *
 * The single source of truth for who works here. Every attendance row,
 * timesheet, leave application and payslip points at this document by id.
 *
 * `reportingTo` is the manager, and it is what makes the approval hierarchy
 * work: a leave request routes to the employee's reporting manager first, and
 * that manager's own requests route one level up. The chain is walked in the
 * service, not stored, so a reorganisation is one field edit.
 *
 * `category` drives which leave policy and which payroll rules apply. It is
 * stored, not derived from designation, because a site engineer can be either
 * staff or contract depending on how they were engaged.
 */

export type EmployeeCategory = 'staff' | 'contract' | 'consultant';
export type EmployeeStatus = 'active' | 'probation' | 'notice' | 'relieved' | 'terminated';

export interface IEmployee extends Document {
  _id: Types.ObjectId;
  empNo: string;

  firstName: string;
  lastName: string;
  email: string;
  phone: string;

  /** Which project this employee is posted to. Null for head-office staff. */
  projectId: Types.ObjectId | null;
  clientId: Types.ObjectId | null;

  department: string;
  designation: string;

  category: EmployeeCategory;
  status: EmployeeStatus;

  /** Manager. Null only for the CEO, who has nobody above them. */
  reportingTo: Types.ObjectId | null;

  /** The login user this employee maps to, when they have portal access. */
  userId: Types.ObjectId | null;

  dateOfJoining: Date;
  dateOfRelieving: Date | null;

  /** Cost to company, in ₹L per annum. Read by payroll. */
  ctc: number;

  /** Bank details, needed to disburse salary. */
  bankAccountNo: string;
  bankIfsc: string;

  /** Leave balance in days. Recomputed on every leave settlement. */
  leaveBalance: number;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const employeeSchema = new Schema<IEmployee>(
  {
    empNo: { type: String, required: true, uppercase: true, trim: true },

    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, default: '', trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null },

    department: { type: String, default: '', trim: true, index: true },
    designation: { type: String, default: '', trim: true },

    category: {
      type: String,
      enum: ['staff', 'contract', 'consultant'],
      default: 'staff',
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'probation', 'notice', 'relieved', 'terminated'],
      default: 'active',
      index: true,
    },

    reportingTo: { type: Schema.Types.ObjectId, ref: 'Employee', default: null, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    dateOfJoining: { type: Date, required: true },
    dateOfRelieving: { type: Date, default: null },

    ctc: { type: Number, default: 0, min: 0 },

    bankAccountNo: { type: String, default: '', trim: true },
    bankIfsc: { type: String, default: '', trim: true },

    leaveBalance: { type: Number, default: 0, min: 0 },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'employees',
  },
);

employeeSchema.index({ projectId: 1, status: 1 });
employeeSchema.index({ department: 1, status: 1 });
employeeSchema.index({ empNo: 1 }, { unique: true });
employeeSchema.index({ email: 1 }, { unique: true });

export const Employee = model<IEmployee>('Employee', employeeSchema);
