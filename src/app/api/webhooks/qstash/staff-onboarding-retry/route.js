import { NextResponse } from 'next/server';
import { verifySignatureAppRouter } from '@upstash/qstash/nextjs';
import { StaffOnboardingDeliveryService } from '@/services/identity/StaffOnboardingDeliveryService';
import logger from '@/lib/logger';

async function handler(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const jobId = Number(body?.jobId);

    if (!Number.isInteger(jobId) || jobId <= 0) {
      return NextResponse.json({ success: false, error: 'Valid jobId is required.' }, { status: 400 });
    }

    const result = await StaffOnboardingDeliveryService.attemptJobDelivery(jobId);

    if (!result.success && result.status === 'FAILED') {
      // Return 500 only if QStash should retry this webhook
      return NextResponse.json({ success: false, status: result.status, error: result.error }, { status: 500 });
    }

    return NextResponse.json({ success: result.success, status: result.status });
  } catch (err) {
    logger.error({ err: err?.message }, '[QSTASH_STAFF_ONBOARDING_RETRY_ERROR]');
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(req) {
  if (!process.env.QSTASH_TOKEN || !process.env.QSTASH_CURRENT_SIGNING_KEY) {
    return NextResponse.json(
      { success: false, error: 'QStash webhook is not configured.' },
      { status: 503 }
    );
  }
  const verified = verifySignatureAppRouter(handler);
  return verified(req);
}
