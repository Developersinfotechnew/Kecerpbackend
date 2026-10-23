import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Supplier payment.
 *
 * A payment against a supplier invoice, which itself came from an accepted
 * GRN on an approved PO. The chain is the point: every payment carries the
 * three ids that prove it was earned, so the three-way match
 * (PO → GRN → invoice) is a query, not a manual reconciliation.
 *
 * Amounts are in ₹L. The `amount` is what was actually paid; `invoiceAmount`
 * is what was owed, so a part payment is visible on one document.
 *
 * Retention is tracked separately because it is owed back later and is not
 * part of the payment outflow.
 */

export interface IPayment extends Document {
  _id: Types.ObjectId;
  paymentNo: string;

  projectId: Types.ObjectId;
  clientId: Types.ObjectId;

  supplierId: Types.ObjectId;
  supplierName: string;

  /** The three-way match chain. */
  poId: Types.ObjectId | null;
  grnId: Types.ObjectId | null;
  invoiceId: Types.ObjectId | null;

  invoiceNo: string;
  invoiceDate: Date;
  invoiceAmount: number;

  /** What was paid in this transaction. May be less than invoiceAmount. */
  amount: number;

  /** Retention held from this invoice, in ₹L. */
  retention: number;

  /** Retention already released against this invoice, in ₹L. */
  retentionReleased: number;

  paymentMode: 'neft' | 'rtgs' | 'cheque' | 'cash' | 'letter_of_credit';
  paymentRef: string;
  paymentDate: Date | null;

  /** Days from invoice date to payment date, for the vendor scorecard. */
  daysToPay: number;

  approvedBy: string;
  approvedAt: Date | null;

  status: 'draft' | 'pending_approval' | 'approved' | 'paid' | 'rejected' | 'cancelled';

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    paymentNo: { type: String, required: true, uppercase: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    supplierId: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true, index: true },
    supplierName: { type: String, required: true, trim: true },

    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', default: null },
    grnId: { type: Schema.Types.ObjectId, ref: 'GRN', default: null },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },

    invoiceNo: { type: String, required: true, trim: true },
    invoiceDate: { type: Date, required: true },
    invoiceAmount: { type: Number, required: true, min: 0 },

    amount: { type: Number, required: true, min: 0 },
    retention: { type: Number, default: 0, min: 0 },
    retentionReleased: { type: Number, default: 0, min: 0 },

    paymentMode: {
      type: String,
      enum: ['neft', 'rtgs', 'cheque', 'cash', 'letter_of_credit'],
      default: 'neft',
    },
    paymentRef: { type: String, default: '', trim: true },
    paymentDate: { type: Date, default: null },

    daysToPay: { type: Number, default: 0, min: 0 },

    approvedBy: { type: String, default: '', trim: true },
    approvedAt: { type: Date, default: null },

    status: {
      type: String,
      enum: ['draft', 'pending_approval', 'approved', 'paid', 'rejected', 'cancelled'],
      default: 'draft',
      index: true,
    },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'payments',
  },
);

paymentSchema.index({ projectId: 1, status: 1 });
paymentSchema.index({ supplierId: 1, status: 1 });
paymentSchema.index({ paymentNo: 1 }, { unique: true });

export const Payment = model<IPayment>('Payment', paymentSchema);
