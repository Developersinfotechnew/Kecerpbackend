import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Navigation catalogue.
 *
 * The sidebar is data, not code. A new module appears in the UI by inserting a
 * document here, not by editing a React file and redeploying.
 *
 * Each entry belongs to a suite. A client that did not avail a suite never sees
 * its entries, because the query filters on the client's service list.
 */
export interface INavEntry extends Document {
  _id: Types.ObjectId;

  suite: 'backoffice' | 'client' | 'epc' | 'pmc' | 'eptp' | 'om' | 'shared';
  group: string;

  /** Route path under the dashboard, for example "/pmc/registers". */
  path: string;

  label: string;
  icon: string;
  description: string;

  /** Permission required to see this entry at all. */
  requiredPermission: string;

  /** Modules whose pages this entry gates, if any. */
  modules: string[];

  sortOrder: number;
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

const navEntrySchema = new Schema<INavEntry>(
  {
    suite: {
      type: String,
      enum: ['backoffice', 'client', 'epc', 'pmc', 'eptp', 'om', 'shared'],
      required: true,
      index: true,
    },
    group: { type: String, required: true, trim: true },

    path: { type: String, required: true, trim: true, unique: true },
    label: { type: String, required: true, trim: true },
    icon: { type: String, default: '' },
    description: { type: String, default: '' },

    requiredPermission: { type: String, required: true, index: true },

    modules: { type: [String], default: [] },

    sortOrder: { type: Number, default: 100 },
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
    collection: 'nav_entries',
  },
);

navEntrySchema.index({ suite: 1, sortOrder: 1 });

export const NavEntry = model<INavEntry>('NavEntry', navEntrySchema);
