import logger from '@/lib/logger';
import { db } from '@/db';
import { staffAccounts } from '@/db/schema';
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
      userType: 'staff',
      normalizedId: email,
      lookupAccount: async (id) => {
        const staffAccount = await db.query.staffAccounts.findFirst({
          where: eq(staffAccounts.email, id),
          columns: {
            email: true,
            account_status: true
          }
        });

        if (!staffAccount || staffAccount.account_status !== 'ACTIVE') {
          return { eligible: false };
        }
        return { eligible: true, email: staffAccount.email };
      },
      subject: 'KUCET Staff Password Reset Request',
      title: 'Staff Password Reset Request',
      bodyHtml: `
        <p>Dear Staff Member,</p>
        <p>A request has been received to reset the password for your KUCET College Portal account.</p>
        <p>Please use the button below to securely reset your password.</p>
      `,
      bodyTextBuilder: (resetLink) => `Dear Staff Member,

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
