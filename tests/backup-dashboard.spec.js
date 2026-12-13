// @ts-check
import { test, expect } from '@playwright/test';
import { SignJWT } from 'jose';

test.describe('Admin Infrastructure Backup Dashboard E2E', () => {
  /** @type {string} */
  let adminToken;

  test.beforeAll(async () => {
    const jwtSecret = process.env.JWT_SECRET || 'temporary_secret_at_least_32_chars_long';
    const secret = new TextEncoder().encode(jwtSecret);
    adminToken = await new SignJWT({
      id: 1,
      email: 'admin@kucet.ac.in',
      name: 'SUPER ADMIN',
      role: 'admin',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('30m')
      .sign(secret);
  });

  async function bootstrapAdminSession(page) {
    await page.context().addCookies([
      { name: 'admin_auth', value: adminToken, domain: 'localhost', path: '/' },
      { name: 'admin_logged_in', value: 'true', domain: 'localhost', path: '/' },
    ]);

    await page.route('/api/admin/verify', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ admin: { id: 1, email: 'admin@kucet.ac.in', name: 'SUPER ADMIN', role: 'admin' } }),
      });
    });

    await page.route('/api/admin/staff', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) });
    });

    await page.route('/api/admin/student-stats', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: {} }) });
    });

    await page.route('/api/public/college-info', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ collegeInfo: {} }) });
    });

    await page.route('/api/public/config', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ maintenanceMode: false }) });
    });

    await page.route('/api/events/config', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ active: false }) });
    });
  }

  test('dispatches GET /api/admin/infrastructure/backups, exits loading state, and renders verified backups without console errors', async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('socket.io')) {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await bootstrapAdminSession(page);

    let listRequestCount = 0;
    await page.route('/api/admin/infrastructure/backups', async (route) => {
      if (route.request().method() === 'GET') {
        listRequestCount += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            backups: [
              {
                filename: 'kucet_cms_2026-12-13_02-00-01.sql.gz',
                size: 667061,
                created_at: '2026-12-12T20:30:01.000Z',
                checksum_sha256: 'cad08fb70308ae380b9ff89a6918ce10994288aed8f8f118adb5491a76574859',
                checksum_status: 'VERIFIED',
                readable: true,
                backup_type: 'SCHEDULED',
                isEmergency: false,
              },
            ],
            meta: {
              schedule: '0 2 * * *',
              scheduleLabel: '02:00 AM IST',
              retentionDays: 14,
              totalCount: 1,
              verifiedCount: 1,
              unreadableCount: 0,
              mismatchCount: 0,
              isOverdue: false,
              offsiteStatus: { status: 'ok' },
            },
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            message: 'Database backup created successfully: kucet_cms_2026-12-14_00-30-00.sql.gz',
            backup: { filename: 'kucet_cms_2026-12-14_00-30-00.sql.gz' },
          }),
        });
      }
    });

    await page.goto('/admin/infrastructure?tab=backups');

    await expect(page.getByText('Database Backup & Recovery Engine')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Automated Daily at 02:00 AM IST')).toBeVisible();
    await expect(page.getByText('kucet_cms_2026-12-13_02-00-01.sql.gz').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('SHA-256 Verified').first()).toBeVisible();
    await expect(page.getByText('Scanning backup registry...')).toHaveCount(0);
    expect(listRequestCount).toBeGreaterThanOrEqual(1);

    // Refresh button triggers a fresh API fetch
    await page.getByRole('button', { name: /Refresh/i }).click();
    await expect.poll(() => listRequestCount).toBeGreaterThanOrEqual(2);

    // Manual backup trigger
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /Create Backup Now/i }).click();
    await expect(page.getByText(/Database backup created successfully/i)).toBeVisible({ timeout: 10000 });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('displays empty state only when API returns 200 with zero backups', async ({ page }) => {
    await bootstrapAdminSession(page);

    await page.route('/api/admin/infrastructure/backups', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ backups: [], meta: { retentionDays: 14, scheduleLabel: '02:00 AM IST', totalCount: 0, verifiedCount: 0, unreadableCount: 0, mismatchCount: 0, isOverdue: true, offsiteStatus: { status: 'not_configured' } } }),
      });
    });

    await page.goto('/admin/infrastructure?tab=backups');
    await expect(page.getByText('No previous backups detected on disk.').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Scanning backup registry...')).toHaveCount(0);
  });

  test('displays explicit error banner and Retry button when API fails (reads data.error)', async ({ page }) => {
    await bootstrapAdminSession(page);

    await page.route('/api/admin/infrastructure/backups', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Backup directory permission denied' }),
      });
    });

    await page.goto('/admin/infrastructure?tab=backups');
    await expect(page.getByRole('alert')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Backup directory permission denied').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Retry Scan/i })).toBeVisible();
    await expect(page.getByText('Scanning backup registry...')).toHaveCount(0);
  });

  test('renders mobile card view cleanly at 390x844 viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bootstrapAdminSession(page);

    await page.route('/api/admin/infrastructure/backups', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          backups: [
            {
              filename: 'kucet_cms_2026-12-13_02-00-01.sql.gz',
              size: 667061,
              created_at: '2026-12-12T20:30:01.000Z',
              checksum_sha256: 'cad08fb70308ae380b9ff89a6918ce10994288aed8f8f118adb5491a76574859',
              checksum_status: 'VERIFIED',
              readable: true,
              backup_type: 'SCHEDULED',
            },
          ],
          meta: { retentionDays: 14, scheduleLabel: '02:00 AM IST', totalCount: 1, verifiedCount: 1, unreadableCount: 0, mismatchCount: 0, isOverdue: false, offsiteStatus: { status: 'ok' } },
        }),
      });
    });

    await page.goto('/admin/infrastructure?tab=backups');
    await expect(page.getByText('kucet_cms_2026-12-13_02-00-01.sql.gz').nth(1)).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('link', { name: 'Download' })).toBeVisible();
  });
});
