import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import HealthService from '@/services/shared/HealthService';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants';

describe('HealthService.checkBackups', () => {
  let tmpDir;
  let prevBackupPath;

  beforeEach(() => {
    tmpDir = path.join(os.tmpdir(), `kucet_health_backup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    prevBackupPath = process.env.DB_BACKUP_PATH;
    process.env.DB_BACKUP_PATH = tmpDir;
  });

  afterEach(() => {
    if (prevBackupPath === undefined) delete process.env.DB_BACKUP_PATH;
    else process.env.DB_BACKUP_PATH = prevBackupPath;
    if (fs.existsSync(tmpDir)) {
      for (const f of fs.readdirSync(tmpDir)) {
        try { fs.chmodSync(path.join(tmpDir, f), 0o644); } catch (_e) { /* ignore */ }
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('should return error when configured backup directory has no readable backups', () => {
    const res = HealthService.checkBackups();
    expect(res.status).toBe('error');
    expect(res.retentionDays).toBe(14);
    expect(res.defaultSchedule).toBe('0 2 * * *');
  });

  it('should return degraded when offsite is not configured even if local backup is fresh', () => {
    fs.writeFileSync(path.join(tmpDir, 'kucet_cms_2026-12-13_02-00-01.sql.gz'), 'gzipdata');
    const res = HealthService.checkBackups();
    expect(res.status).toBe('degraded');
    expect(res.offsiteStatus).toBe('not_configured');
    expect(res.isOverdue).toBe(false);
  });

  it('should return degraded when backup is overdue (>25 hours)', () => {
    const file = path.join(tmpDir, 'kucet_cms_2026-12-10_02-00-01.sql.gz');
    fs.writeFileSync(file, 'gzipdata');
    const oldMs = Date.now() - 30 * 60 * 60 * 1000;
    fs.utimesSync(file, oldMs / 1000, oldMs / 1000);
    fs.writeFileSync(path.join(tmpDir, BACKUP_CONSTANTS.OFFSITE_STATUS_FILE), JSON.stringify({ status: 'ok' }));

    const res = HealthService.checkBackups();
    expect(res.status).toBe('degraded');
    expect(res.isOverdue).toBe(true);
  });

  it('should return ok ONLY when fresh readable backup and healthy offsite sync exist', () => {
    fs.writeFileSync(path.join(tmpDir, 'kucet_cms_2026-12-13_02-00-01.sql.gz'), 'gzipdata');
    fs.writeFileSync(path.join(tmpDir, BACKUP_CONSTANTS.STATUS_FILE), JSON.stringify({ status: 'SUCCESS' }));
    fs.writeFileSync(path.join(tmpDir, BACKUP_CONSTANTS.OFFSITE_STATUS_FILE), JSON.stringify({ status: 'ok' }));

    const res = HealthService.checkBackups();
    expect(res.status).toBe('ok');
    expect(res.isOverdue).toBe(false);
    expect(res.offsiteStatus).toBe('ok');
    expect(res.readableCount).toBe(1);
  });

  it('should mark overall system status degraded when backupStatus is degraded or error', () => {
    expect(HealthService.determineStatus('ok', 'ok', 'configured', 'degraded')).toBe('degraded');
    expect(HealthService.determineStatus('ok', 'ok', 'configured', 'error')).toBe('degraded');
    expect(HealthService.determineStatus('ok', 'ok', 'configured', 'ok')).toBe('healthy');
  });
});
