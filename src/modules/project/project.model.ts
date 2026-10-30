import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Project. The spine of every suite.
 *
 * An asset belongs to a project, a work order to an asset, a bill to a
 * milestone on a project. Scope checks filter on it.
 *
 * The financial fields hold the project's cost envelope in lakhs. They are
 * stored, not derived, because the portfolio and dashboard screens render them
 * per project across five plants, and recomputing each render would make those
 * pages slow. The costing module owns writing them; the reads here are plain
 * selects.
 *
 * Amounts are stored as whole numbers in lakhs to match the Indian ERP
 * reporting convention the client already uses. A field named `contractValue`
 * therefore holds 1840, which reads as ₹1840 L.
 *
 * Two kinds of project.
 *
 * `master` is the plant itself: Kanpur 150 TPD. It owns the commercial
 * envelope and the client relationship.
 *
 * `stage` is one delivery phase of that plant — PMC, EPC, EPTP or O&M. A
 * stage project is created with the master, points at it, and is scoped to the
 * roles of the stage team. Financials on a stage project are the phase
 * budget, so five plants never share one pool of money.
 *
 * Stages are children in Mongo terms, not in schema terms: the parent carries
 * `stages` (the ids it owns) and each stage carries `parentProjectId`. Both
 * directions exist so a query can ask "what does this master own" and "whose
 * is this" without an extra lookup.
 */

/** The four delivery phases a master project can fan out into. */
export const STAGES = ['pmc', 'epc', 'eptp', 'om'] as const;
export type Stage = (typeof STAGES)[number];

export interface StageProgress {
  code: string;
  stage: Stage;
  status: ProjectStatus;
  progress: number;
  contractValue: number;
}

export type ProjectStatus = 'planning' | 'active' | 'onhold' | 'completed' | 'closed';
export type ProjectKind = 'master' | 'stage';

export interface IProject extends Document {
  _id: Types.ObjectId;
  code: string;
  name: string;
  location: string;

  /** Whether this is the plant itself or one delivery phase of it. */
  kind: ProjectKind;

  /** Which phase this is. Meaningful only when `kind` is `stage`. */
  stage: Stage | null;

  /** The master this stage belongs to. Null for a master. */
  parentProjectId: Types.ObjectId | null;

  /** Stage projects this master created. Empty for a stage project. */
  stages: Types.ObjectId[];

  /** Which phases the client actually bought. Controls fan-out. */
  enabledStages: Stage[];

  clientId: Types.ObjectId;

  /** Plant capacity in tonnes per day. Used by O&M KPI denominators. */
  capacityTpd: number;

  /** Technology line, for example "Bio-CNG". */
  technology: string;

  /** Assigned project manager. Display name, not an id, so a renamed user does not blank a portfolio cell. */
  pm: string;

  /** Award reference from the contract. Mandatory per PDF section 5. */
  contractNo: string;

  /** Project currency. PDF section 5, Commercial group, mandatory. */
  currency: string;

  /** EPC / CBG / Plant / other. PDF section 5, Project group, mandatory. */
  projectType: string;

  /**
   * Client batch (item 6): the scope of the project in the client's words.
   * Captured at creation so a planner reading the master knows exactly what
   * was bought without opening the contract. Empty until set.
   */
  scope: string;

  /** Contract value, in lakhs. */
  contractValue: number;

  /** Target margin as a percent, conditional per PDF section 5. */
  targetMargin: number;

  /** Approved budget, in lakhs. */
  budget: number;

  /** Committed spend through purchase orders, in lakhs. */
  committed: number;

  /** Booked actual cost, in lakhs. */
  actual: number;

  /** Estimate at completion, in lakhs. */
  eac: number;

  /** Invoiced amount, in lakhs. */
  billed: number;

  /** Cash collected against bills, in lakhs. */
  collected: number;

  /** Physical completion, 0 to 100. */
  progress: number;

  /** Schedule variance, a signed number of days against baseline. Positive means late. */
  scheduleDays: number;

  /** Schedule performance index. Below 1 means behind on schedule. */
  spi: number;

  /** Cost performance index. Below 1 means over budget. */
  cpi: number;

  startDate: Date | null;
  endDate: Date | null;

  /** Schedule baseline, separate from contract dates. PDF section 5, Schedule group. */
  baselineStart: Date | null;
  baselineFinish: Date | null;

