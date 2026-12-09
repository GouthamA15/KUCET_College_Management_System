import { describe, it, expect } from 'vitest';
import nextConfig from '@/../next.config.mjs';
import { buildCspHeader, generateCspNonce } from '@/lib/csp';
import proxy from '@/proxy';

describe('SEC-08: Content Security Policy Hardening & Nonce Verification Suite', () => {
  it('omits both unsafe-inline and unsafe-eval from production script-src in next.config.mjs fallback CSP', async () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const headers = await nextConfig.headers();
      const apiFallback = headers.find((h) => h.source.includes('api'));
      expect(apiFallback).toBeDefined();

      const csp = apiFallback.headers.find((h) => h.key === 'Content-Security-Policy')?.value;
      expect(csp).toBeDefined();

      const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src'));
      expect(scriptSrc).toBeDefined();
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(scriptSrc).not.toContain("'unsafe-eval'");
      expect(csp).not.toContain('localhost:4000');
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('generates unique per-request nonces and strict production CSP in proxy.js without unsafe-inline or unsafe-eval', async () => {
    const originalEnv = process.env.NODE_ENV;
    const originalJwt = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = '0'.repeat(32);

      const makeReq = (pathname) => {
        const url = new URL(`http://localhost:3000${pathname}`);
        return {
          nextUrl: url,
          url: url.toString(),
          headers: new Headers(),
          cookies: { get: () => undefined },
        };
      };

      const res1 = await proxy(makeReq('/'));
      const res2 = await proxy(makeReq('/'));

      const csp1 = res1.headers.get('Content-Security-Policy');
      const csp2 = res2.headers.get('Content-Security-Policy');
      expect(csp1).toBeTruthy();
      expect(csp2).toBeTruthy();

      const scriptSrc1 = csp1.split(';').find((d) => d.trim().startsWith('script-src'));
      expect(scriptSrc1).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
      expect(scriptSrc1).not.toContain("'unsafe-inline'");
      expect(scriptSrc1).not.toContain("'unsafe-eval'");

      // Extract nonces and ensure they are cryptographically distinct per request
      const nonce1 = scriptSrc1.match(/'nonce-([^']+)'/)?.[1];
      const nonce2 = csp2.match(/'nonce-([^']+)'/)?.[1];
      expect(nonce1).toBeTruthy();
      expect(nonce2).toBeTruthy();
      expect(nonce1).not.toBe(nonce2);

      // Verify essential integrations remain allowed
      expect(csp1).toContain('res.cloudinary.com');
      expect(csp1).toContain('*.supabase.co');
      expect(csp1).toContain('wss://*.supabase.co');
      expect(csp1).toContain('https://static.cloudflareinsights.com');
      expect(csp1).not.toContain('localhost:4000');
    } finally {
      process.env.NODE_ENV = originalEnv;
      process.env.JWT_SECRET = originalJwt;
    }
  });

  it('buildCspHeader permits localhost:4000 and unsafe-eval ONLY in development mode', () => {
    const devCsp = buildCspHeader({ nonce: generateCspNonce(), isDev: true });
    const devScriptSrc = devCsp.split(';').find((d) => d.trim().startsWith('script-src'));
    expect(devCsp).toContain('localhost:4000');
    expect(devScriptSrc).toContain("'unsafe-eval'");
    expect(devScriptSrc).not.toContain("'unsafe-inline'");
  });
});
