import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { db } from '@/db';
import { otpCodes } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { sendInstitutionalEmail, EMAIL_CATEGORIES } from '@/lib/email';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req) {
  try {
    const ipLimit = await checkRateLimit(getTieredKey(req, 'staff_reg_send_otp_ip'), 5, 900, { failClosed: true });
    if (!ipLimit.success) {
      return NextResponse.json(
        { success: false, message: 'Too many OTP requests. Please try again later.' },
        { status: 429, headers: { 'Retry-After': '900' } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { email } = body;

    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return NextResponse.json({ success: false, message: 'Valid email is required.' }, { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();

    const acctLimit = await checkRateLimit(`staff_reg_send_otp_email:${cleanEmail}`, 3, 900, { failClosed: true });
    if (!acctLimit.success) {
      return NextResponse.json(
        { success: false, message: 'Too many OTP requests for this email. Please try again later.' },
        { status: 429, headers: { 'Retry-After': '900' } }
      );
    }

    // Cryptographically secure 6-digit OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    // Delete existing OTPs for this email to prevent spam buildup
    await db.delete(otpCodes).where(eq(otpCodes.identifier, cleanEmail));

    // Store new OTP
    await db.insert(otpCodes).values({
      identifier: cleanEmail,
      otp_code: otp,
      expires_at: expiresAt,
    });

    // Send email and check provider result
    const emailResult = await sendInstitutionalEmail({
      to: cleanEmail,
      subject: 'Staff Registration - Email Verification OTP',
      title: 'Email Verification',
      bodyHtml: `<p>Please use the following One-Time Password (OTP) to verify your email address for staff registration. This code will expire in 15 minutes.</p>
                 <div style="font-size: 24px; font-weight: bold; letter-spacing: 4px; padding: 12px; background: #f3f4f6; text-align: center; border-radius: 6px; margin: 20px 0;">
                   ${otp}
                 </div>`,
      bodyText: `Your OTP for staff registration is: ${otp}. It will expire in 15 minutes.`,
      category: EMAIL_CATEGORIES.AUTH_OTP,
    });

    if (!emailResult || emailResult.success === false) {
      logger.error({ reason: emailResult?.message }, '[SEND_OTP_ERROR] Email provider returned failure');
      return NextResponse.json({ success: false, message: 'Unable to send OTP email. Please try again later.' }, { status: 502 });
    }

    return NextResponse.json({ success: true, message: 'OTP sent successfully.' });
  } catch (error) {
    logger.error({ err: error.message }, '[SEND_OTP_ERROR]');
    return NextResponse.json({ success: false, message: 'Unable to send OTP. Please try again.' }, { status: 500 });
  }
}
