import type { Request, Response } from 'express';

import crypto from 'node:crypto';

import bcrypt from 'bcryptjs';

import { env } from '../../config/env.js';
import { errors } from '../../core/errors/index.js';
import { logger } from '../../core/logger/index.js';
import type { AuthUser } from '../../core/types/auth.js';
import { clientIp, record, sha256 } from './audit.service.js';
import { RefreshToken } from './refresh-token.model.js';
import { PasswordResetOtp } from './password-reset-otp.model.js';
import { issuePasswordResetOtp } from './otp-delivery.service.js';
import { Role } from './role.model.js';
import { moduleAccessPermissions, User, type ModuleAccessLevel } from './user.model.js';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from './token.service.js';

const REFRESH_COOKIE = 'kec_refresh';

/**
 * Compared when no user matches the email, so an unknown email and a known
 * email take the same time. Without this, response timing reveals which
 * emails exist.
 */
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-real-password', env.bcryptRounds);

function dummyCompare(): Promise<boolean> {
  return bcrypt.compare('irrelevant-password', DUMMY_HASH);
}

export async function loginController(req: Request, res: Response): Promise<void> {
  const { email, password } = req.body as { email?: string; password?: string };

  if (!email || !password) {
    throw errors.validation('Email and password are required');
  }

  const user = await User.findOne({ email: String(email).toLowerCase().trim() })
    .select('+passwordHash')
    .exec();

  // Same message for unknown email and wrong password. Telling the caller which
  // one failed turns the login form into a user-enumeration oracle.
  const genericError = errors.unauthenticated('Email or password is incorrect');

  if (!user) {
    await dummyCompare();
    throw genericError;
  }

  if (user.deletedAt) {
    throw genericError;
  }

  if (!user.isActive) {
    throw errors.forbidden('This account is disabled');
  }

  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    throw errors.forbidden('This account is temporarily locked. Try again later.');
  }

  if (user.approvalStatus !== 'approved') {
    const reason = user.approvalStatus === 'rejected'
      ? `Account rejected. ${user.rejectionReason || ''}`.trim()
      : 'Account pending approval. Contact an administrator.';
    throw errors.forbidden(reason);
  }

  const passwordOk = await bcrypt.compare(password, user.passwordHash);
  if (!passwordOk) {
    user.failedLoginCount += 1;

    // Lock after five failures for fifteen minutes. Long enough to stop a
    // brute-force run, short enough not to be a denial-of-service on the user.
    if (user.failedLoginCount >= 5) {
      user.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
      user.failedLoginCount = 0;
    }

    await user.save();
    throw genericError;
  }

  user.failedLoginCount = 0;
  user.lockedUntil = null;
  user.lastLoginAt = new Date();

  // Refresh the denormalised permissions from the current role doc.
  // Role edits in the admin UI update the role doc, but a user's stored
  // permissions are only touched when their role is explicitly changed via
  // updateUser. Without this, a user keeps yesterday's permissions until
  // an admin manually re-saves them.
  const freshRole = await Role.findOne({ name: user.roleName }).exec();
  if (freshRole) {
    user.permissions = freshRole.permissions;
    user.projectScopeAll = freshRole.projectScopeAll;
  }

  await user.save();

  const expandedPerms = [
    ...user.permissions,
    ...Object.entries(user.moduleAccess ?? {})
      .flatMap(([mod, lvl]) => moduleAccessPermissions(lvl as ModuleAccessLevel, mod)),
  ];

  const authUser: AuthUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.roleName,
    permissions: expandedPerms,
    moduleAccess: user.moduleAccess ?? {},
    services: user.services ?? [],
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds.map(String),
    clientIds: user.clientIds.map(String),
  };

  const { accessToken, refreshToken } = await issueTokenPair(req, user.id, user.email);

  res.cookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    // Lax, not strict: in production the browser calls the frontend origin's
    // /api/auth and Next proxies it to the backend, so the cookie round-trips
    // on the frontend domain. Strict would drop it on the first cross-site
    // load and every refresh would 401. Lax still sends it on the same-site
    // XHRs the SPA makes, which is what the refresh flow needs.
    sameSite: 'lax',
    secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
    path: '/api/auth',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });

  const redirect =
    user.roleName === 'client' ? '/portal/my'
    : '/dashboard';

  res.json({
    ok: true,
    data: {
      accessToken,
      user: toClientUser(authUser),
      redirect,
    },
  });
}

