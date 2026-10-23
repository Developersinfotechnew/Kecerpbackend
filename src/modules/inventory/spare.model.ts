import { Schema, model, type Document, type Types } from 'mongoose';

export interface ISpare extends Document {
  _id: Types.ObjectId;
  spareCode: string;

  name: string;
  description: string;

  /** Category drives which store holds it. */
  category: string;

  /** Unit of issue — each, kg, metre, litre. */
  unit: string;

  /** Minimum stock below which a reorder is triggered. */
  reorderLevel: number;
  /** Economic order quantity. */
  eoq: number;

  /** Current stock on hand across all stores, in the issue unit. */
  stockOnHand: number;

  /** Average weighted cost per unit, in ₹. Derived on every GRN receipt. */
  avgCost: number;

  /** Ledger of movements. */
  movements: {
    date: Date;
    type: 'receipt' | 'issue' | 'adjustment' | 'return';
    reference: string;
    quantity: number;
    balanceAfter: number;
    rate: number;
    amount: number;
    projectId: Types.ObjectId | null;
    remarks: string;
  }[];

  /** Preferred supplier. */
  preferredSupplierId: Types.ObjectId | null;
  preferredSupplierName: string;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const movementSchema = new Schema(
  {
    date: { type: Date, required: true },
    type: { type: String, enum: ['receipt', 'issue', 'adjustment', 'return'], required: true },
    reference: { type: String, default: '', trim: true },
    quantity: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    rate: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null },
    remarks: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const spareSchema = new Schema<ISpare>(
  {
    spareCode: { type: String, required: true, uppercase: true, trim: true },

    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    category: { type: String, default: '', trim: true, index: true },
    unit: { type: String, default: 'each', trim: true },

    reorderLevel: { type: Number, default: 0, min: 0 },
    eoq: { type: Number, default: 0, min: 0 },
    stockOnHand: { type: Number, default: 0, min: 0 },
    avgCost: { type: Number, default: 0, min: 0 },

    movements: { type: [movementSchema], default: [] },

    preferredSupplierId: { type: Schema.Types.ObjectId, ref: 'Vendor', default: null },
    preferredSupplierName: { type: String, default: '', trim: true },

    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'spares' },
);

spareSchema.index({ category: 1, name: 1 });
spareSchema.index({ stockOnHand: 1 });
spareSchema.index({ spareCode: 1 }, { unique: true });

export const Spare = model<ISpare>('Spare', spareSchema);
