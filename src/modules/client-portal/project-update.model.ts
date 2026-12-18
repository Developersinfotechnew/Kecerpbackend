import { Schema, model, type Document } from 'mongoose';

export interface ProjectUpdateDoc extends Document {
  projectId: string;
  clientId: string;
  title: string;
  body: string;
  postedBy: string;
  postedByName: string;
  isPinned?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ProjectUpdateSchema = new Schema<ProjectUpdateDoc>(
  {
    projectId: { type: String, required: true, index: true },
    clientId: { type: String, required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    body: { type: String, required: true, maxlength: 5000 },
    postedBy: { type: String, required: true },
    postedByName: { type: String, required: true },
    isPinned: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'project_updates' },
);

ProjectUpdateSchema.index({ projectId: 1, createdAt: -1 });
ProjectUpdateSchema.index({ clientId: 1, createdAt: -1 });

export const ProjectUpdate = model<ProjectUpdateDoc>('ProjectUpdate', ProjectUpdateSchema);
