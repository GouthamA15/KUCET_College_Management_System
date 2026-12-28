import { db } from '@/db';
import {
  staffRegistrationRequests,
  staffAccounts,
  staffOnboardingEmailJobs,
  auditLogs,
} from '@/db/schema';
import { eq, desc, and, inArray } from 'drizzle-orm';
import { wrapHandler, apiError } from '@/lib/api-utils';
import bcrypt from 'bcrypt';
import {
  generateInitialPassword,
  encryptTemporaryPassword,
  StaffOnboardingDeliveryService,
  MAX_DELIVERY_ATTEMPTS,
} from '@/services/identity/StaffOnboardingDeliveryService';

const SALT_ROUNDS = 12;

/**
 * Idempotent admin retry/resend endpoint for pending initial-password delivery
 * (or failed rejection notice delivery).
 * - Never creates duplicate staff accounts.
 * - Never overwrites credentials of an already-ACTIVE staff account.
 * - Reuses existing encrypted pending job if available; otherwise generates a fresh
 *   CSPRNG initial password and updates password_hash atomically before re-sending.
 */
export const POST = wrapHandler({
  auth: 'admin',
  handler: async (req, { user, context }) => {
    const params = await context?.params;
    let requestId = parseInt(params?.id, 10);
    if (isNaN(requestId)) {
      const pathname = req.nextUrl?.pathname || new URL(req.url, 'http://localhost').pathname;
      const segments = pathname.split('/').filter(Boolean);
      const resendIdx = segments.indexOf('resend-activation');
      if (resendIdx > 0) {
        requestId = parseInt(segments[resendIdx - 1], 10);
      }
    }

    if (isNaN(requestId) || requestId <= 0) {
      return apiError('Invalid request ID', 400);
    }

    const adminId = user?.id || user?.adminId;
    const ipAddress = context?.ip || '127.0.0.1';

    const prep = await db.transaction(async (tx) => {
      const [request] = await tx
        .select()
        .from(staffRegistrationRequests)
        .where(eq(staffRegistrationRequests.id, requestId))
        .for('update');

      if (!request) {
        throw Object.assign(new Error('Request not found'), { statusCode: 404 });
      }

      if (request.status === 'REJECTED') {
        const [existingJob] = await tx
          .select()
          .from(staffOnboardingEmailJobs)
          .where(
            and(
              eq(staffOnboardingEmailJobs.registration_request_id, requestId),
              eq(staffOnboardingEmailJobs.job_type, 'REJECTION_NOTICE')
            )
          )
          .orderBy(desc(staffOnboardingEmailJobs.created_at))
          .limit(1);

        if (existingJob && existingJob.status === 'SENT') {
          return { alreadySent: true, message: 'Rejection email was already delivered.' };
        }

        if (existingJob && existingJob.status !== 'EXHAUSTED') {
          await tx
            .update(staffOnboardingEmailJobs)
            .set({ status: 'PENDING', next_retry_at: null })
            .where(eq(staffOnboardingEmailJobs.id, existingJob.id));
          return { jobId: existingJob.id, jobType: 'REJECTION_NOTICE' };
        }

        const [newJob] = await tx.insert(staffOnboardingEmailJobs).values({
          registration_request_id: requestId,
          staff_account_id: null,
          job_type: 'REJECTION_NOTICE',
          recipient_email: request.email,
          recipient_name: request.name,
          assigned_role: request.requested_role,
          rejection_reason: request.rejection_reason || 'Institutional verification requirements were not met.',
          status: 'PENDING',
          attempt_count: 0,
          max_attempts: MAX_DELIVERY_ATTEMPTS,
        });

        return { jobId: newJob.insertId, jobType: 'REJECTION_NOTICE' };
      }

      if (request.status !== 'APPROVED') {
        throw Object.assign(new Error('Request is not approved or rejected.'), { statusCode: 400 });
      }

      const [account] = await tx
        .select()
        .from(staffAccounts)
        .where(eq(staffAccounts.email, request.email))
        .for('update');

      if (!account) {
        throw Object.assign(new Error('Staff account not found'), { statusCode: 404 });
      }

      if (account.account_status !== 'PENDING_ACTIVATION') {
        throw Object.assign(
          new Error('Account is already active or suspended. Use password reset instead.'),
          { statusCode: 409 }
        );
      }

      const [existingJob] = await tx
        .select()
        .from(staffOnboardingEmailJobs)
        .where(
          and(
            eq(staffOnboardingEmailJobs.staff_account_id, account.id),
            eq(staffOnboardingEmailJobs.job_type, 'APPROVAL_CREDENTIALS'),
            inArray(staffOnboardingEmailJobs.status, ['PENDING', 'FAILED'])
          )
        )
        .orderBy(desc(staffOnboardingEmailJobs.created_at))
        .limit(1);

      let targetJobId;
      if (existingJob && existingJob.encrypted_password) {
        // Reuse existing encrypted credential job without rotating password unnecessarily
        await tx
          .update(staffOnboardingEmailJobs)
          .set({ status: 'PENDING', next_retry_at: null })
          .where(eq(staffOnboardingEmailJobs.id, existingJob.id));
        targetJobId = existingJob.id;
      } else {
        // Regenerate fresh CSPRNG initial password and update hash atomically
        const freshPassword = generateInitialPassword();
        const freshHash = await bcrypt.hash(freshPassword, SALT_ROUNDS);
        const freshEncrypted = encryptTemporaryPassword(freshPassword);

        await tx
          .update(staffAccounts)
          .set({ password_hash: freshHash })
          .where(eq(staffAccounts.id, account.id));

        const [newJob] = await tx.insert(staffOnboardingEmailJobs).values({
          registration_request_id: request.id,
          staff_account_id: account.id,
          job_type: 'APPROVAL_CREDENTIALS',
          recipient_email: account.email,
          recipient_name: account.name,
          employee_id: account.employee_id,
          assigned_role: request.requested_role,
          encrypted_password: freshEncrypted,
          status: 'PENDING',
          attempt_count: 0,
          max_attempts: MAX_DELIVERY_ATTEMPTS,
        });
        targetJobId = newJob.insertId;
      }

      await tx.insert(auditLogs).values({
        user_id: adminId,
        user_type: 'admin',
        action: 'RESEND_INITIAL_PASSWORD_EMAIL',
        target_type: 'staff_accounts',
        target_id: String(account.id),
        payload_after: { requestId: request.id, email_job_id: targetJobId },
        ip_address: ipAddress,
      });

      return { jobId: targetJobId, jobType: 'APPROVAL_CREDENTIALS' };
    });

    if (prep.alreadySent) {
      return { success: true, emailSent: true, message: prep.message };
    }

    const delivery = await StaffOnboardingDeliveryService.attemptJobDelivery(prep.jobId, { ipAddress });

    if (!delivery.success) {
      return {
        success: true,
        emailSent: false,
        deliveryStatus: delivery.status,
        nextRetryAt: delivery.nextRetryAt || null,
        message: 'Email delivery failed again. Account remains inactive and automatic retry is scheduled.',
      };
    }

    return {
      success: true,
      emailSent: true,
      accountStatus: prep.jobType === 'APPROVAL_CREDENTIALS' ? 'ACTIVE' : undefined,
      deliveryStatus: delivery.status,
      message: prep.jobType === 'APPROVAL_CREDENTIALS'
        ? 'Initial password email delivered and staff account activated.'
        : 'Rejection notification email delivered.',
    };
  },
});
