import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Refresh token.
 *
 * The raw token is sent to the client as an httpOnly cookie and never stored.
 * Only the SHA-256 hash lives here. A database dump therefore cannot be
 * replayed into a valid session.
 *
 * Rotation: every refresh marks the presented token used and issues a new one.
 * If a token that is already used is presented again, the whole family is
 * revoked, which kills a stolen-token replay along with the real user.
 */
export interface IRefreshToken extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;

  /** All tokens in one login session share a family id. */
  family: string;

  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;

  ip: string;
  userAgent: string;

  createdAt: Date;
}

const refreshTokenSchema = new Schema<IRefreshToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },

    family: { type: String, required: true, index: true },

    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },

    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'refresh_tokens',
  },
);

// The unique index on tokenHash comes from `unique: true` on the field itself.
refreshTokenSchema.index({ userId: 1, revokedAt: 1 });

// Reap documents once they pass their own expiry — without a TTL index, every
// rotated token stays in the collection forever and the 30-day trail quietly
// fills small (M0) Atlas clusters.
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = model<IRefreshToken>('RefreshToken', refreshTokenSchema);
