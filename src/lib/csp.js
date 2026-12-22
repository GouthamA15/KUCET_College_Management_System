/**
 * Canonical Content Security Policy (CSP) Builder & Cryptographic Nonce Generator.
 *
 * Production policy strictly prohibits both 'unsafe-inline' and 'unsafe-eval' in script-src,
 * enforcing per-request cryptographic nonces injected via proxy middleware.
 */

export function generateCspNonce() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

export function buildCspHeader({
  nonce = null,
  isDev = process.env.NODE_ENV !== 'production',
  baseUrl = process.env.NEXT_PUBLIC_BASE_URL,
} = {}) {
  let dynamicOrigin = '';
  let dynamicImgHost = '';
  if (baseUrl) {
    try {
      const parsed = new URL(baseUrl);
      dynamicOrigin = ` ${parsed.host} wss://${parsed.host}`;
      dynamicImgHost = ` ${parsed.host}`;
    } catch {
      // Intentionally ignore invalid or incomplete URLs during build/test environments
    }
  }

  const devConnectSrc = isDev ? ' localhost:4000 ws://localhost:4000' : '';
  const scriptSrcEval = isDev ? " 'unsafe-eval'" : '';
  const nonceDirective = nonce ? ` 'nonce-${nonce}'` : '';

  return `
    default-src 'self';
    script-src 'self'${nonceDirective}${scriptSrcEval} https://static.cloudflareinsights.com https://challenges.cloudflare.com;
    worker-src 'self' blob:;
    child-src 'self' blob: https://challenges.cloudflare.com;
    frame-src 'self' https://challenges.cloudflare.com;
    style-src 'self' 'unsafe-inline';
    img-src 'self' blob: data: res.cloudinary.com *.cloudinary.com *.s3.amazonaws.com *.r2.dev *.tailf6b4a7.ts.net *.onrender.com *.trycloudflare.com${dynamicImgHost};
    font-src 'self' data:;
    object-src 'none';
    base-uri 'self';
    form-action 'self';
    frame-ancestors 'none';
    connect-src 'self' https://cloudflareinsights.com https://challenges.cloudflare.com res.cloudinary.com *.cloudinary.com *.s3.amazonaws.com *.r2.dev *.sentry.io *.supabase.co wss://*.supabase.co login.kucet.ac.in *.kucet.ac.in wss://*.kucet.ac.in *.tailf6b4a7.ts.net wss://*.tailf6b4a7.ts.net *.onrender.com wss://*.onrender.com *.trycloudflare.com wss://*.trycloudflare.com${dynamicOrigin}${devConnectSrc};
  `.replace(/\s{2,}/g, ' ').trim();
}
