import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Client invoice (RA bill or milestone invoice).
 *
 * The commercial document the client owes money on. Distinct from a supplier
 * invoice, which lives on a payment record.
 *
 * `kind` separates the two billing patterns in the business:
 *   `ra_bill`  — running account bill, raised periodically against measured work.
 *   `milestone` — raised when a contract milestone completes.
 *
 * GST is stored as the amount, not the rate, because the rate changes and the
 * amount is what was charged. The rate is kept only for audit display.
 */

export type InvoiceKind = 'ra_bill' | 'milestone';
export type InvoiceStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'partially_paid'
  | 'paid'
  | 'overdue'
  | 'cancelled';

export interface IInvoice extends Document {
  _id: Types.ObjectId;
  invoiceNo: string;

  projectId: Types.ObjectId;
  clientId: Types.ObjectId;

  kind: InvoiceKind;

  /** RA bill number when kind is ra_bill. */
  raNo: string;
  /** Milestone this invoice was raised against, when kind is milestone. */
  milestoneId: Types.ObjectId | null;
  milestoneName: string;

  invoiceDate: Date;
  dueDate: Date;

  /** Gross amount before deduction, in ₹L. */
  grossAmount: number;

  /** Retention held from this invoice, in ₹L. */
  retention: number;
  /** GST charged on this invoice, in ₹L. */
  gstAmount: number;
  /** GST rate at the time of billing, as a percent. Display only. */
  gstRate: number;

  /** Any other deduction — TDS, penalty, LD. */
  otherDeduction: number;

  /** Net payable, in ₹L. gross − retention − otherDeduction + gstAmount. */
  netAmount: number;

  /** Cash received so far, in ₹L. */
  paidAmount: number;

  /** Balance outstanding, in ₹L. Stored so the ageing view is a read. */
  balance: number;

  status: InvoiceStatus;

  approvedBy: string;
  approvedAt: Date | null;

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const invoiceSchema = new Schema<IInvoice>(
  {
    invoiceNo: { type: String, required: true, uppercase: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    kind: { type: String, enum: ['ra_bill', 'milestone'], default: 'ra_bill', index: true },

    raNo: { type: String, default: '', trim: true },
    milestoneId: { type: Schema.Types.ObjectId, ref: 'Record', default: null },
    milestoneName: { type: String, default: '', trim: true },

    invoiceDate: { type: Date, required: true, index: true },
    dueDate: { type: Date, required: true },

    grossAmount: { type: Number, required: true, min: 0 },
    retention: { type: Number, default: 0, min: 0 },
    gstAmount: { type: Number, default: 0, min: 0 },
    gstRate: { type: Number, default: 0, min: 0, max: 28 },
    otherDeduction: { type: Number, default: 0, min: 0 },

    netAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    balance: { type: Number, default: 0, min: 0 },

    status: {
      type: String,
      enum: [
        'draft',
        'submitted',
        'approved',
        'partially_paid',
        'paid',
        'overdue',
        'cancelled',
      ],
      default: 'draft',
      index: true,
    },

    approvedBy: { type: String, default: '', trim: true },
    approvedAt: { type: Date, default: null },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'invoices',
  },
);

invoiceSchema.index({ projectId: 1, status: 1 });
invoiceSchema.index({ clientId: 1, status: 1 });
invoiceSchema.index({ invoiceNo: 1 }, { unique: true });

export const Invoice = model<IInvoice>('Invoice', invoiceSchema);
