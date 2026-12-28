import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockLoggerError, mockLoggerWarn, mockLoggerInfo } = vi.hoisted(() => ({
  mockLoggerError: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerInfo: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  default: { error: mockLoggerError, warn: mockLoggerWarn, info: mockLoggerInfo },
  logger: { error: mockLoggerError, warn: mockLoggerWarn, info: mockLoggerInfo },
}));

import { verifyTurnstileToken, TURNSTILE_STATUS } from '@/lib/security/turnstile';

describe('verifyTurnstileToken', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TURNSTILE_SECRET_KEY = 'secret_test_key_never_logged';
    delete process.env.TURNSTILE_ALLOWED_HOSTNAMES;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('fails closed with configuration_error when TURNSTILE_SECRET_KEY is missing', async () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    const res = await verifyTurnstileToken({ token: 'some_token' });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(TURNSTILE_STATUS.CONFIGURATION_ERROR);
  });

  it('rejects missing or oversized tokens without calling Cloudflare', async () => {
    global.fetch = vi.fn();
    expect((await verifyTurnstileToken({ token: '' })).status).toBe(TURNSTILE_STATUS.INVALID);
    expect((await verifyTurnstileToken({ token: 'a'.repeat(2050) })).status).toBe(TURNSTILE_STATUS.INVALID);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('accepts valid token when hostname and action match', async () => {
    process.env.TURNSTILE_ALLOWED_HOSTNAMES = 'cms.kucet.ac.in,localhost';
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        hostname: 'cms.kucet.ac.in',
        action: 'notice_board_attendance',
      }),
    });

    const res = await verifyTurnstileToken({
      token: 'valid_token_abc',
      remoteIp: '203.0.113.10',
      expectedAction: 'notice_board_attendance',
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(TURNSTILE_STATUS.VERIFIED);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const body = global.fetch.mock.calls[0][1].body;
    expect(body).toContain('idempotency_key=');
    expect(body).toContain('remoteip=203.0.113.10');
  });

  it('returns expired_or_reused for timeout-or-duplicate', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: false,
        'error-codes': ['timeout-or-duplicate'],
      }),
    });

    const res = await verifyTurnstileToken({ token: 'reused_token_xyz' });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(TURNSTILE_STATUS.EXPIRED_OR_REUSED);
  });

  it('rejects hostname mismatch and never logs secret or full token', async () => {
    process.env.TURNSTILE_ALLOWED_HOSTNAMES = 'cms.kucet.ac.in';
    const token = 'super_unique_secret_token_987654321';
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        hostname: 'evil.example.com',
      }),
    });

    const res = await verifyTurnstileToken({ token });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(TURNSTILE_STATUS.INVALID);

    const allLogs = JSON.stringify([
      mockLoggerError.mock.calls,
      mockLoggerWarn.mock.calls,
      mockLoggerInfo.mock.calls,
    ]);
    expect(allLogs.includes('secret_test_key_never_logged')).toBe(false);
    expect(allLogs.includes(token)).toBe(false);
  });

  it('rejects action mismatch', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        hostname: 'cms.kucet.ac.in',
        action: 'other_action',
      }),
    });

    const res = await verifyTurnstileToken({
      token: 'tok',
      expectedAction: 'notice_board_attendance',
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(TURNSTILE_STATUS.INVALID);
  });

  it('returns provider_unavailable on non-OK response or network timeout', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 502 });
    expect((await verifyTurnstileToken({ token: 'tok' })).status).toBe(TURNSTILE_STATUS.PROVIDER_UNAVAILABLE);

    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    global.fetch = vi.fn().mockRejectedValue(abortErr);
    expect((await verifyTurnstileToken({ token: 'tok' })).status).toBe(TURNSTILE_STATUS.PROVIDER_UNAVAILABLE);
  });
});
