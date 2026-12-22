import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { PublicAttendanceBoardService, DEFAULT_PAGE_SIZE } from '@/services/attendance/PublicAttendanceBoardService';
import {
  verifyTurnstileToken,
  isTurnstileConfigured,
  TURNSTILE_STATUS,
} from '@/lib/security/turnstile';
import logger from '@/lib/logger';

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
};

const TURNSTILE_ACTION = 'notice_board_attendance';

const academicYearSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(\d{2}|\d{4})$/, 'Academic year must be formatted as YYYY-YY or YYYY-YYYY')
  .refine((val) => {
    const [startStr, endStr] = val.split('-');
    const startYear = parseInt(startStr, 10);
    const endYear = parseInt(endStr, 10);
    if (!Number.isFinite(startYear) || !Number.isFinite(endYear)) return false;
    if (endStr.length === 2) {
      return (startYear + 1) % 100 === endYear;
    }
    return startYear + 1 === endYear;
  }, 'Academic year end must be the year following start year');

const querySchema = z.object({
  branch: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9_-]+$/).optional(),
  semester: z.coerce.number().int().min(1).max(8).optional(),
  academic_year: academicYearSchema.optional(),
  search: z.string().trim().max(80).optional().default(''),
  page: z.coerce.number().int().min(1).max(500).optional().default(1),
});

const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_SEC = 60;
const SUSPICIOUS_THRESHOLD_REMAINING = 10; // Trigger CAPTCHA when <=10 req left in 60s window

/**
 * Extracts a client IP safely from standard proxy headers.
 * Uses only the first hop address when present.
 */
function extractClientIp(request) {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.split(',')[0].trim();
  const realIp = request.headers.get('x-real-ip');
  if (realIp) return realIp.split(',')[0].trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return null;
}

/**
 * GET /api/public/notice-board/attendance
 * Public, read-only attendance board endpoint.
 * - Zero authentication required for normal visitors.
 * - Fail-closed rate limiting (30 req / 60s per tiered IP+UA key).
 * - Suspicious traffic (<= 10 remaining in window) MUST pass Cloudflare Turnstile Siteverify.
 * - If CAPTCHA is mandatory and Turnstile config is missing, FAILS CLOSED (503).
 * - PII-minimized response (no DB IDs, emails, phones, DOB, addresses, APAAR, session dates).
 */
export async function GET(request) {
  try {
    const rlKey = getTieredKey(request, 'public_notice_board_attendance');
    const rateCheck = await checkRateLimit(rlKey, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_SEC, { failClosed: true });

    if (!rateCheck.success) {
      return NextResponse.json(
        {
          success: false,
          error: 'Too many requests. Please wait a moment and try again.',
          code: 'RATE_LIMITED',
        },
        {
          status: 429,
          headers: { ...NO_CACHE_HEADERS, 'Retry-After': String(RATE_LIMIT_WINDOW_SEC) },
        }
      );
    }

    const { searchParams } = new URL(request.url);
    const parsed = querySchema.safeParse({
      branch: searchParams.get('branch') || undefined,
      semester: searchParams.get('semester') || undefined,
      academic_year: searchParams.get('academic_year') || undefined,
      search: searchParams.get('search') || '',
      page: searchParams.get('page') || 1,
    });

    if (!parsed.success) {
      const invalidFields = [...new Set(parsed.error.issues.map((i) => i.path.join('.')).filter(Boolean))];
      logger.warn({ invalidFields }, '[PUBLIC_NOTICE_BOARD_INVALID_QUERY]');
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid query parameters.',
          code: 'INVALID_QUERY',
          ...(invalidFields.length > 0 ? { fields: invalidFields } : {}),
        },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const { branch, semester, academic_year, search, page } = parsed.data;

    // Suspicious-activity CAPTCHA gate:
    // Normal visitors are NOT challenged. When remaining quota drops to <= 10,
    // server-side Turnstile verification becomes mandatory and FAILS CLOSED if misconfigured.
    const isSuspicious =
      typeof rateCheck.remaining === 'number' &&
      rateCheck.remaining <= SUSPICIOUS_THRESHOLD_REMAINING;

    if (isSuspicious) {
      if (!isTurnstileConfigured()) {
        logger.error('[NOTICE_BOARD_CAPTCHA] Verification required but TURNSTILE_SECRET_KEY is missing (failing closed)');
        return NextResponse.json(
          {
            success: false,
            error: 'Additional verification is temporarily unavailable. Please try again later.',
            code: 'CAPTCHA_UNAVAILABLE',
          },
          { status: 503, headers: NO_CACHE_HEADERS }
        );
      }

      // Accept Turnstile token strictly via header so tokens never appear in URLs/access logs
      const captchaToken = request.headers.get('x-turnstile-token') || '';

      const publicSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || null;

      if (!captchaToken) {
        return NextResponse.json(
          {
            success: false,
            error: 'Additional verification required due to high request volume.',
            code: 'CAPTCHA_REQUIRED',
            siteKey: publicSiteKey,
            action: TURNSTILE_ACTION,
          },
          { status: 429, headers: NO_CACHE_HEADERS }
        );
      }

      const verifyRes = await verifyTurnstileToken({
        token: captchaToken,
        remoteIp: extractClientIp(request),
        expectedAction: TURNSTILE_ACTION,
      });

      if (!verifyRes.ok) {
        if (verifyRes.status === TURNSTILE_STATUS.CONFIGURATION_ERROR) {
          return NextResponse.json(
            {
              success: false,
              error: 'Additional verification is temporarily unavailable. Please try again later.',
              code: 'CAPTCHA_UNAVAILABLE',
            },
            { status: 503, headers: NO_CACHE_HEADERS }
          );
        }

        if (verifyRes.status === TURNSTILE_STATUS.PROVIDER_UNAVAILABLE) {
          return NextResponse.json(
            {
              success: false,
              error: 'Verification service could not be reached. Please try again shortly.',
              code: 'CAPTCHA_PROVIDER_UNAVAILABLE',
              siteKey: publicSiteKey,
              action: TURNSTILE_ACTION,
            },
            { status: 503, headers: NO_CACHE_HEADERS }
          );
        }

        return NextResponse.json(
          {
            success: false,
            error:
              verifyRes.status === TURNSTILE_STATUS.EXPIRED_OR_REUSED
                ? 'Verification expired or was already used. Please complete the challenge again.'
                : 'Verification failed. Please complete the security challenge again.',
            code: 'CAPTCHA_REQUIRED',
            reason: verifyRes.status,
            siteKey: publicSiteKey,
            action: TURNSTILE_ACTION,
          },
          { status: 403, headers: NO_CACHE_HEADERS }
        );
      }
    }

    const data = await PublicAttendanceBoardService.getClassAttendanceBoard({
      branch,
      semester,
      academicYear: academic_year,
      search,
      page,
      pageSize: DEFAULT_PAGE_SIZE,
    });

    return NextResponse.json(
      {
        success: true,
        data,
      },
      { status: 200, headers: NO_CACHE_HEADERS }
    );
  } catch (error) {
    logger.error({ err: error?.message }, '[PUBLIC_NOTICE_BOARD_ATTENDANCE_ERROR]');
    return NextResponse.json(
      { success: false, error: 'Unable to load attendance board at this time.' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
