import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Roles live in the database, not in code.
 *
 * A permission change must not need a deploy. Each role carries the set of
 * permissions it grants, scoped either to every project or to an explicit list.
 */
export interface IRole extends Document {
  _id: Types.ObjectId;
  name: string;
  label: string;
  description: string;

  /** Permissions this role grants. Stored as `module:action` strings. */
  permissions: string[];

  /** True when the role reaches every project without an explicit list. */
  projectScopeAll: boolean;

  /** Max amount this role may approve, in rupees. 0 means cannot approve. */
  approvalLimit: number;

  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const roleSchema = new Schema<IRole>(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    label: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    permissions: {
      type: [String],
      default: [],
      validate: {
        validator: (v: string[]) => v.every((p) => /^[a-z][a-z0-9]*:[a-z]+$/.test(p)),
        message: 'Permission must look like "module:action"',
      },
    },

    projectScopeAll: { type: Boolean, default: false },

    approvalLimit: { type: Number, default: 0, min: 0 },

    // System roles cannot be deleted, only edited. Prevents locking everyone out.
    isSystem: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    collection: 'roles',
  },
);

export const Role = model<IRole>('Role', roleSchema);