  /**
   * Overall project health: green, amber or red. PDF section 5, Control group.
   * Stored, not derived, because a PM overrides the computed RAG when they know
   * something the numbers do not.
   */
  health: 'green' | 'amber' | 'red';

  /** EPC template version applied at creation. PDF section 5, Control group. */
  templateVersion: string;

  /** Zoho CRM account reference. PDF section 19 integration framework. */
  crmAccountId: string;

  /** Zoho CRM deal/order reference. The commercial origin. */
  crmDealId: string;

  /** WorkDrive folder id created for this project. PDF section 4.2 step 8. */
  dmsFolderId: string;

  /** Open action items counted from the action tracker. Cached on the project. */
  openActions: number;

  /**
   * CR-04: whether this project uses the two-way client approval portal.
   * When true, the client step in an approval flow routes to a client role.
   * When false, KEC uploads the client's signed copy / email as evidence
   * instead, and the client roles' steps are skipped. Defaults to true so a
   * new project behaves as a portal client until told otherwise.
   */
  clientApprovalsEnabled: boolean;

  /**
   * CR-13: the daily time by which the PM must submit the day's progress
   * report. Format "HH:MM" in project-local time; the escalation checker
   * alerts past it. Configurable per project, default 8:00 PM.
   */
  dprCutoffTime: string;

  status: ProjectStatus;

  managerId: Types.ObjectId | null;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const projectSchema = new Schema<IProject>(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    name: { type: String, required: true, trim: true },
    location: { type: String, default: '', trim: true },

    kind: {
      type: String,
      enum: ['master', 'stage'],
      default: 'master',
      index: true,
    },

    stage: {
      type: String,
      enum: [...STAGES, null],
      default: null,
      index: true,
    },

    parentProjectId: {
      type: Schema.Types.ObjectId,
      ref: 'Project',
      default: null,
      index: true,
    },

    stages: {
      type: [Schema.Types.ObjectId],
      ref: 'Project',
      default: [],
    },

    enabledStages: {
      type: [String],
      enum: STAGES,
      default: [],
    },

    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    capacityTpd: { type: Number, default: 0, min: 0 },
    technology: { type: String, default: 'Bio-CNG', trim: true },
    pm: { type: String, default: '', trim: true },

    scope: { type: String, default: '' },
    contractValue: { type: Number, default: 0, min: 0 },
    targetMargin: { type: Number, default: 0, min: 0, max: 100 },
    contractNo: { type: String, default: '', trim: true },
    currency: { type: String, default: 'INR', trim: true },
    projectType: { type: String, default: 'EPC', trim: true },
    budget: { type: Number, default: 0, min: 0 },
    committed: { type: Number, default: 0, min: 0 },
    actual: { type: Number, default: 0, min: 0 },
    eac: { type: Number, default: 0, min: 0 },
    billed: { type: Number, default: 0, min: 0 },
    collected: { type: Number, default: 0, min: 0 },

    progress: { type: Number, default: 0, min: 0, max: 100 },
    scheduleDays: { type: Number, default: 0 },
    spi: { type: Number, default: 1 },
    cpi: { type: Number, default: 1 },
    openActions: { type: Number, default: 0, min: 0 },

    status: {
      type: String,
      enum: ['planning', 'active', 'onhold', 'completed', 'closed'],
      default: 'planning',
      index: true,
    },

    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null },
    baselineStart: { type: Date, default: null },
    baselineFinish: { type: Date, default: null },

    health: { type: String, enum: ['green', 'amber', 'red'], default: 'green' },
    templateVersion: { type: String, default: '', trim: true },
    crmAccountId: { type: String, default: '', trim: true },
    crmDealId: { type: String, default: '', trim: true },
    dmsFolderId: { type: String, default: '', trim: true },

    clientApprovalsEnabled: { type: Boolean, default: true },

    dprCutoffTime: { type: String, default: '20:00' },

    managerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'projects',
  },
);

// The unique index on code comes from `unique: true` on the field itself.
projectSchema.index({ clientId: 1, deletedAt: 1 });

// The fan-out read: "the stage projects of this master".
projectSchema.index({ parentProjectId: 1, stage: 1, deletedAt: 1 });

export const Project = model<IProject>('Project', projectSchema);
