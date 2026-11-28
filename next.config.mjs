import { withSentryConfig } from "@sentry/nextjs";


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
    let dynamicOrigin = '';
    let dynamicImgHost = '';
    if (process.env.NEXT_PUBLIC_BASE_URL) {
      try {
        const parsed = new URL(process.env.NEXT_PUBLIC_BASE_URL);
        dynamicOrigin = ` ${parsed.host} wss://${parsed.host}`;
        dynamicImgHost = ` ${parsed.host}`;
      } catch {
        // Intentionally ignore invalid or incomplete URLs during build/test environments
      }
    }
    const isDev = process.env.NODE_ENV !== 'production';
    const devConnectSrc = isDev ? ' localhost:4000 ws://localhost:4000' : '';
    const scriptSrcEval = isDev ? " 'unsafe-eval'" : '';
    const cspHeader = `
      default-src 'self';
      script-src 'self'${scriptSrcEval} 'unsafe-inline' https://static.cloudflareinsights.com;
      worker-src 'self' blob:;
      child-src 'self' blob:;
      style-src 'self' 'unsafe-inline';
      img-src 'self' blob: data: res.cloudinary.com *.cloudinary.com *.s3.amazonaws.com *.r2.dev *.tailf6b4a7.ts.net *.onrender.com *.trycloudflare.com${dynamicImgHost};
      font-src 'self' data:;
      object-src 'none';
      base-uri 'self';
      form-action 'self';
      frame-ancestors 'none';
      connect-src 'self' https://cloudflareinsights.com res.cloudinary.com *.cloudinary.com *.s3.amazonaws.com *.r2.dev *.sentry.io *.supabase.co wss://*.supabase.co login.kucet.ac.in *.kucet.ac.in wss://*.kucet.ac.in *.tailf6b4a7.ts.net wss://*.tailf6b4a7.ts.net *.onrender.com wss://*.onrender.com *.trycloudflare.com wss://*.trycloudflare.com${dynamicOrigin}${devConnectSrc};
    `.replace(/\s{2,}/g, ' ').trim();

    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: cspHeader,
          },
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
