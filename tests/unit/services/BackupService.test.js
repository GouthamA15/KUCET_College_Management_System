import { describe, it, expect, vi, beforeEach } from 'vitest';
import BackupService from '@/services/archive/BackupService';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService';

describe('BackupService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('should run automated backup and return summary', async () => {
    vi.spyOn(DatabaseBackupService, 'createBackup').mockResolvedValue({
      filename: 'kucet_cms_2026-08-28.sql.gz',
      checksum: 'mock-sha256-hash',
      sizeBytes: 1024,
    });

    const summary = await BackupService.runAutomatedBackup({ includeDatabase: true, includeArchive: true });
    expect(summary.status).toBe('SUCCESS');
    expect(summary.checksum).toBe('mock-sha256-hash');
    expect(summary.databaseIncluded).toBe(true);
  });

  it('should verify backup checksum integrity via DatabaseBackupService', async () => {
    vi.spyOn(DatabaseBackupService, 'verifyBackupFile').mockResolvedValue({
      filename: 'kucet_cms_2026-12-13_02-00-01.sql.gz',
      sizeBytes: 667061,
      checksum: 'abc123',
      checksumVerified: true,
      checksumStatus: 'VERIFIED',
      totalBytes: 2335204,
      hasCompletionFooter: true,
    });

    const verification = await BackupService.verifyBackup('kucet_cms_2026-12-13_02-00-01.sql.gz');
    expect(verification.verified).toBe(true);
    expect(verification.integrityChecksumMatch).toBe(true);
    expect(verification.hasCompletionFooter).toBe(true);
  });

  it('should propagate failure when verifyBackup detects corruption', async () => {
    vi.spyOn(DatabaseBackupService, 'verifyBackupFile').mockRejectedValue(
      new Error('SHA-256 checksum mismatch')
    );

    await expect(BackupService.verifyBackup('kucet_cms_corrupt.sql.gz')).rejects.toThrow(/checksum mismatch/i);
  });

  it('should prune expired backups according to retention days', async () => {
    vi.spyOn(DatabaseBackupService, 'pruneRetention').mockResolvedValue({
      prunedCount: 2,
      prunedFiles: ['old1.sql.gz', 'old2.sql.gz'],
      retainedCount: 5,
    });

    const prune = await BackupService.pruneExpiredBackups(14);
    expect(prune.retentionDays).toBe(14);
    expect(prune.cutoffDate).toBeDefined();
    expect(prune.prunedCount).toBe(2);
  });
});
