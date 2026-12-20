import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Client, contract, plant and service order.
 *
 * The client carries the service mix. Which of the four suite tabs a user sees
 * is decided by the client's availed services, not by hardcoding in the
 * frontend. A client that never bought O&M simply has no O&M tab.
 */
export interface IClientContact {
  name: string;
  designation: string;
  email: string;
  mobile: string;
  approverLevel: 'Engineer' | 'Management' | 'Other';
}

export interface IClient extends Document {
  _id: Types.ObjectId;
  code: string;
  name: string;
  plant: string;

  services: Array<'backoffice' | 'epc' | 'pmc' | 'eptp' | 'om'>;

  /** CR-21: named client contacts with designation and approver level. */
  contacts: IClientContact[];

  contactName: string;
  contactEmail: string;
  contactPhone: string;

  /** Free-form reference the client uses. Optional. */
  externalRef: string;

  isActive: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const clientSchema = new Schema<IClient>(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    name: { type: String, required: true, trim: true },
    plant: { type: String, default: '', trim: true },

    services: {
      type: [String],
      enum: ['backoffice', 'client', 'epc', 'pmc', 'eptp', 'om'],
      default: [],
    },

    contacts: [
      {
        name: { type: String, required: true, trim: true },
        designation: { type: String, default: '', trim: true },
        email: { type: String, default: '', lowercase: true, trim: true },
        mobile: { type: String, default: '', trim: true },
        approverLevel: {
          type: String,
          enum: ['Engineer', 'Management', 'Other'],
          default: 'Engineer',
        },
      },
    ],

    contactName: { type: String, default: '', trim: true },
    contactEmail: { type: String, default: '', lowercase: true, trim: true },
    contactPhone: { type: String, default: '', trim: true },

    externalRef: { type: String, default: '', trim: true },

    isActive: { type: Boolean, default: true },

    // Soft delete. Every query filters this out. Nothing is ever hard deleted.
    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'clients',
  },
);

// The unique index on code comes from `unique: true` on the field itself.
clientSchema.index({ deletedAt: 1, isActive: 1 });

export const Client = model<IClient>('Client', clientSchema);
