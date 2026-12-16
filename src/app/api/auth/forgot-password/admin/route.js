import logger from '@/lib/logger';
import { db } from '@/db';
import { principal } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { apiResponse, apiError } from '@/lib/api-utils';
import { PasswordResetService } from '@/services/identity/PasswordResetService';
import { NextResponse } from 'next/server';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body?.email || '').trim().toLowerCase();

    if (!email || !EMAIL_REGEX.test(email)) {
      return apiError('Valid email is required', 400);
    }

    const result = await PasswordResetService.requestPasswordReset({
      req,
      userType: 'admin',
      normalizedId: email,
      lookupAccount: async (id) => {
        const admin = await db.query.principal.findFirst({
          where: eq(principal.email, id),
          columns: {
            email: true
          }
        });

        if (!admin) {
          return { eligible: false };
        }
        return { eligible: true, email: admin.email };
      },
      subject: 'KUCET Admin Password Reset Request',
      title: 'Admin Password Reset Request',
      bodyHtml: `
        <p>Dear Administrator,</p>
        <p>A request has been received to reset the password for your KUCET College Portal account.</p>
        <p>Please use the button below to securely reset your password.</p>
      `,
      bodyTextBuilder: (resetLink) => `Dear Administrator,

A request has been received to reset the password for your KUCET College Portal account.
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
    return apiResponse({ message: 'If an account with those details exists, a password reset link has been sent.' });
  }
}
