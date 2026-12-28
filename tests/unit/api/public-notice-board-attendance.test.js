import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCheckRateLimit = vi.fn();
const mockGetClassAttendanceBoard = vi.fn();
const mockVerifyTurnstileToken = vi.fn();
const mockIsTurnstileConfigured = vi.fn();

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args) => mockCheckRateLimit(...args),
  getTieredKey: () => 'rl_test_key',
}));

vi.mock('@/services/attendance/PublicAttendanceBoardService', () => ({
  DEFAULT_PAGE_SIZE: 25,
  PublicAttendanceBoardService: {
    getClassAttendanceBoard: (...args) => mockGetClassAttendanceBoard(...args),
  },
}));

vi.mock('@/lib/security/turnstile', () => ({
  TURNSTILE_STATUS: {
    VERIFIED: 'verified',
    INVALID: 'invalid',
    EXPIRED_OR_REUSED: 'expired_or_reused',
    CONFIGURATION_ERROR: 'configuration_error',
    PROVIDER_UNAVAILABLE: 'provider_unavailable',
  },
  isTurnstileConfigured: () => mockIsTurnstileConfigured(),
  verifyTurnstileToken: (...args) => mockVerifyTurnstileToken(...args),
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET } from '@/app/api/public/notice-board/attendance/route';

describe('GET /api/public/notice-board/attendance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTurnstileConfigured.mockReturnValue(true);
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'site_key_public';
  });

  it('returns 200 with no-store headers for normal public visitors without CAPTCHA', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 29 });
    mockGetClassAttendanceBoard.mockResolvedValue({
      metadata: { branches: [{ code: 'CSE', name: 'CSE' }], semesters: [] },
      selected: { branch: 'CSE', semester: 3, academic_year: '2026-2027', is_current: true },
      students: [{ roll_no: '24567T0901', name: 'Alice', overall_percentage: 80 }],
      pagination: { page: 1, page_size: 25, total_items: 1, total_pages: 1 },
    });

    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&semester=3&page=1');
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(mockVerifyTurnstileToken).not.toHaveBeenCalled();
  });

  it('returns 429 when rate limited', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: false, remaining: 0 });
    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE');
    const res = await GET(req);
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.code).toBe('RATE_LIMITED');
  });

  it('accepts canonical YYYY-YY academic_year requests (CIVIL Sem 1, CSE Sem 1, CSE Sem 7)', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 29 });
    const urls = [
      'http://localhost:3000/api/public/notice-board/attendance?branch=CIVIL&academic_year=2026-27&semester=1&page=1',
      'http://localhost:3000/api/public/notice-board/attendance?branch=CSE&academic_year=2026-27&semester=1&page=1',
      'http://localhost:3000/api/public/notice-board/attendance?branch=CSE&academic_year=2026-27&semester=7&page=1',
      'http://localhost:3000/api/public/notice-board/attendance?branch=CSE&academic_year=2026-2027&semester=7&page=1',
    ];

    for (const url of urls) {
      mockGetClassAttendanceBoard.mockResolvedValueOnce({
        metadata: { branches: [{ code: 'CSE', name: 'CSE' }, { code: 'CIVIL', name: 'CIVIL' }], semesters: [] },
        selected: { branch: 'CSE', semester: 7, academic_year: '2026-27', is_current: true },
        students: [],
        pagination: { page: 1, page_size: 25, total_items: 0, total_pages: 0 },
      });
      const res = await GET(new Request(url));
      expect(res.status).toBe(200);
    }
    expect(mockGetClassAttendanceBoard).toHaveBeenCalledTimes(4);
  });

  it('returns 400 for invalid academic_year, branch, or semester', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 25 });
    const badUrls = [
      'http://localhost:3000/api/public/notice-board/attendance?academic_year=2026-99',
      'http://localhost:3000/api/public/notice-board/attendance?academic_year=26-27',
      'http://localhost:3000/api/public/notice-board/attendance?academic_year=2026-2028',
      'http://localhost:3000/api/public/notice-board/attendance?branch=CSE$DROP',
      'http://localhost:3000/api/public/notice-board/attendance?semester=99',
    ];
    for (const url of badUrls) {
      const res = await GET(new Request(url));
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe('INVALID_QUERY');
      expect(Array.isArray(json.fields)).toBe(true);
    }
  });

  it('returns 500 (not 400) when the attendance service throws a database error', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 25 });
    mockGetClassAttendanceBoard.mockRejectedValueOnce(new Error('DB connection lost'));
    const res = await GET(new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&academic_year=2026-27&semester=7&page=1'));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).not.toContain('DB connection lost');
  });

  it('returns 400 for invalid query parameters', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 25 });
    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?semester=99');
    const res = await GET(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('INVALID_QUERY');
  });

  it('fails closed (503) for suspicious traffic when Turnstile secret is missing', async () => {
    mockIsTurnstileConfigured.mockReturnValue(false);
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 5 });
    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&semester=3');
    const res = await GET(req);
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.code).toBe('CAPTCHA_UNAVAILABLE');
    expect(mockGetClassAttendanceBoard).not.toHaveBeenCalled();
  });

  it('returns 429 CAPTCHA_REQUIRED for suspicious traffic without token', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 5 });
    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&semester=3');
    const res = await GET(req);
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.code).toBe('CAPTCHA_REQUIRED');
    expect(json.siteKey).toBe('site_key_public');
  });

  it('ignores captcha_token query parameter and requires x-turnstile-token header', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 5 });
    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&semester=3&captcha_token=url_tok');
    const res = await GET(req);
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.code).toBe('CAPTCHA_REQUIRED');
    expect(mockVerifyTurnstileToken).not.toHaveBeenCalled();
  });

  it('allows suspicious traffic with valid Turnstile token via header', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 5 });
    mockVerifyTurnstileToken.mockResolvedValue({ ok: true, status: 'verified' });
    mockGetClassAttendanceBoard.mockResolvedValue({
      metadata: { branches: [], semesters: [] },
      selected: { branch: 'CSE', semester: 3, academic_year: '2026-2027', is_current: true },
      students: [],
      pagination: { page: 1, page_size: 25, total_items: 0, total_pages: 0 },
    });

    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&semester=3', {
      headers: { 'x-turnstile-token': 'valid_tok' },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(mockVerifyTurnstileToken).toHaveBeenCalledTimes(1);
  });

  it('rejects suspicious traffic with invalid or expired token (403)', async () => {
    mockCheckRateLimit.mockResolvedValue({ success: true, remaining: 5 });
    mockVerifyTurnstileToken.mockResolvedValue({ ok: false, status: 'expired_or_reused' });

    const req = new Request('http://localhost:3000/api/public/notice-board/attendance?branch=CSE&semester=3', {
      headers: { 'x-turnstile-token': 'stale_tok' },
    });
    const res = await GET(req);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe('CAPTCHA_REQUIRED');
    expect(json.reason).toBe('expired_or_reused');
    expect(mockGetClassAttendanceBoard).not.toHaveBeenCalled();
  });
});
