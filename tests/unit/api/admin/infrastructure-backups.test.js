import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'stream';
import * as apiUtils from '@/lib/api-utils';
import * as rateLimit from '@/lib/rate-limit';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import BackupService from '@/services/archive/BackupService.js';
import { GET as listBackups, POST as createBackup } from '@/app/api/admin/infrastructure/backups/route.js';
import { POST as restoreBackup } from '@/app/api/admin/infrastructure/backups/restore/route.js';
import { GET as getSchedule, POST as runScheduleAction } from '@/app/api/admin/infrastructure/backups/schedule/route.js';
import { GET as downloadBackup } from '@/app/api/admin/infrastructure/backups/download/[filename]/route.js';

describe('Admin Infrastructure Backups API Routes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(rateLimit, 'checkRateLimit').mockResolvedValue({ success: true, remaining: 5 });
    vi.spyOn(apiUtils, 'logAudit').mockResolvedValue(undefined);
  });

  describe('GET /api/admin/infrastructure/backups', () => {
    it('should return 401 if user is not authenticated as admin', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue(null);
      const res = await listBackups(new Request('http://localhost/api/admin/infrastructure/backups'));
      expect(res.status).toBe(401);
    });

    it('should return list of backups and policy metadata for authenticated admin', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(DatabaseBackupService, 'listBackups').mockResolvedValue([
        {
          filename: 'kucet_cms_2026-12-13_02-00-01.sql.gz',
          size: 1024,
          created_at: new Date().toISOString(),
          checksum_status: 'VERIFIED',
          readable: true,
        },
      ]);
      vi.spyOn(DatabaseBackupService, 'readLocalStatus').mockReturnValue(null);

      const res = await listBackups(new Request('http://localhost/api/admin/infrastructure/backups'));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.backups).toHaveLength(1);
      expect(data.backups[0].filename).toBe('kucet_cms_2026-12-13_02-00-01.sql.gz');
      expect(data.meta.retentionDays).toBe(14);
      expect(data.meta.schedule).toBe('0 2 * * *');
      expect(data.meta.verifiedCount).toBe(1);
    });
  });

  describe('POST /api/admin/infrastructure/backups', () => {
    it('should return 401 if user is not admin', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue(null);
      const res = await createBackup(new Request('http://localhost/api/admin/infrastructure/backups', { method: 'POST' }));
      expect(res.status).toBe(401);
    });

    it('should return 429 when rate limited', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(rateLimit, 'checkRateLimit').mockResolvedValue({ success: false, remaining: 0 });
      const res = await createBackup(new Request('http://localhost/api/admin/infrastructure/backups', { method: 'POST' }));
      expect(res.status).toBe(429);
    });

    it('should create manual backup when requested by super admin', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(DatabaseBackupService, 'createBackup').mockResolvedValue({
        filename: 'kucet_cms_2026-12-13_12-00-00.sql.gz',
        checksum: 'sha256-mock-hash',
        sizeBytes: 2048,
        durationMs: 120,
      });

      const res = await createBackup(new Request('http://localhost/api/admin/infrastructure/backups', { method: 'POST' }));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.backup.filename).toBe('kucet_cms_2026-12-13_12-00-00.sql.gz');
      expect(apiUtils.logAudit).toHaveBeenCalledTimes(1);
    });
  });

  describe('GET & POST /api/admin/infrastructure/backups/schedule', () => {
    it('should NEVER prune or mutate backups on GET and must report 14-day retention', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(DatabaseBackupService, 'readLocalStatus').mockReturnValue(null);
      const pruneSpy = vi.spyOn(BackupService, 'pruneExpiredBackups');
      const servicePruneSpy = vi.spyOn(DatabaseBackupService, 'pruneRetention');

      const res = await getSchedule(new Request('http://localhost/api/admin/infrastructure/backups/schedule'));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.retentionDays).toBe(14);
      expect(data.schedule).toBe('0 2 * * *');
      expect(pruneSpy).not.toHaveBeenCalled();
      expect(servicePruneSpy).not.toHaveBeenCalled();
    });

    it('should require explicit confirmRetention: true on POST retention action', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });

      const req = new Request('http://localhost/api/admin/infrastructure/backups/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_retention' }),
      });

      const res = await runScheduleAction(req);
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/admin/infrastructure/backups/download/[filename]', () => {
    it('should return 401 when unauthenticated', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue(null);
      const res = await downloadBackup(
        new Request('http://localhost/api/admin/infrastructure/backups/download/test.sql.gz'),
        { params: Promise.resolve({ filename: 'test.sql.gz' }) }
      );
      expect(res.status).toBe(401);
    });

    it('should return 403 when file permission is denied', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(DatabaseBackupService, 'getBackupStream').mockImplementation(() => {
        throw new Error('Permission denied reading backup file: test.sql.gz');
      });

      const res = await downloadBackup(
        new Request('http://localhost/api/admin/infrastructure/backups/download/test.sql.gz'),
        { params: Promise.resolve({ filename: 'test.sql.gz' }) }
      );
      expect(res.status).toBe(403);
    });

    it('should stream backup with secure headers and audit event', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(DatabaseBackupService, 'getBackupStream').mockReturnValue({
        stream: Readable.from([Buffer.from('gzipdata')]),
        size: 8,
        filename: 'kucet_cms_2026-12-13.sql.gz',
        isGzip: true,
      });

      const res = await downloadBackup(
        new Request('http://localhost/api/admin/infrastructure/backups/download/kucet_cms_2026-12-13.sql.gz'),
        { params: Promise.resolve({ filename: 'kucet_cms_2026-12-13.sql.gz' }) }
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Content-Disposition')).toContain('kucet_cms_2026-12-13.sql.gz');
      expect(apiUtils.logAudit).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /api/admin/infrastructure/backups/restore', () => {
    it('should reject restore request if target is missing', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });

      const req = new Request('http://localhost/api/admin/infrastructure/backups/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'kucet_cms_2026-08-28.sql.gz', confirmPhrase: 'RESTORE' }),
      });

      const res = await restoreBackup(req);
      expect(res.status).toBe(400);
    });

    it('should reject restore request if confirm phrase is invalid', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });

      const req = new Request('http://localhost/api/admin/infrastructure/backups/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'kucet_cms_2026-08-28.sql.gz',
          confirmPhrase: 'WRONG',
          target: 'staging',
          confirmTargetDatabase: 'kucet_cms_staging',
        }),
      });

      const res = await restoreBackup(req);
      expect(res.status).toBe(400);
    });

    it('should trigger guarded restore when valid target and confirmation phrase are provided', async () => {
      vi.spyOn(apiUtils, 'getAuthUser').mockResolvedValue({ id: 1, email: 'admin@kucet.ac.in', role: 'admin' });
      vi.spyOn(DatabaseBackupService, 'restoreBackup').mockResolvedValue({
        success: true,
        target: 'staging',
        database: 'kucet_cms_staging',
        message: 'Database restored',
        verifiedTables: 94,
        emergencyBackupFilename: 'kucet_cms_emergency.sql.gz',
      });

      const req = new Request('http://localhost/api/admin/infrastructure/backups/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'kucet_cms_2026-12-13_02-00-01.sql.gz',
          confirmPhrase: 'RESTORE',
          target: 'staging',
          confirmTargetDatabase: 'kucet_cms_staging',
        }),
      });

      const res = await restoreBackup(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.target).toBe('staging');
      expect(data.emergencyBackupFilename).toBe('kucet_cms_emergency.sql.gz');
      expect(apiUtils.logAudit).toHaveBeenCalledTimes(1);
    });
  });
});
