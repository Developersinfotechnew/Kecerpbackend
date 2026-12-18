import { Schema, model, type Document } from 'mongoose';

export interface SiteGalleryDoc extends Document {
  projectId: string;
  clientId: string;
  date: string;
  caption: string;
  imageUrl: string;
  thumbnailUrl?: string;
  uploadedBy: string;
  uploadedByName: string;
  createdAt: Date;
}

const SiteGallerySchema = new Schema<SiteGalleryDoc>(
  {
    projectId: { type: String, required: true, index: true },
    clientId: { type: String, required: true, index: true },
    date: { type: String, required: true },
    caption: { type: String, required: true, trim: true, maxlength: 300 },
    imageUrl: { type: String, required: true },
    thumbnailUrl: { type: String },
    uploadedBy: { type: String, required: true },
    uploadedByName: { type: String, required: true },
  },
  { timestamps: true, collection: 'site_gallery' },
);

SiteGallerySchema.index({ projectId: 1, date: -1 });
SiteGallerySchema.index({ clientId: 1, date: -1 });

export const SiteGallery = model<SiteGalleryDoc>('SiteGallery', SiteGallerySchema);
