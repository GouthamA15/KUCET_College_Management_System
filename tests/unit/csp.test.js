import { describe, it, expect } from 'vitest';
import nextConfig from '@/../next.config.mjs';

describe('SEC-08: Content Security Policy Hardening Suite', () => {
  it('does not include localhost:4000 or unsafe-eval in production CSP headers', async () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const headers = await nextConfig.headers();
      const catchAll = headers.find((h) => h.source === '/(.*)');
      expect(catchAll).toBeDefined();

      const csp = catchAll.headers.find((h) => h.key === 'Content-Security-Policy')?.value;
      expect(csp).toBeDefined();

      // Ensure no localhost:4000
      expect(csp).not.toContain('localhost:4000');

      // Ensure no 'unsafe-eval'
      expect(csp).not.toContain("'unsafe-eval'");
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('includes localhost:4000 and unsafe-eval in development mode for developer tooling', async () => {
    const originalEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      const headers = await nextConfig.headers();
      const catchAll = headers.find((h) => h.source === '/(.*)');
      const csp = catchAll.headers.find((h) => h.key === 'Content-Security-Policy')?.value;

      expect(csp).toContain('localhost:4000');
      expect(csp).toContain("'unsafe-eval'");
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });
});
