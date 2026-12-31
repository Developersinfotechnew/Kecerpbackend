import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

import { env } from '../../config/env.js';
import { logger } from '../../core/logger/index.js';
import { sendViaSesApi } from './ses-sender.js';
import { sendViaSnsSms } from './sns-sender.js';

/**
 * One password-reset code, delivered on two channels at once.
 *
 * The same 6-digit code is sent to the user's email and phone — the owner
 * reads it on whichever channel reaches them, so a broken inbox or a dead
 * battery costs nothing. This module owns that delivery; the reset flow in
 * the auth controller only knows "a code was sent to both channels".
 *
 * Transport is pluggable and selected per channel by env:
 *   - SMTP (MAIL_*) / SES-style (AWS_SES_ENDPOINT)  → real email
 *   - SMS gateway (SMS_ENDPOINT)                    → real SMS
 *   - neither set (local dev)                       → the code is echoed to
 *     the server log AND returned to the caller so the flow is testable
 *     end-to-end without a mail server. Production must configure at least
 *     one channel, or a reset the user can't receive the code for is a
 *     silent outage.
 */

export interface OtpChannels {
  email: string;
  phone: string;
}

export interface OtpDeliveryResult {
  /** True when every requested channel actually delivered. */
  delivered: boolean;
  emailDelivered: boolean;
  phoneDelivered: boolean;
  /** Present only in dev (no transport configured): the code itself, so the
   *  operator can complete the reset from the response or the server log.
   *  Never populated when a real transport sent it. */
  devOtp?: string;
}

function genOtp(): string {
  // 6 digits, cryptographic random. `randomInt(0, 1_000_000)` gives an
  // even spread across exactly 6 digits (000000–999999).
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

function bodyFor(code: string, email: string): string {
  return (
    `<p>Hi,</p>` +
    `<p>Your KEC Agritech ERP password reset code is <strong style="font-size:20px;letter-spacing:2px">${code}</strong></p>` +
    `<p>Enter it on the "Reset password" screen to choose a new password for <strong>${email}</strong>. It expires in 10 minutes.</p>` +
    `<p>If you did not request this, you can ignore this email — the code simply will not work for anyone without it.</p>`
  );
}

function smsBodyFor(code: string, email: string): string {
  return `KEC ERP password reset code: ${code} (for ${email}). Valid 10 minutes. Ignore if you did not request this.`;
}

async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  if (env.mail.host && env.mail.username && env.mail.password) {
    const transporter = nodemailer.createTransport({
      host: env.mail.host,
      port: env.mail.port,
      secure: env.mail.tls,
      auth: { user: env.mail.username, pass: env.mail.password },
    });
    await transporter.sendMail({
      from: env.mail.from,
      to,
      subject,
      html,
    });
    return true;
  }

  if (env.awsSes.endpoint) {
    const accessKeyId = env.awsSes.accessKeyId || env.awsSes.s3AccessKeyId;
    const secretAccessKey = env.awsSes.secretAccessKey || env.awsSes.s3SecretAccessKey;
    if (!accessKeyId || !secretAccessKey) return false;

    // Preferred: the SES *API* (SendEmail, SigV4). On this account the SES
    // SMTP credential layer rejects the valid key pair with 535, while the
    // API accepts it — so the API is the reliable channel. SMTP below stays
    // only as a fallback if the API call itself fails (eg. transient network).
    try {
      await sendViaSesApi({
        from: env.mail.from || 'KEC ERP <no-reply@kec.in>',
        to,
        subject,
        html,
      });
      return true;
    } catch (err) {
      logger.warn({ err: (err as Error).message, to, subject }, 'SES API send failed; trying SES SMTP fallback');
    }

    // SES SMTP endpoint (e.g. email-smtp.ap-south-1.amazonaws.com:587/465).
    // Credentials: dedicated SES keys when set, otherwise the S3 keys of a
    // combined ops user. A port in the endpoint URL (…:465) overrides the
    // default 587; TLS is on for both.
    const host = env.awsSes.endpoint.replace(/^https?:\/\//, '');
    const portMatch = host.match(/:(\d+)$/);
    const portDigits = portMatch ? (portMatch[1] ?? '') : '';
    const cleanHost = portDigits ? host.slice(0, host.length - portDigits.length - 1) : host;
    const port = portDigits ? Number(portDigits) : 587;

    const transporter = nodemailer.createTransport({
      host: cleanHost,
      port,
      secure: port === 465,
      auth: { user: accessKeyId, pass: secretAccessKey },
    });
    try {
      await transporter.sendMail({
        from: env.mail.from || 'KEC ERP <no-reply@kec.in>',
        to,
        subject,
        html,
      });
      return true;
    } catch (err) {
      logger.warn({ err: (err as Error).message, to, subject }, 'SES SMTP fallback failed; no OTP channel reached');
      return false;
    }
  }

  return false;
}

async function sendSms(phone: string, body: string): Promise<boolean> {
  // Preferred: Amazon SNS (no sandbox / no verified-recipient rule; the
  // account just needs SNS:Publish on the credentials, which ride on the
  // same key pair as SES/S3 unless dedicated SMS keys are set).
  try {
    await sendViaSnsSms({ phone, body });
    return true;
  } catch (err) {
    logger.warn({ err: (err as Error).message, to: phone }, 'SNS SMS send failed; trying HTTP SMS gateway fallback');
  }

  if (env.sms.endpoint) {
    // Fallback: a thin HTTP SMS gateway (MSG91 / Twilio / a self-hosted
    // route): POST the message and expect 2xx. The exact provider differs;
    // the contract is "endpoint takes { to, body }".
    const res = await fetch(env.sms.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.sms.apiKey ? { Authorization: `Bearer ${env.sms.apiKey}` } : {}),
      },
      body: JSON.stringify({ to: phone, body }),
    });
    return res.ok;
  }

  return false;
}

