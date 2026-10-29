import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * One running approval.
 *
 * Created when a document enters the workflow. A row per step, so the trail
 * shows exactly who acted at each stage and when.
 *
 * The instance is immutable history. A rejected or approved step keeps its
 * record; a document that is sent back for correction spawns a fresh instance
 * rather than rewriting the old one.
 */
export interface IApprovalAction {
  stepOrder: number;
  role: string;

  actorId: Types.ObjectId | null;
  actorEmail: string;
  actorName: string;

  action: 'approved' | 'rejected' | 'returned' | 'resubmitted';
  remark: string;

  at: Date;

  /** CR-02: the device IP a decision was made from. */
  ip?: string;
  /** CR-02: evidence attachment, when the decision carries one. */
  evidence?: { url: string; name: string } | null;

}

export type Priority = 'High' | 'Medium' | 'Low';

export interface IApprovalInstance extends Document {
  _id: Types.ObjectId;

  workflowKey: string;

  /** The document under approval, for example "purchase_requirement". */
  entity: string;
  entityId: string;

  projectId: Types.ObjectId | null;

  /** Document value in rupees. Drives the amount band on each step. */
  amount: number;

  /**
   * Urgency carried from the document onto the chain, so an approver sees
   * which items are urgent without opening the record. Frozen at creation:
   * the value travels with the chain, it is not re-read from the record.
   *
   * Instances created before this field existed have no value; the queue
   * renders those as Medium.
   */
  priority?: Priority;

  status: 'pending' | 'approved' | 'rejected' | 'cancelled';

  /** Total steps in the chain, frozen at creation. */
  totalSteps: number;

  /** Index of the step currently awaiting action, 1-based. */
  currentStep: number;

  actions: IApprovalAction[];

  /**
   * Who the item is waiting on to act.
   *
   * `null` when the chain is normal (an approver role owns the current step).
   * Set to the requester when the item is returned for correction, so the
   * "awaiting you to resubmit" queue and the resubmit gate both read one
   * field. This is what makes a return land with the person who raised it.
   */
  awaitingUser: Types.ObjectId | null;

  requestedBy: Types.ObjectId;
  requestedByEmail: string;

  completedAt: Date | null;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const approvalActionSchema = new Schema<IApprovalAction>(
  {
    stepOrder: { type: Number, required: true, min: 1 },
    role: { type: String, required: true },

    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorEmail: { type: String, default: '' },
    actorName: { type: String, default: '' },

    action: {
      type: String,
      enum: ['approved', 'rejected', 'returned', 'resubmitted'],
      required: true,
    },
    remark: { type: String, default: '' },

    /** CR-02: the device IP a decision was made from, stored on the audit row. */
    ip: { type: String, default: '' },

    /** CR-02: evidence attachment (signed copy, marked-up drawing) per decision. */
    evidence: {
      type: Schema.Types.Mixed,
      default: null,
    },

    at: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

const approvalInstanceSchema = new Schema<IApprovalInstance>(
  {
    workflowKey: { type: String, required: true, index: true },

    entity: { type: String, required: true, index: true },
    entityId: { type: String, required: true, index: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },

    amount: { type: Number, default: 0, min: 0 },

    priority: { type: String, enum: ['High', 'Medium', 'Low'], default: undefined },

    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'cancelled'],
      default: 'pending',
      index: true,
    },

    totalSteps: { type: Number, required: true, min: 1 },
    currentStep: { type: Number, required: true, min: 1 },

    actions: { type: [approvalActionSchema], default: [] },

    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    requestedByEmail: { type: String, default: '' },

    awaitingUser: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },

    completedAt: { type: Date, default: null },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'approval_instances',
  },
);

// The approval queue query: "what is waiting on this role right now".
approvalInstanceSchema.index({ status: 1, workflowKey: 1, currentStep: 1 });

// One pending approval per document. Prevents a double submit from creating
// two chains that both have to be satisfied.
approvalInstanceSchema.index(
  { entity: 1, entityId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);

export const ApprovalInstance = model<IApprovalInstance>(
  'ApprovalInstance',
  approvalInstanceSchema,
);
