import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * GRN — Goods Receipt Note.
 *
 * A typed model, not a record type. The GRN is the hinge of procurement and
 * inventory: it closes a purchase order line, opens a stock ledger entry and
 * authorises a supplier payment. Those three effects must be atomic, so the
 * document has real behaviour.
 *
 * Line items are embedded. A GRN for a PO with eight items is one document,
 * because a partial receipt of one item is a decision about that GRN, not a
 * new GRN.
 *
 * Quantities are in the PO line's unit. Accepted and rejected quantities are
 * stored per line; the ledger reads accepted only.
 */

export interface IGRNLine {
  poId: Types.ObjectId;
  poLineNo: number;

  /** Item as described on the PO line, copied so a renamed item does not rewrite history. */
  item: string;
  unit: string;

  orderedQty: number;
  receivedQty: number;
  acceptedQty: number;
  rejectedQty: number;

  /** Rate on the PO line, in ₹. Copied at receipt, never recalculated. */
  rate: number;

  /** acceptedQty × rate, in ₹L. Stored so the three-way match is a read, not a compute. */
  amount: number;

  /** Rejection reason when rejectedQty is above zero. */
  rejectionReason: string;
}

export interface IGRN extends Document {
  _id: Types.ObjectId;
  grnNo: string;

  projectId: Types.ObjectId;
  clientId: Types.ObjectId;

  /** Supplier, denormalised as name so the vendor master can be edited. */
  supplierId: Types.ObjectId;
  supplierName: string;

  /** PO this GRN is against. Required: no GRN without a PO. */
  poId: Types.ObjectId;
  poNo: string;

  /** Date the goods physically arrived at the site store. */
  receiptDate: Date;

  /** Challan or invoice number the supplier sent with the goods. */
  challanNo: string;
  invoiceNo: string;

  lines: IGRNLine[];

  /** Total accepted value across lines, in ₹L. */
  totalAccepted: number;
  /** Total rejected value across lines, in ₹L. */
  totalRejected: number;

  receivedBy: string;
  inspectedBy: string;

  status: 'draft' | 'inspected' | 'accepted' | 'rejected' | 'closed';

  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const grnLineSchema = new Schema<IGRNLine>(
  {
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true },
    poLineNo: { type: Number, required: true, min: 1 },

    item: { type: String, required: true, trim: true },
    unit: { type: String, required: true, trim: true },

    orderedQty: { type: Number, required: true, min: 0 },
    receivedQty: { type: Number, required: true, min: 0 },
    acceptedQty: { type: Number, required: true, min: 0 },
    rejectedQty: { type: Number, default: 0, min: 0 },

    rate: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },

    rejectionReason: { type: String, default: '', trim: true },
  },
  { _id: false },
);

const grnSchema = new Schema<IGRN>(
  {
    grnNo: { type: String, required: true, uppercase: true, trim: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    supplierId: { type: Schema.Types.ObjectId, ref: 'Vendor', required: true, index: true },
    supplierName: { type: String, required: true, trim: true },

    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    poNo: { type: String, required: true, trim: true },

    receiptDate: { type: Date, required: true, index: true },
    challanNo: { type: String, default: '', trim: true },
    invoiceNo: { type: String, default: '', trim: true },

    lines: {
      type: [grnLineSchema],
      validate: {
        validator: (v: IGRNLine[]) => v.length > 0,
        message: 'A GRN needs at least one line',
      },
    },

    totalAccepted: { type: Number, default: 0, min: 0 },
    totalRejected: { type: Number, default: 0, min: 0 },

    receivedBy: { type: String, default: '', trim: true },
    inspectedBy: { type: String, default: '', trim: true },

    status: {
      type: String,
      enum: ['draft', 'inspected', 'accepted', 'rejected', 'closed'],
      default: 'draft',
      index: true,
    },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'grns',
  },
);

grnSchema.index({ projectId: 1, status: 1 });
grnSchema.index({ grnNo: 1 }, { unique: true });

export const GRN = model<IGRN>('GRN', grnSchema);
