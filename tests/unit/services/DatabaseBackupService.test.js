import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import zlib from 'zlib';
import crypto from 'crypto';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants.js';
import { resolveRestoreTarget, assertBackupMatchesTargetDatabase } from '@/services/backup/restore-target.js';

function createValidGzipSql(
  sqlText = '-- MySQL dump 10.13  Distrib 8.0.36, for Linux\nDROP TABLE IF EXISTS `t1`;\nCREATE TABLE `t1` (`id` INT PRIMARY KEY, `label` VARCHAR(64));\nINSERT INTO `t1` VALUES (1, \'kucet-test\');\n-- Dump completed on 2026-12-13 02:00:02\n'
) {
  return zlib.gzipSync(Buffer.from(sqlText, 'utf8'));
}

function writeBackupWithSidecar(dir, filename, gzBuffer, overrideHash = null) {
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, gzBuffer, { mode: 0o640 });
  const hash = overrideHash || crypto.createHash('sha256').update(gzBuffer).digest('hex');
  fs.writeFileSync(`${filePath}.sha256`, `${hash}  ${filename}\n`, { mode: 0o640 });
  return { filePath, hash };
}

describe('DatabaseBackupService', () => {
  let testBackupDir;

  beforeEach(() => {
    testBackupDir = path.join(os.tmpdir(), `kucet_backup_test_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
    fs.mkdirSync(testBackupDir, { recursive: true });
    vi.spyOn(DatabaseBackupService, 'getBackupDirectory').mockReturnValue(testBackupDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (fs.existsSync(testBackupDir)) {
      try {
        fs.chmodSync(testBackupDir, 0o755);
        for (const f of fs.readdirSync(testBackupDir)) {
          try { fs.chmodSync(path.join(testBackupDir, f), 0o644); } catch (_e) { /* ignore */ }
        }
        fs.rmSync(testBackupDir, { recursive: true, force: true });
      } catch (_e) { /* ignore */ }
    }
  });

  describe('Directory Resolution & Symlink Guards', () => {
    it('should reject symlinked backup directory when DB_BACKUP_PATH is explicitly configured', () => {
      vi.restoreAllMocks();
      const realDir = path.join(os.tmpdir(), `kucet_real_${Date.now()}`);
      const linkDir = path.join(os.tmpdir(), `kucet_link_${Date.now()}`);
      fs.mkdirSync(realDir, { recursive: true });
      fs.symlinkSync(realDir, linkDir);

      const prev = process.env.DB_BACKUP_PATH;
      process.env.DB_BACKUP_PATH = linkDir;
      try {
        expect(() => DatabaseBackupService.getBackupDirectory()).toThrow(/symbolic link/i);
      } finally {
        if (prev === undefined) delete process.env.DB_BACKUP_PATH;
        else process.env.DB_BACKUP_PATH = prev;
        fs.unlinkSync(linkDir);
        fs.rmSync(realDir, { recursive: true, force: true });
      }
    });

    it('should reject symlinks inside backup directory on resolveSafeBackupPath', () => {
      const target = path.join(os.tmpdir(), `kucet_outside_${Date.now()}.sql.gz`);
      fs.writeFileSync(target, createValidGzipSql());
      const symlinkName = 'kucet_cms_symlink_2026-12-13.sql.gz';
      fs.symlinkSync(target, path.join(testBackupDir, symlinkName));

      try {
        expect(() => DatabaseBackupService.resolveSafeBackupPath(symlinkName)).toThrow(/symbolic links are not permitted/i);
      } finally {
        fs.rmSync(target, { force: true });
      }
    });
  });

  describe('Locking Mechanism', () => {
    it('should acquire and release lock cleanly', () => {
      const lockFile = DatabaseBackupService.acquireLock('test-op');
      expect(fs.existsSync(lockFile)).toBe(true);
      expect(DatabaseBackupService.isLockActive()).toBe(true);

      const lockContent = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      expect(lockContent.operation).toBe('test-op');
      expect(lockContent.pid).toBe(process.pid);

      DatabaseBackupService.releaseLock();
      expect(fs.existsSync(lockFile)).toBe(false);
      expect(DatabaseBackupService.isLockActive()).toBe(false);
    });

    it('should throw error if concurrent operation attempts to acquire active lock', () => {
      DatabaseBackupService.acquireLock('first-op');

      expect(() => {
        DatabaseBackupService.acquireLock('second-op');
      }).toThrow(/already in progress/i);

      DatabaseBackupService.releaseLock();
    });

    it('should overwrite stale lock older than timeout', () => {
      const lockPath = path.join(testBackupDir, '.backup.lock');
      const staleTime = Date.now() - 20 * 60 * 1000;
      fs.writeFileSync(lockPath, JSON.stringify({ operation: 'stale-op', timestamp: staleTime, pid: 99999 }));

      expect(DatabaseBackupService.isLockActive()).toBe(false);
      const newLock = DatabaseBackupService.acquireLock('fresh-op');
      expect(fs.existsSync(newLock)).toBe(true);
      const content = JSON.parse(fs.readFileSync(newLock, 'utf8'));
      expect(content.operation).toBe('fresh-op');
      DatabaseBackupService.releaseLock();
    });
  });

  describe('Archive, Checksum & Backup Verification', () => {
    it('should accurately verify valid gzip backup and matching SHA-256 sidecar', async () => {
      const filename = 'kucet_cms_2026-12-13_02-00-01.sql.gz';
      const { hash } = writeBackupWithSidecar(testBackupDir, filename, createValidGzipSql());

      const result = await DatabaseBackupService.verifyBackupFile(filename, { requireChecksum: true });
      expect(result.checksum).toBe(hash);
      expect(result.checksumVerified).toBe(true);
      expect(result.checksumStatus).toBe('VERIFIED');
      expect(result.hasCompletionFooter).toBe(true);
    });

    it('should reject empty (0-byte) backup files', async () => {
      const filename = 'kucet_cms_empty.sql.gz';
      fs.writeFileSync(path.join(testBackupDir, filename), Buffer.alloc(0));

      await expect(DatabaseBackupService.verifyBackupFile(filename)).rejects.toThrow(/empty/i);
    });

    it('should reject corrupted/truncated gzip archives', async () => {
      const filename = 'kucet_cms_corrupt.sql.gz';
      const truncated = createValidGzipSql().subarray(0, 18);
      writeBackupWithSidecar(testBackupDir, filename, truncated);

      await expect(DatabaseBackupService.verifyBackupFile(filename)).rejects.toThrow(/corrupted|truncated|unexpected end/i);
    });

    it('should reject SHA-256 checksum mismatches', async () => {
      const filename = 'kucet_cms_tampered.sql.gz';
      writeBackupWithSidecar(testBackupDir, filename, createValidGzipSql(), '0'.repeat(64));

      await expect(DatabaseBackupService.verifyBackupFile(filename)).rejects.toThrow(/checksum mismatch/i);
    });

    it('should reject non-MySQL dump content', async () => {
      const filename = 'kucet_cms_bad_sql.sql.gz';
      const junkGz = zlib.gzipSync(Buffer.from('hello world this is not sql at all '.repeat(10), 'utf8'));
      writeBackupWithSidecar(testBackupDir, filename, junkGz);

      await expect(DatabaseBackupService.verifyBackupFile(filename)).rejects.toThrow(/valid mysql dump header/i);
    });
  });

  describe('Backup Creation & Failure Cleanup', () => {
    it('should create atomic verified backup with 0640 permissions and status file', async () => {
      vi.spyOn(DatabaseBackupService, 'testConnection').mockResolvedValue(true);
      vi.spyOn(DatabaseBackupService, 'dumpWithNativeCli').mockImplementation(async ({ outSqlPath }) => {
        fs.writeFileSync(
          outSqlPath,
          '-- MySQL dump 10.13  Distrib 8.0.36, for Linux\nCREATE TABLE t1 (id INT PRIMARY KEY, note VARCHAR(64));\nINSERT INTO t1 VALUES (1, \'ok\');\n-- Dump completed on 2026-12-13\n'
        );
        return true;
      });

      const res = await DatabaseBackupService.createBackup({
        triggeredBy: 'admin@kucet.ac.in',
        type: BACKUP_CONSTANTS.BACKUP_TYPES.MANUAL,
      });

      expect(res.success).toBe(true);
      expect(res.filename).toMatch(/^kucet_cms_.*\.sql\.gz$/);
      expect(res.filePath).toBeUndefined(); // Never return raw server path
      expect(fs.existsSync(path.join(testBackupDir, res.filename))).toBe(true);
      expect(fs.existsSync(path.join(testBackupDir, `${res.filename}.sha256`))).toBe(true);

      const mode = fs.statSync(path.join(testBackupDir, res.filename)).mode & 0o777;
      expect(mode).toBe(0o640);

      const status = DatabaseBackupService.readLocalStatus(BACKUP_CONSTANTS.STATUS_FILE);
      expect(status.status).toBe('SUCCESS');
      expect(status.filename).toBe(res.filename);
      expect(DatabaseBackupService.isLockActive()).toBe(false);
    });

    it('should clean temporary files, write FAILED status, and release lock on dump failure', async () => {
      vi.spyOn(DatabaseBackupService, 'testConnection').mockResolvedValue(true);
      vi.spyOn(DatabaseBackupService, 'dumpWithNativeCli').mockImplementation(async ({ outSqlPath }) => {
        fs.writeFileSync(outSqlPath, 'partial broken output');
        throw new Error('mysqldump exited with code 2');
      });

      await expect(
        DatabaseBackupService.createBackup({ triggeredBy: 'SYSTEM_CRON' })
      ).rejects.toThrow(/mysqldump exited with code 2/i);

      const remaining = fs.readdirSync(testBackupDir).filter((f) => f.includes('.tmp_') || f.endsWith('.sql.gz'));
      expect(remaining).toHaveLength(0);
      expect(DatabaseBackupService.isLockActive()).toBe(false);

      const status = DatabaseBackupService.readLocalStatus(BACKUP_CONSTANTS.STATUS_FILE);
      expect(status.status).toBe('FAILED');
    });
  });

  describe('Listing & Registry Overview', () => {
    it('should list backups with checksum status, readability, and no absolute server paths', async () => {
      writeBackupWithSidecar(testBackupDir, 'kucet_cms_2026-12-13_02-00-01.sql.gz', createValidGzipSql());
      writeBackupWithSidecar(testBackupDir, 'kucet_cms_2026-12-12_02-00-01.sql.gz', createValidGzipSql(), 'f'.repeat(64));
      fs.writeFileSync(path.join(testBackupDir, 'kucet_cms_2026-12-11_02-00-01.sql.gz'), createValidGzipSql());

      const list = await DatabaseBackupService.listBackups();
      expect(list).toHaveLength(3);
      for (const item of list) {
        expect(item.file_path).toBeUndefined();
      }

      const verified = list.find((b) => b.filename.includes('2026-12-13'));
      const mismatch = list.find((b) => b.filename.includes('2026-12-12'));
      const missing = list.find((b) => b.filename.includes('2026-12-11'));

      expect(verified.checksum_status).toBe('VERIFIED');
      expect(verified.readable).toBe(true);
      expect(mismatch.checksum_status).toBe('MISMATCH');
      expect(missing.checksum_status).toBe('MISSING');
    });
  });

  describe('Retention Policy (14 Days) & Invariants', () => {
    it('should prune routine backups older than 14 days while protecting emergency snapshots up to 30 days', async () => {
      const now = Date.now();
      const oneDayMs = 24 * 60 * 60 * 1000;

      const recentFile = path.join(testBackupDir, 'kucet_cms_recent.sql.gz');
      fs.writeFileSync(recentFile, 'data-recent');
      fs.utimesSync(recentFile, (now - 2 * oneDayMs) / 1000, (now - 2 * oneDayMs) / 1000);

      const boundaryFile = path.join(testBackupDir, 'kucet_cms_13d.sql.gz');
      fs.writeFileSync(boundaryFile, 'data-13d');
      fs.utimesSync(boundaryFile, (now - 13 * oneDayMs) / 1000, (now - 13 * oneDayMs) / 1000);

      const emergency20d = path.join(testBackupDir, 'kucet_cms_2026-11-23_00-00-00_emergency_pre_restore.sql.gz');
      fs.writeFileSync(emergency20d, 'data-emergency-20');
      fs.utimesSync(emergency20d, (now - 20 * oneDayMs) / 1000, (now - 20 * oneDayMs) / 1000);

      const emergency35d = path.join(testBackupDir, 'kucet_cms_2026-11-08_00-00-00_emergency_pre_restore.sql.gz');
      fs.writeFileSync(emergency35d, 'data-emergency-35');
      fs.utimesSync(emergency35d, (now - 35 * oneDayMs) / 1000, (now - 35 * oneDayMs) / 1000);

      const expiredFile = path.join(testBackupDir, 'kucet_cms_expired_20.sql.gz');
      fs.writeFileSync(expiredFile, 'data-expired-20');
      fs.utimesSync(expiredFile, (now - 20 * oneDayMs) / 1000, (now - 20 * oneDayMs) / 1000);

      const result = await DatabaseBackupService.pruneRetention(14);

      expect(result.prunedCount).toBe(2);
      expect(result.prunedFiles).toContain('kucet_cms_expired_20.sql.gz');
      expect(result.prunedFiles).toContain('kucet_cms_2026-11-08_00-00-00_emergency_pre_restore.sql.gz');
      expect(fs.existsSync(recentFile)).toBe(true);
      expect(fs.existsSync(boundaryFile)).toBe(true);
      expect(fs.existsSync(emergency20d)).toBe(true);
      expect(fs.existsSync(expiredFile)).toBe(false);
    });

    it('INVARIANT: should NEVER delete the latest backup even if older than 14 days', async () => {
      const now = Date.now();
      const oneDayMs = 24 * 60 * 60 * 1000;

      const singleOldFile = path.join(testBackupDir, 'kucet_cms_lone_old_backup.sql.gz');
      fs.writeFileSync(singleOldFile, 'data-lone-old');
      fs.utimesSync(singleOldFile, (now - 30 * oneDayMs) / 1000, (now - 30 * oneDayMs) / 1000);

      const result = await DatabaseBackupService.pruneRetention(14);
      expect(result.prunedCount).toBe(0);
      expect(fs.existsSync(singleOldFile)).toBe(true);
    });

    it('INVARIANT: should refuse pruning while an active operation lock exists', async () => {
      DatabaseBackupService.acquireLock('restore');
      await expect(DatabaseBackupService.pruneRetention(14)).rejects.toThrow(/already in progress|operation is in progress/i);
      DatabaseBackupService.releaseLock();
    });
  });

  describe('Restore Target Separation & Security Guards', () => {
    it('should preserve Docker service hostname "db" without rewriting to 127.0.0.1', () => {
      const resolved = resolveRestoreTarget({
        target: 'staging',
        env: {
          DB_HOST: 'db',
          DB_PORT: '3306',
          DB_USER: 'kucet',
          DB_PASSWORD: 'secret',
          DB_DATABASE: 'kucet_cms_staging',
        },
      });
      expect(resolved.host).toBe('db');
      expect(resolved.database).toBe('kucet_cms_staging');
    });

    it('should fail closed for missing or invalid restore targets', () => {
      expect(() =>
        resolveRestoreTarget({ target: '', env: { DB_HOST: 'db', DB_USER: 'u', DB_DATABASE: 'd' } })
      ).toThrow(/invalid or missing restore target/i);

      expect(() =>
        resolveRestoreTarget({ target: 'staging', env: { DB_HOST: 'db', DB_USER: 'u', DB_DATABASE: 'kucet_cms' } })
      ).toThrow(/refusing to restore into production database/i);

      expect(() =>
        resolveRestoreTarget({
          target: 'production-vps',
          confirmTargetDatabase: 'wrong_db',
          env: { DB_HOST: 'db', DB_USER: 'u', DB_DATABASE: 'kucet_cms' },
        })
      ).toThrow(/production restore confirmation failed/i);

      expect(() =>
        assertBackupMatchesTargetDatabase('kucet_event_2026-12-14_02-00-01.sql.gz', 'kucet_cms')
      ).toThrow(/cross-database restore refused/i);

      expect(() =>
        assertBackupMatchesTargetDatabase('kucet_cms_2026-12-14_02-00-01.sql.gz', 'kucet_event')
      ).toThrow(/cross-database restore refused/i);
    });

    it('should reject restore if confirmation phrase does not match RESTORE', async () => {
      await expect(DatabaseBackupService.restoreBackup({
        filename: 'kucet_cms_2026-08-28.sql.gz',
        adminEmail: 'admin@kucet.ac.in',
        confirmPhrase: 'CONFIRM',
        target: 'staging',
      })).rejects.toThrow(/confirmation phrase must be exactly "RESTORE"/i);
    });

    it('should reject restore with path traversal attempt', async () => {
      await expect(DatabaseBackupService.restoreBackup({
        filename: '../../etc/passwd',
        adminEmail: 'admin@kucet.ac.in',
        confirmPhrase: 'RESTORE',
        target: 'staging',
      })).rejects.toThrow(/invalid backup filename format/i);
    });

    it('should abort restore immediately if mandatory emergency backup fails', async () => {
      const filename = 'kucet_cms_2026-12-13_02-00-01.sql.gz';
      writeBackupWithSidecar(testBackupDir, filename, createValidGzipSql());

      vi.spyOn(DatabaseBackupService, 'createBackup').mockRejectedValue(new Error('disk full'));
      const executeSpy = vi.spyOn(DatabaseBackupService, 'executeSqlFile');

      const prevHost = process.env.DB_HOST;
      const prevDb = process.env.DB_DATABASE;
      const prevUser = process.env.DB_USER;
      process.env.DB_HOST = 'db';
      process.env.DB_DATABASE = 'kucet_cms_staging';
      process.env.DB_USER = 'kucet';

      try {
        await expect(DatabaseBackupService.restoreBackup({
          filename,
          adminEmail: 'admin@kucet.ac.in',
          confirmPhrase: 'RESTORE',
          target: 'staging',
        })).rejects.toThrow(/MANDATORY EMERGENCY BACKUP FAILED/i);

        expect(executeSpy).not.toHaveBeenCalled();
        expect(DatabaseBackupService.isLockActive()).toBe(false);
      } finally {
        if (prevHost === undefined) delete process.env.DB_HOST; else process.env.DB_HOST = prevHost;
        if (prevDb === undefined) delete process.env.DB_DATABASE; else process.env.DB_DATABASE = prevDb;
        if (prevUser === undefined) delete process.env.DB_USER; else process.env.DB_USER = prevUser;
      }
    });

    it('should refuse restore if native mysql binary is unavailable (no unsafe regex fallback)', async () => {
      const filename = 'kucet_cms_2026-12-13_02-00-01.sql.gz';
      writeBackupWithSidecar(testBackupDir, filename, createValidGzipSql());

      vi.spyOn(DatabaseBackupService, 'createBackup').mockResolvedValue({
        success: true,
        filename: 'kucet_cms_2026-12-13_02-00-01_emergency_pre_restore.sql.gz',
      });
      vi.spyOn(DatabaseBackupService, 'detectClientFlavor').mockReturnValue({
        available: false,
        isMariaDb: false,
        version: null,
      });

      const prevHost = process.env.DB_HOST;
      const prevDb = process.env.DB_DATABASE;
      const prevUser = process.env.DB_USER;
      process.env.DB_HOST = 'db';
      process.env.DB_DATABASE = 'kucet_cms_staging';
      process.env.DB_USER = 'kucet';

      try {
        await expect(DatabaseBackupService.restoreBackup({
          filename,
          adminEmail: 'admin@kucet.ac.in',
          confirmPhrase: 'RESTORE',
          target: 'staging',
        })).rejects.toThrow(/native mysql client binary/i);

        expect(DatabaseBackupService.isLockActive()).toBe(false);
      } finally {
        if (prevHost === undefined) delete process.env.DB_HOST; else process.env.DB_HOST = prevHost;
        if (prevDb === undefined) delete process.env.DB_DATABASE; else process.env.DB_DATABASE = prevDb;
        if (prevUser === undefined) delete process.env.DB_USER; else process.env.DB_USER = prevUser;
      }
    });
  });

  describe('Download Stream Validation', () => {
    it('should return read stream and size for valid backup file', async () => {
      const validFilename = 'kucet_cms_2026-08-28_12-00-00.sql.gz';
      const filePath = path.join(testBackupDir, validFilename);
      const content = createValidGzipSql();
      fs.writeFileSync(filePath, content);

      const streamInfo = DatabaseBackupService.getBackupStream(validFilename);
      expect(streamInfo.filename).toBe(validFilename);
      expect(streamInfo.size).toBe(content.length);
      expect(streamInfo.isGzip).toBe(true);
      expect(streamInfo.stream).toBeDefined();

      await new Promise((resolve) => {
        streamInfo.stream.on('data', () => {});
        streamInfo.stream.on('end', resolve);
        streamInfo.stream.on('close', resolve);
      });
    });

    it('should throw error for path traversal download attempt', () => {
      expect(() => {
        DatabaseBackupService.getBackupStream('../../../etc/shadow');
      }).toThrow(/invalid backup filename/i);
    });
  });
});
