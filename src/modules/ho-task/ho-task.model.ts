import { Schema, type Document, type Types } from 'mongoose';

import { sharedConnection } from '../../core/db/shared-connection.js';

/**
 * Head Office Task Assign — shared with the KEC CRM.
 *
 * This model is NOT bound to the ERP's own database. It is bound to the
 * shared connection (`SHARED_MONGO_URI`), the one collection that both the
 * ERP and the CRM read and write. Edit a task in either app and it shows
 * up in the other; the two apps never hold a private copy.
 *
 * Cross-app ownership is keyed by email: `assigneeEmail` and
 * `assignedByEmail` are the stable join key (the same person has a
 * different user ObjectId in each app, but the identity seed keeps the
 * same login email in both). `assigneeId` / `assignedById` stay as local
 * ObjectIds of the app that last wrote the row — informational only.
 */

export type HoTaskStatus = 'open' | 'in_progress' | 'blocked' | 'completed';

export const HO_TASK_STATUSES: readonly HoTaskStatus[] = [
  'open',
  'in_progress',
  'blocked',
  'completed',
];

export const HO_TASK_CATEGORIES = [
  'operations',
  'documentation',
  'reporting',
  'procurement',
  'site-work',
  'other',
] as const;
export type HoTaskCategory = (typeof HO_TASK_CATEGORIES)[number];

export interface IHoTask extends Document {
  _id: Types.ObjectId;
  title: string;
  description: string;

  /** The employee the task is assigned to. */
  assigneeId: Types.ObjectId;
  /** Denormalised name/email/role so the overview table needs no populate. */
  assigneeName: string;
  assigneeEmail: string;
  assigneeRole: string;

  /** The assigner's id — stamped once at create, never overwritten. */
  assignedById: Types.ObjectId;
  assignedByName: string;

  /** The assigner's login email — the cross-app join key. Stamped at
   *   create, never overwritten, the same way as `assignedById`. */
  assignedByEmail: string;

  /** Which kind of work this is. Free-choice kept in the enum above so the
   *   overview can group by it. */
  category: HoTaskCategory;

  /** The assignee's department, chosen by the assigner. Denormalised onto
   *   the row so the completion tracker can roll the task up by department
   *   without a join. Defaults to 'General'. */
  department: string;

  /** The plant / delivery stage this task touches. Null = head-office-only
   *   work. Denormalised name next to the id so the board needs no populate. */
  projectId: Types.ObjectId | null;
  projectName: string;

  /** A reference string the assigner typed: a register ref, a drawing no,
   *   whatever the employee should open while doing the task. */
  linkedRef: string;

  dueDate: Date | null;
  priority: 'low' | 'medium' | 'high';
  status: HoTaskStatus;

  /**
   * The assignee's own progress estimate, 0–100. Management reads it in the
   * board; it never overrides status. 'Completed' status is the close, the
   * progress bar is the run-up to it.
   */
  progress: number;

  /** The employee's latest status note. */
  updateNote: string;
  updatedAtBy: string | null;

  createdAt: Date;
  updatedAt: Date;
}

const hoTaskSchema = new Schema<IHoTask>(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, required: true, trim: true },
    assigneeId: { type: Schema.Types.ObjectId, required: true, index: true },
    assigneeName: { type: String, required: true },
    assigneeEmail: { type: String, required: true, index: true },
    assigneeRole: { type: String, required: true },
    assignedById: { type: Schema.Types.ObjectId, required: true },
    assignedByName: { type: String, required: true },
    assignedByEmail: { type: String, required: true, index: true },
    category: {
      type: String,
      enum: HO_TASK_CATEGORIES,
      required: true,
      default: 'other',
      index: true,
    },
    department: { type: String, required: true, default: 'General', trim: true, index: true },
    projectId: { type: Schema.Types.ObjectId, default: null, index: true },
    projectName: { type: String, default: '' },
    linkedRef: { type: String, default: '', trim: true, maxlength: 120 },
    dueDate: { type: Date, default: null },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high'],
      required: true,
      default: 'medium',
      index: true,
    },
    status: {
      type: String,
      enum: HO_TASK_STATUSES,
      required: true,
      default: 'open',
      index: true,
    },
    progress: { type: Number, required: true, default: 0, min: 0, max: 100 },
    updateNote: { type: String, default: '', trim: true },
    updatedAtBy: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

/** The overview list: active, newest first. */
hoTaskSchema.index({ createdAt: -1 });

export const HoTask = sharedConnection.model<IHoTask>('HoTask', hoTaskSchema);
