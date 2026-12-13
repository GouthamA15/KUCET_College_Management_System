import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('MySQL Healthcheck Hardening (KUCET-INF-01)', () => {
  const targets = [
    {
      rel: 'DEPLOYMENT_PACKAGE/docker-compose.yml',
      expectedDb: 'kucet_cms',
      hostPattern: /127\.0\.0\.1/,
    },
    {
      rel: 'DEPLOYMENT_PACKAGE/docker-compose.staging.yml',
      expectedDb: 'kucet_cms_staging',
      hostPattern: /127\.0\.0\.1/,
    },
    {
      rel: 'DEPLOYMENT_PACKAGE/SCRIPTS/health-check.sh',
      expectedDb: 'kucet_cms',
      hostPattern: /127\.0\.0\.1/,
    },
    {
      rel: 'DEPLOYMENT_PACKAGE/SCRIPTS/staging-health-check.sh',
      expectedDb: 'kucet_cms_staging',
      hostPattern: /127\.0\.0\.1/,
    },
    {
      rel: 'DEPLOYMENT_PACKAGE/SCRIPTS/nightly-cleanup.sh',
      expectedDb: 'kucet_cms',
      hostPattern: /127\.0\.0\.1/,
    },
  ];

  it.each(targets)('$rel executes authenticated SELECT 1 against $expectedDb without CLI password flags', ({ rel, expectedDb, hostPattern }) => {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    expect(content).toContain('SELECT 1');
    expect(content).toContain(expectedDb);
    expect(content).toContain('MYSQL_PWD=');
    expect(content).toMatch(hostPattern);
    expect(content).not.toMatch(/mysqladmin ping -h localhost\s*(\|\||>|$)/m);
    expect(content).not.toMatch(/mysql[^\n]*\s-p["']?\$[A-Za-z_]/);
  });
});
