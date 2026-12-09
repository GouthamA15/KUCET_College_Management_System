import QRCode from 'qrcode';
import { getPublicBaseUrl } from '@/lib/public-url';

/**
 * Resolves the canonical public URL for the online admission form (`/admission`).
 * Dynamically fetches the base domain from environment variables so that QR codes
 * automatically point to the active environment (localhost in dev, production domain in prod).
 *
 * Priority:
 * 1. Explicit override (if passed)
 * 2. Runtime `process.env['NEXT_PUBLIC_BASE_URL']` (bracket lookup avoids build-time static replacement)
 * 3. Runtime `process.env['APP_URL']` / `process.env['NEXT_PUBLIC_APP_URL']`
 * 4. `getPublicBaseUrl()` canonical helper fallback
 *
 * @param {string|null} explicitBaseUrl Optional base URL override
 * @returns {string} Full URL ending with `/admission`
 */
export function getAdmissionFormUrl(explicitBaseUrl = null) {
  let rawBase = explicitBaseUrl;

  if (!rawBase) {
    const runtimeEnv = process.env;
    rawBase =
      runtimeEnv['NEXT_PUBLIC_BASE_URL'] ||
      runtimeEnv['APP_URL'] ||
      runtimeEnv['NEXT_PUBLIC_APP_URL'] ||
      getPublicBaseUrl();
  }

  let trimmed = String(rawBase || 'http://localhost:3000').trim().replace(/\/+$/, '');
  if (!trimmed) {
    trimmed = 'http://localhost:3000';
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(trimmed);
    trimmed = `${isLocal ? 'http://' : 'https://'}${trimmed}`;
  }

  if (trimmed.includes('localhost') && trimmed.startsWith('https://')) {
    trimmed = trimmed.replace('https://', 'http://');
  }

  return `${trimmed}/admission`;
}

/**
 * Generates a crisp black-on-white PNG Data URL QR code pointing to the online admission portal.
 *
 * @param {string|null} explicitBaseUrl Optional base URL override
 * @returns {Promise<{ url: string, dataUrl: string }>}
 */
export async function generateAdmissionQrDataUrl(explicitBaseUrl = null) {
  const url = getAdmissionFormUrl(explicitBaseUrl);
  const dataUrl = await QRCode.toDataURL(url, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 360,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
  return { url, dataUrl };
}

/**
 * Generates a crisp black-on-white PNG Buffer QR code for embedding into OpenXML (.docx) documents.
 *
 * @param {string|null} explicitBaseUrl Optional base URL override
 * @returns {Promise<{ url: string, buffer: Buffer }>}
 */
export async function generateAdmissionQrBuffer(explicitBaseUrl = null) {
  const url = getAdmissionFormUrl(explicitBaseUrl);
  const buffer = await QRCode.toBuffer(url, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 360,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
  return { url, buffer };
}
