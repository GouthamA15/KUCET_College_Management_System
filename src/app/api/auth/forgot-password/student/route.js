import logger from '@/lib/logger';
import { db } from '@/db';
import { students } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { apiResponse, apiError } from '@/lib/api-utils';
import { checkRateLimit } from '@/lib/rate-limit';
import { PasswordResetService, extractClientIp } from '@/services/identity/PasswordResetService';
import { NextResponse } from 'next/server';

const ROLLNO_REGEX = /^[A-Z0-9]{8,16}$/;

// Rate-limited neutral status endpoint — never leaks whether a roll number exists or is activated.
export async function GET(req) {
  try {
    const clientIp = extractClientIp(req);
    const rateCheck = await checkRateLimit(`forgot_pwd_status:${clientIp}`, 10, 900, { failClosed: true });
    if (!rateCheck.success) {
      return NextResponse.json(
        { is_email_verified: false, has_password_set: false },
        { status: 429, headers: { 'Retry-After': String(rateCheck.resetIn || 900) } }
      );
    }

    const { searchParams } = new URL(req.url);
    const rollno = searchParams.get('rollno');
    if (!rollno) {
      return apiError('Roll number is required', 400);
    }

    return apiResponse({
      is_email_verified: false,
      has_password_set: false,
      message: 'Submit the password reset form to receive instructions if your account is eligible.'
    });
  } catch (error) {
    logger.error('FORGOT PASSWORD STATUS ERROR:', error);
    return apiResponse({ is_email_verified: false, has_password_set: false });
  }
}

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const rollno = String(body?.rollno || '').trim().toUpperCase();

    if (!rollno || !ROLLNO_REGEX.test(rollno)) {
      return apiError('Valid roll number is required', 400);
    }

    const result = await PasswordResetService.requestPasswordReset({
      req,
      userType: 'student',
      normalizedId: rollno,
      lookupAccount: async (id) => {
        const student = await db.query.students.findFirst({
          where: eq(students.roll_no, id),
          columns: {
            email: true,
            password_hash: true,
            is_email_verified: true,
            student_status: true,
          }
        });

        if (!student || !student.is_email_verified || !student.email || student.student_status === 'DISCONTINUED') {
          return { eligible: false };
        }

        // Distinguish Initial Password Setup (verified email, never created a password)
        // from Forgot Password (existing permanent password).
        if (!student.password_hash) {
          return {
            eligible: true,
            email: student.email,
            customSubject: 'Complete Your KUCET Account Setup — Set Permanent Password',
            customTitle: 'Initial Password Setup',
            customActionLabel: 'Set Permanent Password',
            customBodyHtml: `
              <p>Dear Student,</p>
              <p>Your institutional email is verified, and your KUCET College Portal account is ready for permanent password setup.</p>
              <p>Please use the button below to create your permanent password and complete your account onboarding.</p>
            `,
            customBodyTextBuilder: (setupLink) => `Dear Student,

Your institutional email is verified, and your KUCET College Portal account is ready for permanent password setup.
Please use the link below to create your permanent password and complete your account onboarding:

${setupLink}

If you did not initiate this request, please ignore this email or contact the administration immediately.`
          };
        }

        return { eligible: true, email: student.email };
      },
      subject: 'KUCET Password Reset Request',
      title: 'Password Reset Request',
      bodyHtml: `
        <p>Dear Student,</p>
        <p>You have requested to reset the password for your KUCET College Portal account.</p>
        <p>Please use the button below to securely reset your password.</p>
      `,
      bodyTextBuilder: (resetLink) => `Dear Student,

You have requested to reset the password for your KUCET College Portal account.
Please use the link below to securely reset your password:

${resetLink}

If you did not initiate this request, please ignore this email or contact the administration immediately.`
    });

    return NextResponse.json(result.body, {
      status: result.statusCode,
      headers: result.headers || {},
    });
  } catch (error) {
    logger.error('FORGOT PASSWORD ERROR:', error);
    return apiResponse({
      message: 'If an account with those details exists, a password reset link has been sent.'
    });
  }
}
