import { NextResponse } from 'next/server';
import { db } from '@/db';
import { otpCodes } from '@/db/schema';
import { eq, and } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';

export async function POST(req) {
  try {
    const ipLimit = await checkRateLimit(getTieredKey(req, 'staff_reg_verify_otp_ip'), 10, 900, { failClosed: true });
    if (!ipLimit.success) {
      return NextResponse.json(
        { success: false, message: 'Too many verification attempts. Please try again later.' },
        { status: 429, headers: { 'Retry-After': '900' } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { email, otp } = body;

    if (!email || !otp) {
      return NextResponse.json({ success: false, message: 'Email and OTP are required.' }, { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();

    const acctLimit = await checkRateLimit(`staff_reg_verify_otp_email:${cleanEmail}`, 6, 900, { failClosed: true });
    if (!acctLimit.success) {
      return NextResponse.json(
        { success: false, message: 'Too many invalid OTP attempts. Please request a new OTP later.' },
        { status: 429, headers: { 'Retry-After': '900' } }
      );
    }

    // Check OTP
    const existing = await db.select().from(otpCodes)
      .where(and(
        eq(otpCodes.identifier, cleanEmail),
        eq(otpCodes.otp_code, String(otp).trim())
      )).limit(1);

    if (existing.length === 0) {
      return NextResponse.json({ success: false, message: 'Invalid OTP.' }, { status: 400 });
    }

    const otpRecord = existing[0];
    if (new Date() > new Date(otpRecord.expires_at)) {
      await db.delete(otpCodes).where(eq(otpCodes.id, otpRecord.id));
      return NextResponse.json({ success: false, message: 'OTP has expired. Please request a new one.' }, { status: 400 });
    }

    // Success! Delete the OTP.
    await db.delete(otpCodes).where(eq(otpCodes.id, otpRecord.id));

    // Issue a short-lived cryptographically signed token proving this email is verified
    let jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      if (process.env.NODE_ENV === 'production') throw new Error('FATAL: JWT_SECRET must be set in production');
      jwtSecret = 'fallback-secret-do-not-use';
    }
    const secret = new TextEncoder().encode(jwtSecret);

    const verificationToken = await new SignJWT({ verifiedEmail: cleanEmail, purpose: 'staff_registration_email' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('2h')
      .sign(secret);

    return NextResponse.json({ success: true, verificationToken });
  } catch (error) {
    logger.error({ err: error.message }, '[VERIFY_OTP_ERROR]');
    return NextResponse.json({ success: false, message: 'Unable to verify OTP. Please try again.' }, { status: 500 });
  }
}
