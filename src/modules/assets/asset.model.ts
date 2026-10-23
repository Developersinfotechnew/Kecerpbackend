import { Schema, model, type Document, type Types } from 'mongoose';

export type AssetCategory = 'equipment' | 'vehicle' | 'tool' | 'furniture' | 'it_hardware' | 'plant' | 'other';
export type AssetStatus = 'running' | 'idle' | 'under_repair' | 'written_off' | 'disposed' | 'sold';
export type AssetOwnership = 'owned' | 'leased' | 'rented' | 'shared';

export interface IAsset extends Document {
  _id: Types.ObjectId;
  assetCode: string;

  name: string;
  description: string;
  category: AssetCategory;
  ownership: AssetOwnership;

  /** Serial / registration number for tracking. */
  identificationNo: string;

  /** Supplier the asset was bought from. */
  supplierId: Types.ObjectId | null;
  supplierName: string;

  purchaseDate: Date | null;
  /** Original purchase cost, in ₹L. */
  purchaseCost: number;

  /** Current book value after depreciation, in ₹L. */
  bookValue: number;

  /** Depreciation rate per annum, as a percent. */
  depreciationRate: number;

  /** Expected useful life in years. */
  usefulLife: number;

  /** The project the asset is currently deployed to. Null means HQ. */
  currentProjectId: Types.ObjectId | null;
  currentProjectName: string;

  currentLocation: string;

  /** Assigned operator / driver / user, if any. */
  operatorId: Types.ObjectId | null;
  operatorName: string;

  /** Kilometres or hours at last reading. Used for maintenance scheduling. */
  lastOdometerReading: number;
  lastOdometerDate: Date | null;

  status: AssetStatus;

  writtenOffAt: Date | null;
  writtenOffReason: string;

  soldAt: Date | null;
  soldPrice: number;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const assetSchema = new Schema<IAsset>(
  {
    assetCode: { type: String, required: true, uppercase: true, trim: true },

    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    category: { type: String, enum: ['equipment', 'vehicle', 'tool', 'furniture', 'it_hardware', 'plant', 'other'], required: true, index: true },
    ownership: { type: String, enum: ['owned', 'leased', 'rented', 'shared'], default: 'owned' },

    identificationNo: { type: String, default: '', trim: true },

    supplierId: { type: Schema.Types.ObjectId, ref: 'Vendor', default: null },
    supplierName: { type: String, default: '', trim: true },

    purchaseDate: { type: Date, default: null },
    purchaseCost: { type: Number, default: 0, min: 0 },
    bookValue: { type: Number, default: 0, min: 0 },
    depreciationRate: { type: Number, default: 0, min: 0, max: 100 },
    usefulLife: { type: Number, default: 0, min: 0 },

    currentProjectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    currentProjectName: { type: String, default: '', trim: true },

    currentLocation: { type: String, default: '', trim: true },

    operatorId: { type: Schema.Types.ObjectId, ref: 'Employee', default: null },
    operatorName: { type: String, default: '', trim: true },

    lastOdometerReading: { type: Number, default: 0, min: 0 },
    lastOdometerDate: { type: Date, default: null },

    status: { type: String, enum: ['running', 'idle', 'under_repair', 'written_off', 'disposed', 'sold'], default: 'idle', index: true },

    writtenOffAt: { type: Date, default: null },
    writtenOffReason: { type: String, default: '', trim: true },

    soldAt: { type: Date, default: null },
    soldPrice: { type: Number, default: 0, min: 0 },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'assets',
  },
);

assetSchema.index({ category: 1, status: 1 });
assetSchema.index({ currentProjectId: 1, status: 1 });
assetSchema.index({ assetCode: 1 }, { unique: true });

export const Asset = model<IAsset>('Asset', assetSchema);
