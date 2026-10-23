import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * User.
 *
 * The role reference and the permission set are both stored here at write time.
 * A permission change on the role does not silently change what an existing
 * user can do until they re-authenticate, which is deliberate: it prevents a
 * half-applied role edit from locking a live session out mid-request.
 */
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type ModuleAccessLevel = 'view' | 'add' | 'edit' | 'full';

export interface IUser extends Document {
  _id: Types.ObjectId;
  email: string;
  name: string;
  passwordHash: string;

  roleId: Types.ObjectId;
  roleName: string;

  /** Denormalised copy of the role permissions at last login. */
  permissions: string[];

  projectScopeAll: boolean;
  projectIds: Types.ObjectId[];

  clientIds: Types.ObjectId[];

  phone: string;
  isActive: boolean;

  /**
   * New users default to 'pending'. Login is blocked until an admin with
   * 'admin:approve' sets this to 'approved'. Rejected users are inactive
   * but can be re-approved.
   */
  approvalStatus: ApprovalStatus;
  approvalBy: Types.ObjectId | null;
  approvalAt: Date | null;
  rejectionReason: string;

  /**
   * Per-user module access overrides keyed by module code from NAV_SEED.
   * 'view' grants read-only. 'add' adds create. 'edit' adds create+update. 'full' adds approve.
   * These are additive grants on top of the role's permissions for that
   * module. They never reduce access the role already gives.
   */
  moduleAccess: Record<string, ModuleAccessLevel>;

  /**
   * Per-user service scope override. When set, the nav controller uses this
   * list instead of the union of the user's clients' availed services.
   * An empty array means "use the client's services" (the default behaviour).
   * A non-empty array is an explicit allow-list: the user sees only these suites.
   */
  services: string[];

  // Login hardening.
  failedLoginCount: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Expands a moduleAccess entry into the permission strings it grants.
 * 'view' → {module}:view
 * 'add'  → {module}:view + :create
 * 'edit' → {module}:view + :create + :update
 * 'full' → {module}:view + :create + :update + :approve
 */
export function moduleAccessPermissions(
  level: ModuleAccessLevel,
  module: string,
): string[] {
  const perms: string[] = [`${module}:view`];
  if (level === 'add' || level === 'edit' || level === 'full') {
    perms.push(`${module}:create`);
  }
  if (level === 'edit' || level === 'full') {
    perms.push(`${module}:update`);
  }
  if (level === 'full') {
    perms.push(`${module}:approve`);
  }
  return perms;
}

const userSchema = new Schema<IUser>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },

    // Never select this by default. Code that wants it must ask for it.
    passwordHash: { type: String, required: true, select: false },

    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true, index: true },
    roleName: { type: String, required: true, index: true },

    permissions: { type: [String], default: [] },

    projectScopeAll: { type: Boolean, default: false },
    projectIds: { type: [Schema.Types.ObjectId], ref: 'Project', default: [] },

    clientIds: { type: [Schema.Types.ObjectId], ref: 'Client', default: [] },

    phone: { type: String, default: '', trim: true },
    isActive: { type: Boolean, default: true },

    approvalStatus: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    approvalBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvalAt: { type: Date, default: null },
    rejectionReason: { type: String, default: '', trim: true },

    moduleAccess: {
      type: Schema.Types.Mixed,
      default: {},
    },

    services: { type: [String], default: [] },

    failedLoginCount: { type: Number, default: 0, min: 0 },
    lockedUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'users',
  },
);

userSchema.index({ deletedAt: 1, isActive: 1 });

export const User = model<IUser>('User', userSchema);
