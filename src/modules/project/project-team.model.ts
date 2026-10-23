import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Project team membership.
 *
 * One row per (project, user) pair. A user can be on many projects, and a
 * project can have many members — the cross-reference lives here, not on
 * the user. The role is the user's role **on this project only**; a user
 * may be procurement on Jaipur but PM on Kanpur.
 *
 * This is the gate for the approval queue: an instance is visible to a user
 * only if that user is on the project's team with the step's role. Without
 * this, any commercial-finance user in the company sees every commercial
 * approval in every plant — wrong.
 */
export interface IProjectTeamMember extends Document {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  userId: Types.ObjectId;
  /** The user's role on this project, e.g. 'procurement' or 'projectmanager'. */
  role: string;
  addedBy: Types.ObjectId;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const projectTeamSchema = new Schema<IProjectTeamMember>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: { type: String, required: true, trim: true, index: true },
    addedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'project_team',
  },
);

// A user can appear on a project at most once.
projectTeamSchema.index({ projectId: 1, userId: 1, role: 1 }, { unique: true });
// A user's projects: "all projects this user is on".
projectTeamSchema.index({ userId: 1, deletedAt: 1 });

export const ProjectTeam = model<IProjectTeamMember>('ProjectTeam', projectTeamSchema);
