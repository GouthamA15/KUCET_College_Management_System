import { db } from '@/db';
import { staffRegistrationRequests, staffOnboardingEmailJobs, auditLogs } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { wrapHandler, apiError } from '@/lib/api-utils';
import { StaffOnboardingDeliveryService, MAX_DELIVERY_ATTEMPTS } from '@/services/identity/StaffOnboardingDeliveryService';
import { z } from 'zod';

const rejectSchema = z.object({
  rejectionReason: z.string().trim().min(5, 'Rejection reason must be at least 5 characters'),
});

export const POST = wrapHandler({
  auth: 'admin',
  schema: rejectSchema,
  handler: async (req, { data, user, context }) => {
    const params = await context?.params;
    let requestId = parseInt(params?.id, 10);
    if (isNaN(requestId)) {
      const pathname = req.nextUrl?.pathname || new URL(req.url, 'http://localhost').pathname;
      const segments = pathname.split('/').filter(Boolean);
      const rejectIdx = segments.indexOf('reject');
      if (rejectIdx > 0) {
        requestId = parseInt(segments[rejectIdx - 1], 10);
      }
    }

    if (isNaN(requestId) || requestId <= 0) {
      return apiError('Invalid request ID', 400);
    }

    const adminId = user?.id || user?.adminId;
    const ipAddress = context?.ip || '127.0.0.1';

    const txResult = await db.transaction(async (tx) => {
      const [request] = await tx
        .select()
        .from(staffRegistrationRequests)
        .where(eq(staffRegistrationRequests.id, requestId))
        .for('update');

      if (!request) {
        throw Object.assign(new Error('Registration request not found'), { statusCode: 404 });
      }

      if (request.status !== 'PENDING') {
        throw Object.assign(
          new Error(`Request has already been processed (Current status: ${request.status})`),
          { statusCode: 409 }
        );
      }

      await tx.update(staffRegistrationRequests)
        .set({
          status: 'REJECTED',
          rejection_reason: data.rejectionReason,
          processed_at: new Date(),
          processed_by_admin_id: adminId,
        })
        .where(eq(staffRegistrationRequests.id, requestId));

      const [jobInsert] = await tx.insert(staffOnboardingEmailJobs).values({
        registration_request_id: requestId,
        staff_account_id: null,
        job_type: 'REJECTION_NOTICE',
        recipient_email: request.email,
        recipient_name: request.name,
        assigned_role: request.requested_role,
        rejection_reason: data.rejectionReason,
        status: 'PENDING',
        attempt_count: 0,
        max_attempts: MAX_DELIVERY_ATTEMPTS,
      });

      await tx.insert(auditLogs).values({
        user_id: adminId,
        user_type: 'admin',
        action: 'STAFF_REGISTRATION_REJECTED',
        target_type: 'staff_registration_requests',
        target_id: String(requestId),
        payload_after: {
          reason: data.rejectionReason,
          email_job_id: jobInsert.insertId,
        },
        ip_address: ipAddress,
      });

      return { jobId: jobInsert.insertId };
    });

    const delivery = await StaffOnboardingDeliveryService.attemptJobDelivery(txResult.jobId, { ipAddress });

    // Realtime Broadcast
    try {
      const { broadcastUpdate } = await import('@/lib/sse');
      await broadcastUpdate('STAFF_REGISTRATION_REJECTED', {
        id: requestId,
        status: 'REJECTED',
        rejection_reason: data.rejectionReason,
        delivery_status: delivery.status,
        delivery_last_error: delivery.error || null,
        processed_at: new Date().toISOString(),
      });
    } catch (_e) {
      // Non-blocking
    }

    if (!delivery.success) {
      return {
        success: true,
        emailSent: false,
        deliveryStatus: delivery.status,
        nextRetryAt: delivery.nextRetryAt || null,
        message: 'Request rejected, but rejection email failed to send. Automatic retry is scheduled.',
      };
    }

    return {
      success: true,
      emailSent: true,
      suppressed: Boolean(delivery.suppressed),
      deliveryStatus: delivery.status,
      message: 'Request rejected and notification email sent.',
    };
  },
});
