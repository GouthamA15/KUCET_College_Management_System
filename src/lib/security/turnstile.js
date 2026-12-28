import crypto from 'crypto';
import logger from '@/lib/logger';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_TOKEN_LENGTH = 2048;
const DEFAULT_TIMEOUT_MS = 5000;

export const TURNSTILE_STATUS = Object.freeze({
  VERIFIED: 'verified',
  INVALID: 'invalid',
  EXPIRED_OR_REUSED: 'expired_or_reused',
  CONFIGURATION_ERROR: 'configuration_error',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
});

/**
 * Resolves the normalized list of allowed Turnstile hostnames from env config.
 * Uses TURNSTILE_ALLOWED_HOSTNAMES (comma-separated) when set.
 */
export function getAllowedTurnstileHostnames() {
  const raw = process.env.TURNSTILE_ALLOWED_HOSTNAMES;
  if (raw && typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
}

/**
 * Returns whether server-side Turnstile secret key is configured.
 * Never returns the secret value itself.
 */
export function isTurnstileConfigured() {
  return Boolean(process.env.TURNSTILE_SECRET_KEY && process.env.TURNSTILE_SECRET_KEY.trim());
}

/**
 * Verifies a Cloudflare Turnstile token server-side against Siteverify.
 *
 * Security invariants:
 * - Never trusts client-supplied success flags.
 * - Fails closed when TURNSTILE_SECRET_KEY is missing (`configuration_error`).
 * - Bounded fetch timeout to protect API workers.
 * - Never logs secret keys or full CAPTCHA tokens.
 *
 * @param {Object} params
 * @param {string} params.token - Turnstile response token from client widget
 * @param {string} [params.remoteIp] - Optional client IP forwarded safely
 * @param {string} [params.expectedAction] - Optional Turnstile action name to assert
 * @param {string[]} [params.allowedHostnames] - Optional override for hostname validation
 * @param {number} [params.timeoutMs] - Request timeout in ms (default 5000)
 * @returns {Promise<{ ok: boolean, status: string, errorCodes?: string[] }>}
 */
export async function verifyTurnstileToken({
  token,
  remoteIp = null,
  expectedAction = null,
  allowedHostnames = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim();

  if (!secretKey) {
    logger.error('[TURNSTILE_CONFIG_ERROR] TURNSTILE_SECRET_KEY is not configured');
    return {
      ok: false,
      status: TURNSTILE_STATUS.CONFIGURATION_ERROR,
    };
  }

  if (!token || typeof token !== 'string') {
    return {
      ok: false,
      status: TURNSTILE_STATUS.INVALID,
    };
  }

  const cleanToken = token.trim();
  if (cleanToken.length === 0 || cleanToken.length > MAX_TOKEN_LENGTH) {
    return {
      ok: false,
      status: TURNSTILE_STATUS.INVALID,
    };
  }

  const formData = new URLSearchParams();
  formData.append('secret', secretKey);
  formData.append('response', cleanToken);
  formData.append('idempotency_key', crypto.randomUUID());

  if (remoteIp && typeof remoteIp === 'string' && remoteIp !== 'unknown' && remoteIp !== 'anonymous') {
    formData.append('remoteip', remoteIp.trim());
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formData.toString(),
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!response.ok) {
      logger.warn({ httpStatus: response.status }, '[TURNSTILE_PROVIDER_ERROR] Non-OK response from Siteverify');
      return {
        ok: false,
        status: TURNSTILE_STATUS.PROVIDER_UNAVAILABLE,
      };
    }

    const data = await response.json().catch(() => null);
    if (!data || typeof data !== 'object') {
      logger.warn('[TURNSTILE_PROVIDER_ERROR] Invalid JSON payload from Siteverify');
      return {
        ok: false,
        status: TURNSTILE_STATUS.PROVIDER_UNAVAILABLE,
      };
    }

    const errorCodes = Array.isArray(data['error-codes']) ? data['error-codes'] : [];

    if (!data.success) {
      if (errorCodes.includes('timeout-or-duplicate')) {
        return {
          ok: false,
          status: TURNSTILE_STATUS.EXPIRED_OR_REUSED,
          errorCodes,
        };
      }
      logger.info({ errorCodes }, '[TURNSTILE_VERIFICATION_FAILED] Token rejected by Siteverify');
      return {
        ok: false,
        status: TURNSTILE_STATUS.INVALID,
        errorCodes,
      };
    }

    // Hostname verification (when configured)
    const effectiveAllowedHosts = Array.isArray(allowedHostnames)
      ? allowedHostnames.map((h) => h.trim().toLowerCase()).filter(Boolean)
      : getAllowedTurnstileHostnames();

    if (effectiveAllowedHosts.length > 0) {
      const returnedHostname = String(data.hostname || '').trim().toLowerCase();
      if (!returnedHostname || !effectiveAllowedHosts.includes(returnedHostname)) {
        logger.warn({ returnedHostname }, '[TURNSTILE_HOSTNAME_MISMATCH] Siteverify hostname not allowed');
        return {
          ok: false,
          status: TURNSTILE_STATUS.INVALID,
          errorCodes: ['hostname-mismatch'],
        };
      }
    }

    // Action verification (when requested)
    if (expectedAction) {
      const returnedAction = String(data.action || '').trim();
      if (returnedAction !== expectedAction) {
        logger.warn({ expectedAction, returnedAction }, '[TURNSTILE_ACTION_MISMATCH] Siteverify action mismatch');
        return {
          ok: false,
          status: TURNSTILE_STATUS.INVALID,
          errorCodes: ['action-mismatch'],
        };
      }
    }

    return {
      ok: true,
      status: TURNSTILE_STATUS.VERIFIED,
    };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    logger.warn({ isTimeout: isAbort, err: err?.message }, '[TURNSTILE_NETWORK_ERROR] Siteverify request failed');
    return {
      ok: false,
      status: TURNSTILE_STATUS.PROVIDER_UNAVAILABLE,
    };
  } finally {
    clearTimeout(timer);
  }
}
