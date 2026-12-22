import { wrapHandler } from '@/lib/api-utils';
import { StaffOnboardingDeliveryService } from '@/services/identity/StaffOnboardingDeliveryService';

/**
 * Admin-triggered batch processor for due PENDING / FAILED onboarding email jobs.
 * Safe to call repeatedly (idempotent job claiming).
 */
export const POST = wrapHandler({
  auth: 'admin',
  handler: async () => {
    const summary = await StaffOnboardingDeliveryService.processDueRetries({ limit: 25 });
    return {
      success: true,
      ...summary,
    };
  },
});
