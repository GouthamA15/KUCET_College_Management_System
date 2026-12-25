import { withSentryConfig } from "@sentry/nextjs";
import { buildCspHeader } from "./src/lib/csp.js";

// Ensure Cloudflare Web Analytics origins remain explicitly auditable in static config:
// https://static.cloudflareinsights.com | https://cloudflareinsights.com


/** @type {import('next').NextConfig} */
const nextConfig = {
  /* config options here */
  output: 'standalone',
  compress: false, // Delegate compression to Nginx reverse proxy to eliminate Node ServerResponse listener overhead
  reactCompiler: true,
  // Fix Render OOM (Out of Memory) by disabling memory-heavy build steps & externalizing heavy Node packages
  productionBrowserSourceMaps: false,
  serverExternalPackages: [
    '@aws-sdk/client-s3',
    '@react-pdf/renderer',
    'jimp',
    'mysqldump',
    'mysql2',
    'docxtemplater',
    'pizzip',
    'web-push',
    'bcrypt',
    'pino',
    'pino-pretty',
    'ioredis',
    'archiver',
    'sharp',
    'xlsx-js-style',
  ],
  typescript: {
    ignoreBuildErrors: true,
  },
  experimental: {
    cpus: 2, // Explicitly limit worker processes during page collection & static generation to 2 (prevents 47 workers on Render/cloud runners from exceeding 8GB RAM)
    webpackBuildWorker: false,
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.s3.amazonaws.com',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.s3.*.amazonaws.com',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.r2.dev',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.onrender.com',
        pathname: '/**',
      },
    ],
  },
  async headers() {
    const fallbackCspHeader = buildCspHeader({
      nonce: null,
      isDev: process.env.NODE_ENV !== 'production',
      baseUrl: process.env.NEXT_PUBLIC_BASE_URL,
    });

    const securityHeaders = [
      {
        key: 'X-Content-Type-Options',
        value: 'nosniff',
      },
      {
        key: 'X-Frame-Options',
        value: 'DENY',
      },
      {
        key: 'X-XSS-Protection',
        value: '1; mode=block',
      },
      {
        key: 'Referrer-Policy',
        value: 'strict-origin-when-cross-origin',
      },
      {
        key: 'Permissions-Policy',
        value: 'camera=(self), microphone=(), geolocation=(self), browsing-topics=()',
      },
    ];

    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
      {
        source: '/reset-password/:path*',
        headers: [
          {
            key: 'Referrer-Policy',
            value: 'no-referrer',
          },
        ],
      },
      {
        // Static strict CSP fallback (no unsafe-inline / no unsafe-eval in production)
        // for API/static routes bypassed by src/proxy.js; dynamic HTML routes receive
        // per-request nonce CSP directly from src/proxy.js.
        source: '/(api|_next|assets|sw\\.js|manifest\\.json|manifest\\.webmanifest)(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: fallbackCspHeader,
          },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: "kucet-jv",
  project: "kucet-cms",
  silent: !process.env.CI,
  widenClientFileUpload: true,
  // Disable Sentry sourcemap upload during build on Render to fix 8GB memory leak
  sourcemaps: {
    disable: true,
  },
  webpack: {
    automaticVercelMonitors: true,
    treeshake: {
      removeDebugLogging: true,
    },
  },
});
