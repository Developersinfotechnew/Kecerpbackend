/**
 * One-off SES SMTP credential test for the OTP delivery path.
 *
 * Sends a real mail from MAIL_FROM to the same (verified) identity so it
 * passes even while the account is in SES sandbox mode. Run from backend/:
 *
 *   node scripts/test-ses-credentials.mjs
 *
 * Output is masked on purpose — no credentials are printed.
 */
import 'dotenv/config';
import nodemailer from 'nodemailer';

const host = (process.env.AWS_SES_ENDPOINT || '').replace(/^https?:\/\//, '') || 'email-smtp.ap-south-1.amazonaws.com';
const user = process.env.AWS_SES_ACCESS_KEY_ID || '';
const pass = process.env.AWS_SES_SECRET_ACCESS_KEY || '';
const from = process.env.MAIL_FROM || 'KEC ERP <Developersinfotech@gmail.com>';
// The verified identity itself is always an allowed recipient in sandbox.
const to = (from.match(/<([\w.+-]+@[\w.-]+)>/) || [null, from])[0] || from;

if (!user || !pass) {
  console.error('Missing AWS_SES_ACCESS_KEY_ID or AWS_SES_SECRET_ACCESS_KEY in backend/.env — fill both before running.');
  process.exit(1);
}

const transporter = nodemailer.createTransport({
  host,
  port: 465,
  secure: true,
  auth: { user, pass },
});

try {
  const info = await transporter.sendMail({
    from,
    to,
    subject: 'KEC ERP — SES credential test',
    text: [
      'This is a one-off test mail proving the KEC ERP backend can reach',
      'Amazon SES SMTP with the credentials in backend/.env.',
      '',
      `  host   : ${host}:465`,
      `  user   : ${user.slice(0, 4)}…${user.slice(-4)}`,
      '  password: [not printed]',
      `  from   : ${from}`,
      `  to     : ${to}`,
      '',
      'If you are reading this, SES sending works end to end.',
    ].join('\n'),
  });
  console.log(`OK — SES test mail accepted. messageId=${info.messageId}`);
} catch (err) {
  // Only print the error line, never credentials.
  const msg = (err && err.message) || String(err);
  const code = err && err.code ? err.code : '';
  const respCode = err && err.responseCode ? err.responseCode : '';
  console.error(`FAILED — ${code ? code + ': ' : ''}${msg}${respCode ? ' (SMTP ' + respCode + ')' : ''}`);
  process.exit(2);
}