export async function refreshController(req: Request, res: Response): Promise<void> {
  const token = (req.cookies?.[REFRESH_COOKIE] as string | undefined) ?? '';
  if (token === '') {
    throw errors.unauthenticated('No refresh token');
  }

  const payload = verifyRefreshToken(token);
  const tokenHash = sha256(token);

  const stored = await RefreshToken.findOne({ tokenHash }).exec();

  if (!stored) {
    throw errors.tokenInvalid('Refresh token not recognised');
  }

  // A used token presented again means the token was stolen and replayed.
  // Revoke the entire family: the real user and the thief both get logged out.
  if (stored.usedAt) {
    await RefreshToken.updateMany(
      { family: stored.family, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
    logger.warn({ userId: String(stored.userId) }, 'refresh token replay detected, family revoked');
    throw errors.tokenInvalid('Refresh token reused. Session revoked.');
  }

  if (stored.revokedAt || stored.expiresAt.getTime() < Date.now()) {
    throw errors.tokenInvalid('Refresh token expired or revoked');
  }

  const user = await User.findOne({ _id: stored.userId, deletedAt: null }).exec();
  if (!user || !user.isActive) {
    throw errors.unauthenticated('Account no longer valid');
  }

  // Rotate: burn the presented token, issue a fresh pair.
  stored.usedAt = new Date();
  await stored.save();

  const expandedPerms = [
    ...user.permissions,
    ...Object.entries(user.moduleAccess ?? {})
      .flatMap(([mod, lvl]) => moduleAccessPermissions(lvl as ModuleAccessLevel, mod)),
  ];

  const authUser: AuthUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.roleName,
    permissions: expandedPerms,
    moduleAccess: user.moduleAccess ?? {},
    services: user.services ?? [],
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds.map(String),
    clientIds: user.clientIds.map(String),
  };

  const pair = await issueTokenPair(req, user.id, user.email, stored.family);

  res.cookie(REFRESH_COOKIE, pair.refreshToken, {
    httpOnly: true,
    // Lax, not strict — see the login handler above for the cross-domain reason.
    sameSite: 'lax',
    secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
    path: '/api/auth',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });

  res.json({
    ok: true,
    data: {
      accessToken: pair.accessToken,
      user: toClientUser(authUser),
    },
  });
}

export async function logoutController(req: Request, res: Response): Promise<void> {
  const token = (req.cookies?.[REFRESH_COOKIE] as string | undefined) ?? '';

  if (token !== '') {
    const stored = await RefreshToken.findOne({ tokenHash: sha256(token) }).exec();
    if (stored && !stored.revokedAt) {
      await RefreshToken.updateMany(
        { family: stored.family, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      ).exec();
    }
  }

  res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
  res.json({ ok: true, data: null });
}

export async function meController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) {
    throw errors.unauthenticated();
  }

  res.json({
    ok: true,
    data: {
      user: toClientUser(user),
    },
  });
}

// ---------------------------------------------------------------------------
// Password reset via a single OTP delivered to both email and phone.
//
//   POST /auth/reset/request   { email }          → issue + deliver the code
//   POST /auth/reset/verify    { email, code, newPassword }
//
// The same 6-digit code is sent to the account's email AND phone, so the
// owner can read it on either channel. The raw code is never stored — only
// its SHA-256. On a successful verify the user's password is replaced, every
// refresh-token family is revoked (all other sessions die), and the code is
// burned.
// ---------------------------------------------------------------------------

// Anti-abuse throttle: how many codes one account may have in flight inside
// a rolling window. A real forgotten password needs one; a scanner hammering
// issue requests is capped here.
const ISSUES_PER_WINDOW = 5;
const ISSUE_WINDOW_MS = 15 * 60 * 1000;
const PASSWORD_MIN_LENGTH = 8;

/** Revokes every live refresh-token family for a user, killing all sessions. */
async function revokeAllSessions(userId: string): Promise<void> {
  await RefreshToken.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  ).exec();
}

export async function requestPasswordResetController(req: Request, res: Response): Promise<void> {
  const email = String(req.body?.email ?? '').toLowerCase().trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    // Ask for a valid address up front, but keep the eventual "sent" reply
    // identical for a valid-unknown email so the form is not an oracle.
    throw errors.validation('Enter a valid email address');
  }

  const user = await User.findOne({ email, deletedAt: null }).select('+passwordHash').exec();

  // Same response for every valid-looking email. Unknown emails take the
  // timing equaliser (a dummy compare) and skip delivery, so the shape and
  // the latency match a real issue. Telling the caller which emails exist
  // would let an attacker harvest the roster.
  if (!user) {
    await dummyCompare();
    await record({
      actorId: null,
      actorEmail: email,
      actorRole: '',
      action: 'password_reset_request_unknown',
      entity: 'user',
      entityId: email,
      ip: clientIp(req),
      userAgent: String(req.headers['user-agent'] ?? ''),
    });
    res.json({ ok: true, data: { sent: true } });
    return;
  }

  // A disabled account is not revivable through self-serve.
  if (!user.isActive) {
    throw errors.forbidden('This account is disabled');
  }

  // Throttle re-issues.
  const windowStart = new Date(Date.now() - ISSUE_WINDOW_MS);
  const recent = await PasswordResetOtp.countDocuments({
    userId: user._id,
    createdAt: { $gte: windowStart },
  }).exec();
  if (recent >= ISSUES_PER_WINDOW) {
    throw errors.rateLimited('Too many reset requests. Try again in a few minutes.');
  }

  // One code, both channels.
  const { code, delivery } = await issuePasswordResetOtp(user.email, user.phone ?? '');

  const otpDoc = await PasswordResetOtp.create({
    userId: user._id,
    email: user.email,
    otpHash: sha256(code),
    attemptCount: 0,
    expiresAt: new Date(Date.now() + env.otpTtlMinutes * 60 * 1000),
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] ?? ''),
  });

  await record({
    actorId: null,
    actorEmail: user.email,
    actorRole: user.roleName,
    action: 'password_reset_otp_issued',
    entity: 'user',
    entityId: String(user._id),
    before: null,
    after: {
      emailChannel: delivery.emailDelivered,
      phoneChannel: delivery.phoneDelivered,
      devEcho: delivery.devOtp !== undefined,
    },
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] ?? ''),
  });

  logger.info({ userId: String(user._id), emailDelivered: delivery.emailDelivered, phoneDelivered: delivery.phoneDelivered, devEcho: delivery.devOtp !== undefined, ref: String(otpDoc._id) }, 'password reset OTP issued');

  res.json({
    ok: true,
    data: {
      sent: true,
      // Dev echo only: when no transport was configured the code is surfaced
      // here so the flow is testable end-to-end. Never populated in a setup
      // where a real channel actually delivered it.
      ...(delivery.devOtp ? { devOtp: delivery.devOtp } : {}),
    },
  });
}