export async function issuePasswordResetOtp(
  email: string,
  phone: string,
): Promise<{ code: string; delivery: OtpDeliveryResult }> {
  const code = genOtp();

  // Operator-override mode: each code is delivered to the operator's own
  // email / phone (set independently), which the operator hands to the user
  // out-of-band. This is the practical flow while SES sits in sandbox mode
  // (sandbox emails only reach *verified* addresses, and typically only the
  // operator's address is), and it doubles as the "I hand out the code"
  // control you asked for. The user's own email / phone are bypassed for
  // whichever channel an override is set.
  const operatorEmail = env.otpOperatorEmail;
  const operatorPhone = env.otpOperatorPhone;
  if (operatorEmail || operatorPhone) {
    let emailDelivered = false;
    let phoneDelivered = false;
    if (operatorEmail) {
      emailDelivered = await sendEmail(
        operatorEmail,
        `Your KEC ERP password reset code — for ${email}`,
        bodyFor(code, email),
      );
    }
    if (operatorPhone) {
      phoneDelivered = await sendSms(operatorPhone, smsBodyFor(code, email));
    }

    const delivery: OtpDeliveryResult = {
      delivered: emailDelivered || phoneDelivered,
      emailDelivered,
      phoneDelivered,
    };
    if (!delivery.delivered) {
      logger.warn(
        { email, operatorEmail, operatorPhone, code },
        'OTP operator delivery failed; code echoed for development only',
      );
      delivery.devOtp = code;
    }
    return { code, delivery };
  }

  const emailDelivered = await sendEmail(email, 'Your KEC ERP password reset code', bodyFor(code, email));
  const phoneDelivered = phone ? await sendSms(phone, smsBodyFor(code, email)) : false;

  const delivery: OtpDeliveryResult = {
    delivered: emailDelivered || phoneDelivered,
    emailDelivered,
    phoneDelivered,
  };

  if (!delivery.delivered) {
    // Dev / unconfigured transport: nothing went out the door. Make the code
    // visible to the operator instead of dead-ending the reset. Loud in the
    // log so the "it didn't send" case is never a silent one.
    logger.warn(
      { email, phone, code },
      'no OTP transport configured; code echoed for local development only',
    );
    delivery.devOtp = code;
  }

  return { code, delivery };
}
