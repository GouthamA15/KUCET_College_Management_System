import "./globals.css";
import { headers } from 'next/headers';
import { Toaster } from 'react-hot-toast';
import { AssetProvider } from "@/context/AssetContext";
import { SystemConfigProvider } from "@/context/SystemConfigContext";
import MaintenanceGuard from "@/components/MaintenanceGuard";
import CookieBanner from "@/components/CookieBanner";
import PwaRegister from "@/components/PwaRegister";
import { Inter } from 'next/font/google';

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
});

export const metadata = {
  title: "KUCET Management System",
  description: "KU College of Engineering and Technology - Comprehensive Academic & Management Portal",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "KUCET CMS",
  },
  other: {
    "build-version": process.env.BUILD_VERSION || "2026.11.12",
  },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0b3578",
};

export default async function RootLayout({ children }) {
  const headersList = await headers();
  const nonce = headersList.get('x-nonce') || undefined;

  return (
    <html lang="en">
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                function shouldSuppress(msg, src, err) {
                  var s = (src || '') + ' ' + (err && err.stack ? err.stack : '');
                  var m = msg || (err && err.message) || '';
                  return s.indexOf('share-modal.js') !== -1 || m.indexOf('share-modal') !== -1 || s.indexOf('extension') !== -1;
                }
                window.addEventListener('error', function(e) {
                  if (shouldSuppress(e.message, e.filename, e.error)) {
                    e.stopImmediatePropagation();
                    e.preventDefault();
                    return true;
                  }
                }, true);
                window.addEventListener('unhandledrejection', function(e) {
                  var reason = e && e.reason;
                  if (shouldSuppress(reason && reason.message, '', reason)) {
                    e.stopImmediatePropagation();
                    e.preventDefault();
                    return true;
                  }
                }, true);
              })();
            `,
          }}
        />
      </head>
      <body className={`${inter.className} antialiased bg-institutional min-h-screen`} suppressHydrationWarning>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[9999] focus:px-4 focus:py-2 focus:bg-blue-600 focus:text-white focus:font-medium focus:rounded-lg focus:shadow-lg focus:outline-none"
        >
          Skip to main content
        </a>
        <PwaRegister />
        <SystemConfigProvider>
          <MaintenanceGuard>
            <AssetProvider>
              <Toaster position="top-center" reverseOrder={false} containerStyle={{ zIndex: 10000 }} />
              <div id="main-content" tabIndex={-1}>
                {children}
              </div>
              <CookieBanner />
            </AssetProvider>
          </MaintenanceGuard>
        </SystemConfigProvider>
      </body>
    </html>
  );
}
