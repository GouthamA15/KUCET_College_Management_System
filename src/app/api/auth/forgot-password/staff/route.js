import logger from '@/lib/logger';
import { db } from '@/db';
import { passwordResetTokens } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { getBaseUrl, sendInstitutionalEmail, EMAIL_CATEGORIES } from '@/lib/email';
import { apiResponse, apiError } from '@/lib/api-utils';
import { checkRateLimit } from '@/lib/rate-limit';
import { NextResponse } from 'next/server';
import crypto from 'crypto';

export async function POST(req) {
  // ─── FIX #12: Rate limiting (3 per 15 min per IP) ───
  try {
    let clientIp = req.ip;
    if (!clientIp) {
      const xff = req.headers.get('x-forwarded-for');
      clientIp = xff ? xff.split(',')[0].trim() : `anon-${crypto.randomBytes(4).toString('hex')}`;
    }

    const rateCheck = await checkRateLimit(`forgot_pwd_staff:${clientIp}`, 3, 900, { failClosed: true }); // 3 per 15 min
    if (!rateCheck.success) {
      const retryAfter = rateCheck.resetIn || rateCheck.ttl || rateCheck.reset || 900;
      return NextResponse.json(
        { message: 'If an account with this email exists, a password reset link has been sent.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }

    const { email } = await req.json();
    if (!email) {
      return apiError('Email is required', 400);
    }

    const { staffAccounts } = await import('@/db/schema');
    const staffAccount = await db.query.staffAccounts.findFirst({
      where: eq(staffAccounts.email, email),
      columns: {
        email: true,
        account_status: true
      }
    });

    if (staffAccount && staffAccount.account_status === 'PENDING_ACTIVATION') {
      return apiError('This account is pending activation. Please check your email for the activation link.', 403);
    }

    const staff = await db.query.staffAccounts.findFirst({
      where: eq(staffAccounts.email, email),
      columns: {
        email: true
      }
    });

    // SECURITY: Do NOT reveal whether the account exists or not unless it's a specific activation block.
    const GENERIC_OK = apiResponse({ message: 'If an account with this email exists, a password reset link has been sent.' });

    if (!staff && !staffAccount) return GENERIC_OK;

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const now = new Date();
    const expires_at = new Date(now.getTime() + 60 * 60 * 1000); // 60 minutes

    await db.insert(passwordResetTokens).values({
      token_hash: tokenHash,
      user_id: email,
      user_type: 'staff',
      expires_at: expires_at,
      used_at: null
    });

    const baseUrl = getBaseUrl();
    const resetLink = `${baseUrl}/reset-password/${token}`;

    const subject = 'KUCET Staff Password Reset Request';
    const title = 'Staff Password Reset Request';

    const bodyHtml = `
      <p>Dear Staff Member,</p>
      <p>A request has been received to reset the password for your KUCET College Portal account.</p>
      <p>Please use the button below to securely reset your password.</p>
    `;

    const bodyText = `Dear Staff Member,

A request has been received to reset the password for your KUCET College Portal account.
Please use the link below to securely reset your password:

${resetLink}

If you did not initiate this request, please ignore this email or contact the administration immediately.`;

    await sendInstitutionalEmail({
      to: staff.email,
      subject,
      title,
      bodyHtml,
      bodyText,
      action: {
        url: resetLink,
        label: 'Reset Password',
        expiresIn: '60 minutes'
      },
      category: EMAIL_CATEGORIES.PASSWORD_RECOVERY,
    });

    return GENERIC_OK;
  } catch (error) {
    logger.error('FORGOT PASSWORD ERROR:', error);
    // SECURITY: Generic 200 on errors too — never expose internals
    return apiResponse({ message: 'If an account with this email exists, a password reset link has been sent.' });
  }
}
