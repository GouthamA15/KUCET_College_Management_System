import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const SW_FILE = path.resolve(process.cwd(), 'public/sw.js');

/**
 * Self-contained real Chromium Service Worker recovery & cache-upgrade test.
 * Uses an ephemeral local HTTP server so it exercises actual browser SW lifecycle
 * without depending on external DB or port 3000 state.
 */
test.describe('Browser Service Worker Recovery (KUCET-AVL-02)', () => {
  let server;
  let baseUrl;
  let serverHealthy = true;
  let routeHits = 0;

  test.beforeAll(async () => {
    server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];

      if (urlPath === '/sw.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(fs.readFileSync(SW_FILE, 'utf8'));
        return;
      }

      if (urlPath === '/api/health') {
        if (!serverHealthy) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'unhealthy' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'healthy' }));
        return;
      }

      if (urlPath === '/favicon.ico' || urlPath === '/manifest.json' || urlPath === '/manifest.webmanifest' || urlPath === '/assets/ku-college-logo.png') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
        return;
      }

      if (urlPath === '/offline') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h1>Offline Shell</h1></body></html>');
        return;
      }

      if (urlPath === '/student/timetable' || urlPath === '/') {
        routeHits += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<html><body><h1 id="page-title">Timetable Loaded</h1><span id="hits">${routeHits}</span></body></html>`);
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  test.afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('activates v9 SW, cleans old kucet-cms-v8 cache, renders fallback offline, stays idle on failed health check, and reloads original route on recovery', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    // Seed old SW cache + unrelated cache before registering v9 SW
    await page.goto(`${baseUrl}/student/timetable`);
    await expect(page.locator('#page-title')).toHaveText('Timetable Loaded');

    await page.evaluate(async () => {
      await caches.open('kucet-cms-v8');
      await caches.open('unrelated-user-cache');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
          reg.active?.postMessage({ type: 'SKIP_WAITING' });
        });
      }
    });

    // Reload once so SW v9 controls the page and verify cache migration
    await page.reload();
    const cacheKeys = await page.evaluate(async () => {
      // Remove precached /offline so SW fallbackHtml script is exercised directly
      const cache = await caches.open('kucet-cms-v9');
      await cache.delete('/offline');
      return await caches.keys();
    });
    expect(cacheKeys).toContain('kucet-cms-v9');
    expect(cacheKeys).toContain('unrelated-user-cache');
    expect(cacheKeys).not.toContain('kucet-cms-v8');

    // Simulate network offline for page navigation & /api/health failure
    serverHealthy = false;
    await context.setOffline(true);
    await page.reload().catch(() => {});

    // Wait for SW fallbackHtml reconnect screen
    await expect(page.locator('h1')).toHaveText('Reconnecting to Campus Portal');
    expect(page.url()).toContain('/student/timetable');

    // Restore browser network while backend /api/health returns 503; clicking Retry Now must NOT loop or navigate away
    await context.setOffline(false);
    await page.click('#retry-btn');
    await expect(page.locator('#status-text')).toContainText('still unreachable');
    await expect(page.locator('h1')).toHaveText('Reconnecting to Campus Portal');
    expect(page.url()).toContain('/student/timetable');

    // Now backend recovers -> automatic poll or Retry Now reloads original /student/timetable route
    serverHealthy = true;
    await expect(page.locator('#page-title')).toHaveText('Timetable Loaded', { timeout: 10000 });
    expect(page.url()).toContain('/student/timetable');

    await context.close();
  });
});
