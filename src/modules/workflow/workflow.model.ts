import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Workflow definition.
 *
 * One definition per transaction type: a purchase requirement, a material
 * issue above BOQ, an RA bill release. The definition is data, so a new
 * approval chain is an insert, not a deploy.
 *
 * Steps are ordered. Each step names the role that must act and the amount
 * band that decides whether the step applies.
 */
export interface IWorkflowStep {
  order: number;
  name: string;

  /** Role that must act at this step. */
  role: string;

  /**
   * Amount band. A step applies only when the document value falls inside it.
   * `max` of 0 means no upper bound.
   */
  minAmount: number;
  maxAmount: number;

  /**
   * True when several roles may act in parallel and all must approve.
   * False means the roles act in sequence, one after another.
   */
  parallel: boolean;
}

export interface IWorkflow extends Document {
  _id: Types.ObjectId;

  /** Stable machine key, for example "purchase_requirement". */
  key: string;
  label: string;
  description: string;

  entity: string;

  steps: IWorkflowStep[];

  /** True when the document is closed once the last step approves. */
  autoApprove: boolean;

  isActive: boolean;
  deletedAt: Date | null;

  /**
   * True after a superadmin has edited the chain in the UI. The boot-time
   * seed sync skips customized workflows so a manual change survives a
   * restart. A chain that has not been touched stays seed-managed.
   */
  customized: boolean;

  createdAt: Date;
  updatedAt: Date;
}

const workflowStepSchema = new Schema<IWorkflowStep>(
  {
    order: { type: Number, required: true, min: 1 },
    name: { type: String, required: true, trim: true },

    role: { type: String, required: true, index: true },

    minAmount: { type: Number, default: 0, min: 0 },
    maxAmount: { type: Number, default: 0, min: 0 },

    parallel: { type: Boolean, default: false },
  },
  { _id: false },
);

const workflowSchema = new Schema<IWorkflow>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    label: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    entity: { type: String, required: true, index: true },

    steps: {
      type: [workflowStepSchema],
      validate: {
        validator: (v: IWorkflowStep[]) => v.length > 0,
        message: 'A workflow needs at least one step',
      },
    },

    autoApprove: { type: Boolean, default: false },

    isActive: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    customized: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    collection: 'workflows',
  },
);

// The unique index on key comes from `unique: true` on the field itself.
workflowSchema.index({ entity: 1, isActive: 1 });

export const Workflow = model<IWorkflow>('Workflow', workflowSchema);
