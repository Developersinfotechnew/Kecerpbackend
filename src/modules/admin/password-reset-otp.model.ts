import { Schema, model, type Document, type Types } from 'mongoose';

/**
 * Password-reset one-time code.
 *
 * One shared code is delivered to the account's email AND phone, so the
 * owner can read it on either channel — whichever reaches them first.
 *
 * The raw 6-digit code is never stored: only its SHA-256. A database dump
 * therefore cannot be replayed as a valid code, the same guarantee the
 * refresh-token store already holds for its tokens.
 *
 * `attemptCount` bounds how many times the same code may be guessed before it
 * is burned (a 6-digit code has a million combinations, so this is the real
 * brute-force defence). `usedAt` makes it single-use.
 */
export interface IPasswordResetOtp extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  /** Denormalised from the user at issue time, for delivery + audit. */
  email: string;
  /** SHA-256 of the 6-digit code, hex. */
  otpHash: string;
  attemptCount: number;
  usedAt: Date | null;
  expiresAt: Date;
  ip: string;
  userAgent: string;
  createdAt: Date;
}

const passwordResetOtpSchema = new Schema<IPasswordResetOtp>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    email: { type: String, required: true, index: true },
    otpHash: { type: String, required: true },
    attemptCount: { type: Number, default: 0, min: 0 },
    usedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'password_reset_otps',
  },
);

// Reap codes once past their expiry window; nothing should outlive it.
passwordResetOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PasswordResetOtp = model<IPasswordResetOtp>('PasswordResetOtp', passwordResetOtpSchema);
