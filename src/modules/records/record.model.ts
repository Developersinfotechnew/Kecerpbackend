import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * A record — one row of an admin-defined register.
 *
 * The typed fields live in `data`, validated on every write against the parent
 * record type's field list. Mongo cannot enforce a schema that changes at
 * runtime, so the service is the gate. Nothing reaches this collection without
 * passing through it.
 *
 * `typeKey` and `projectId` are the two keys every query uses, so both are
 * indexed. Per-type listing and project-scope filtering are the hot paths.
 */

export interface IActor {
  id: string;
  email: string;
  name: string;
}

export interface IRecord extends Document {
  _id: Types.ObjectId;

  typeKey: string;

  /** Monotonic per type. Combines with the type's prefix to form `ref`. */
  seq: number;
  ref: string;

  /** Project this record belongs to, for the scope filter. Null for global. */
  projectId: Types.ObjectId | null;
  clientId: Types.ObjectId | null;

  /** Field values keyed by the record type's field keys. */
  data: Record<string, unknown>;

  createdBy: IActor;
  updatedBy: IActor;

  isActive: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const actorSchema = new Schema<IActor>(
  {
    id: { type: String, default: '' },
    email: { type: String, default: '' },
    name: { type: String, default: '' },
  },
  { _id: false },
);

const recordSchema = new Schema<IRecord>(
  {
    typeKey: { type: String, required: true, index: true },

    seq: { type: Number, required: true },
    ref: { type: String, required: true },

    projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null, index: true },
    clientId: { type: Schema.Types.ObjectId, ref: 'Client', default: null, index: true },

    // Mixed on purpose. The shape is the parent type's `fields`, which is data.
    data: { type: Schema.Types.Mixed, default: {} },

    createdBy: { type: actorSchema, required: true },
    updatedBy: { type: actorSchema, required: true },

    isActive: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'records',
  },
);

recordSchema.index({ typeKey: 1, deletedAt: 1, createdAt: -1 });
recordSchema.index({ typeKey: 1, projectId: 1 });
recordSchema.index({ typeKey: 1, ref: 1 }, { unique: true });

export const DataRecord = model<IRecord>('Record', recordSchema);

/**
 * Per-type counter.
 *
 * A counter document with an atomic `$inc` is the only race-free way to hand
 * out sequential references. Counting documents and adding one collides the
 * moment two requests land together, and a unique index turns that collision
 * into a user-facing failure.
 */
export interface ICounter {
  _id: string;
  seq: number;
}

const counterSchema = new Schema<ICounter>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { collection: 'counters' },
);

export const Counter = model<ICounter>('Counter', counterSchema);