export async function verifyPasswordResetController(req: Request, res: Response): Promise<void> {
  const email = String(req.body?.email ?? '').toLowerCase().trim();
  const code = String(req.body?.code ?? '').trim();
  const newPassword = String(req.body?.newPassword ?? '');

  if (!email || code.length !== 6 || newPassword.length === 0) {
    throw errors.validation('Email, 6-digit code and a new password are required');
  }
  if (newPassword.length < PASSWORD_MIN_LENGTH) {
    throw errors.validation(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }

  const user = await User.findOne({ email, deletedAt: null }).select('+passwordHash').exec();
  if (!user) {
    // Unknown email reads the same as a bad code — no enumeration.
    throw errors.validation('Code was not accepted. Check the details and try again.');
  }

  // The newest live code for this account; older ones are superseded.
  const otp = await PasswordResetOtp.findOne({ userId: user._id })
    .sort({ createdAt: -1 })
    .exec();

  const badCode = (): Error => errors.validation('Code was not accepted. Check the details and try again.');
  const burn = async (): Promise<void> => {
    if (otp) await PasswordResetOtp.deleteOne({ _id: otp._id }).exec();
  };

  if (!otp || otp.usedAt || otp.expiresAt.getTime() < Date.now()) {
    throw badCode();
  }
  if (otp.attemptCount >= env.otpMaxAttempts) {
    await burn();
    throw errors.validation('Too many attempts for this code. Request a new one.');
  }

  const match = sha256(code) === otp.otpHash;
  if (!match) {
    otp.attemptCount += 1;
    await otp.save();
    throw badCode();
  }

  // Success — replace the password, burn the code, kill every session.
  user.passwordHash = await bcrypt.hash(newPassword, env.bcryptRounds);
  user.failedLoginCount = 0;
  user.lockedUntil = null;
  await user.save();

  await PasswordResetOtp.deleteOne({ _id: otp._id }).exec();
  await revokeAllSessions(String(user._id));

  await record({
    actorId: null,
    actorEmail: user.email,
    actorRole: user.roleName,
    action: 'password_reset_completed',
    entity: 'user',
    entityId: String(user._id),
    after: { sessionsRevoked: true },
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] ?? ''),
  });

  logger.info({ userId: String(user._id) }, 'password reset completed, all sessions revoked');

  res.json({ ok: true, data: { reset: true } });
}

/** Issues a new access plus refresh pair, recording the refresh token hashed. */
async function issueTokenPair(
  req: Request,
  userId: string,
  _email: string,
  existingFamily?: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const user = await User.findById(userId).exec();
  if (!user) {
    throw errors.unauthenticated('Account no longer valid');
  }

  const expandedPerms = [
    ...user.permissions,
    ...Object.entries(user.moduleAccess ?? {})
      .flatMap(([mod, lvl]) => moduleAccessPermissions(lvl as ModuleAccessLevel, mod)),
  ];

  const authUser: AuthUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.roleName,
    permissions: expandedPerms,
    moduleAccess: user.moduleAccess ?? {},
    services: user.services ?? [],
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds.map(String),
    clientIds: user.clientIds.map(String),
  };

  const accessToken = signAccessToken(authUser);

  const family = existingFamily ?? crypto.randomUUID();
  const refreshToken = signRefreshToken({ sub: userId, family });

  await RefreshToken.create({
    userId,
    tokenHash: sha256(refreshToken),
    family,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] ?? ''),
  });

  return { accessToken, refreshToken };
}

function toClientUser(user: AuthUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    permissions: user.permissions,
    moduleAccess: user.moduleAccess,
    projectScopeAll: user.projectScopeAll,
    projectIds: user.projectIds,
    clientIds: user.clientIds,
  };
}
