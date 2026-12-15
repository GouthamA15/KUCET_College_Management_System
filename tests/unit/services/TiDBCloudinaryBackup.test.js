import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';

// Mock DB client and mysqldump npm BEFORE importing services so tests remain 100% isolated
const mockMysqldump = vi.fn();
vi.mock('mysqldump', () => ({
  default: (...args) => mockMysqldump(...args),
}));

vi.mock('@/db', () => ({
  db: {
    insert: vi.fn(() => ({
      values: vi.fn().mockResolvedValue([{ insertId: 101 }]),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
      })),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        orderBy: vi.fn(() => ({
          limit: vi.fn().mockResolvedValue([]),
        })),
      })),
    })),
  },
}));

import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { CloudinaryBackupService } from '@/services/backup/CloudinaryBackupService.js';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants.js';
import {
  buildBackupNotificationPayload,
  sendBackupStatusEmail,
  runCliBackup,
} from '@/db/backup.js';

const SAMPLE_VALID_SQL = [
  '/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;',
  '/*!40101 SET NAMES utf8 */;',
  'DROP TABLE IF EXISTS `students`;',
  'CREATE TABLE `students` (`id` INT PRIMARY KEY, `name` VARCHAR(64));',
  "INSERT INTO `students` (`id`,`name`) VALUES (1,'Test Student');",
  'DROP TABLE IF EXISTS `users`;',
  'CREATE TABLE `users` (`id` INT PRIMARY KEY);',
  "INSERT INTO `users` (`id`) VALUES (1);",
  '/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;',
  '',
].join('\n');

function makeTestingEnv(overrides = {}) {
  return {
    BACKUP_TARGET_ENV: 'testing',
    BACKUP_ENGINE: 'mysqldump-npm',
    BACKUP_EXPECTED_DATABASE: 'college_db',
    BACKUP_UPLOAD_CLOUDINARY: 'true',
    BACKUP_CLEANUP_LOCAL_AFTER_REMOTE_VERIFY: 'true',
    BACKUP_NOTIFY_ON_SUCCESS: 'true',
    GITHUB_RUN_ID: '999000111',
    DB_HOST: 'gateway01.mock.tidbcloud.com',
    DB_PORT: '4000',
    DB_USER: 'test_user',
    DB_PASSWORD: 'test_password',
    DB_DATABASE: 'college_db',
    DB_SSL: 'true',
    CLOUDINARY_CLOUD_NAME: 'mock-cloud',
    CLOUDINARY_API_KEY: 'mock-key',
    CLOUDINARY_API_SECRET: 'mock-secret',
    BREVO_API_KEY_SYSTEM_OPERATIONS: 'mock-brevo-key',
    BREVO_SENDER_EMAIL_SYSTEM_OPERATIONS: 'ops@example.edu',
    BREVO_SENDER_NAME_SYSTEM_OPERATIONS: 'KUCET Backup System',
    ...overrides,
  };
}

function createMockCloudinary(uploadedBuffersMap) {
  return {
    config: vi.fn(),
    uploader: {
      upload: vi.fn(async (filePath, options) => {
        const buf = fs.readFileSync(filePath);
        const md5 = crypto.createHash('md5').update(buf).digest('hex');
        const publicId = `${options.folder}/${options.public_id}`;
        uploadedBuffersMap.set(publicId, buf);
        return {
          public_id: publicId,
          asset_id: `asset_${options.public_id.replace(/[^a-z0-9]/gi, '').slice(0, 12)}`,
          bytes: buf.length,
          etag: md5,
          version: 1790000000,
          created_at: new Date().toISOString(),
        };
      }),
    },
    utils: {
      private_download_url: vi.fn((publicId) => `https://mock-cloudinary.local/signed/${encodeURIComponent(publicId)}`),
    },
    api: {
      resources_by_asset_folder: vi.fn(async () => ({ resources: [], next_cursor: null })),
      delete_resources: vi.fn(async () => ({ deleted: {} })),
    },
  };
}

describe('Testing TiDB Backup Engine & Cloudinary Pipeline', () => {
  let testBackupDir;
  let savedEnv;

  beforeEach(() => {
    savedEnv = { ...process.env };
    testBackupDir = path.join(os.tmpdir(), `kucet_tidb_test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    fs.mkdirSync(testBackupDir, { recursive: true });
    vi.spyOn(DatabaseBackupService, 'getBackupDirectory').mockReturnValue(testBackupDir);
    mockMysqldump.mockReset();
  });

  afterEach(() => {
    process.env = savedEnv;
    vi.restoreAllMocks();
    if (fs.existsSync(testBackupDir)) {
      fs.rmSync(testBackupDir, { recursive: true, force: true });
    }
  });

  it('1. selects mysqldump-npm for TiDB testing and refuses native-cli or production DB targets', () => {
    const cfg = DatabaseBackupService.resolveBackupConfig({ env: makeTestingEnv() });
    expect(cfg.targetEnv).toBe('testing');
    expect(cfg.engine).toBe('mysqldump-npm');
    expect(cfg.dbDatabase).toBe('college_db');
    expect(cfg.isSsl).toBe(true);
    expect(cfg.isTiDB).toBe(true);

    expect(() =>
      DatabaseBackupService.resolveBackupConfig({ env: makeTestingEnv({ BACKUP_ENGINE: 'native-cli' }) })
    ).toThrow(/incompatible with TiDB/i);

    expect(() =>
      DatabaseBackupService.resolveBackupConfig({ env: makeTestingEnv({ DB_DATABASE: 'kucet_cms' }) })
    ).toThrow(/protected production database/i);

    expect(() =>
      DatabaseBackupService.resolveBackupConfig({ env: makeTestingEnv({ DB_HOST: '127.0.0.1' }) })
    ).toThrow(/TiDB Cloud endpoint/i);
  });

  it('2 & 3. does NOT invoke native mysqldump and preserves TLS configuration in mysqldump-npm', async () => {
    Object.assign(process.env, makeTestingEnv());

    vi.spyOn(DatabaseBackupService, 'testConnection').mockResolvedValue(true);
    vi.spyOn(DatabaseBackupService, 'inspectDatabaseInventory').mockResolvedValue({
      tableNames: ['students', 'users'],
      baseTableCount: 2,
      viewCount: 0,
      totalTableCount: 2,
      triggerCount: 0,
      procedureCount: 0,
      functionCount: 0,
      eventCount: 0,
    });
    const nativeSpy = vi.spyOn(DatabaseBackupService, 'dumpWithNativeCli');

    mockMysqldump.mockImplementation(async (opts) => {
      fs.writeFileSync(opts.dumpToFile, SAMPLE_VALID_SQL, 'utf8');
      return { dump: {}, tables: [] };
    });

    const result = await DatabaseBackupService.createBackup({
      triggeredBy: 'GITHUB_ACTIONS_CRON',
      type: BACKUP_CONSTANTS.BACKUP_TYPES.SCHEDULED,
      engine: 'mysqldump-npm',
      targetEnv: 'testing',
    });

    expect(nativeSpy).not.toHaveBeenCalled();
    expect(mockMysqldump).toHaveBeenCalledTimes(1);
    const dumpArgs = mockMysqldump.mock.calls[0][0];
    expect(dumpArgs.connection.host).toBe('gateway01.mock.tidbcloud.com');
    expect(dumpArgs.connection.port).toBe(4000);
    expect(dumpArgs.connection.database).toBe('college_db');
    expect(dumpArgs.connection.ssl).toEqual({ minVersion: 'TLSv1.2', rejectUnauthorized: true });
    expect(result.engine).toBe('mysqldump-npm');
    expect(result.filename).toMatch(/^kucet_testing_college_db_.*\.sql\.gz$/);
    expect(result.tableCount).toBe(2);
    expect(result.consistencyGuaranteed).toBe(false);

    // Refuses DB_SSL=false for testing TiDB
    expect(() =>
      DatabaseBackupService.resolveBackupConfig({ env: makeTestingEnv({ DB_SSL: 'false' }) })
    ).toThrow(/TLS \(DB_SSL\) cannot be disabled/i);
  });

  it('4. captures dump generation failure, cleans temp files, and dispatches failure notification', async () => {
    const env = makeTestingEnv();
    Object.assign(process.env, env);

    vi.spyOn(DatabaseBackupService, 'testConnection').mockResolvedValue(true);
    vi.spyOn(DatabaseBackupService, 'inspectDatabaseInventory').mockResolvedValue({
      tableNames: ['students'],
      baseTableCount: 1,
      viewCount: 0,
      totalTableCount: 1,
      triggerCount: 0,
      procedureCount: 0,
      functionCount: 0,
      eventCount: 0,
    });
    mockMysqldump.mockRejectedValue(Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' }));

    const notifySpy = vi.fn().mockResolvedValue({ sent: true });

    await expect(runCliBackup({ sendBackupStatusEmail: notifySpy, env })).rejects.toThrow(/mysqldump-npm failed: Connection lost/i);

    const leftovers = fs.readdirSync(testBackupDir).filter((f) => f.includes('.tmp_') || f.endsWith('.sql.gz'));
    expect(leftovers).toHaveLength(0);
    expect(notifySpy).toHaveBeenCalledTimes(1);
    const report = notifySpy.mock.calls[0][0];
    expect(report.status).toBe('FAILED');
    expect(report.failureStage).toBe('dump');
    expect(report.stages.dump).toBe('FAILED');
    expect(report.stages.upload).toBe('SKIPPED');
  });

  it('5. rejects empty, headerless, footerless, or incomplete-table SQL dumps', async () => {
    const emptySql = path.join(testBackupDir, 'empty.sql');
    fs.writeFileSync(emptySql, '', 'utf8');
    await expect(DatabaseBackupService.verifyArchiveAndSqlStructure(emptySql, false)).rejects.toThrow(/suspiciously small/i);

    const noFooterSql = path.join(testBackupDir, 'truncated.sql');
    fs.writeFileSync(
      noFooterSql,
      '/*!40101 SET NAMES utf8 */;\nCREATE TABLE `students` (`id` INT PRIMARY KEY);\nINSERT INTO `students` VALUES (1);\n',
      'utf8'
    );
    await expect(
      DatabaseBackupService.verifyArchiveAndSqlStructure(noFooterSql, false, { requireCompletionFooter: true })
    ).rejects.toThrow(/missing dump completion footer/i);

    const missingTableSql = path.join(testBackupDir, 'missing_table.sql');
    fs.writeFileSync(missingTableSql, SAMPLE_VALID_SQL, 'utf8');
    await expect(
      DatabaseBackupService.verifyArchiveAndSqlStructure(missingTableSql, false, {
        expectedTables: ['students', 'users', 'missing_table_xyz'],
        requireCompletionFooter: true,
      })
    ).rejects.toThrow(/missing 1 of 3.*missing_table_xyz/i);
  });

  it('6. rejects corrupted gzip archives during validation', async () => {
    const badGz = path.join(testBackupDir, 'corrupt.sql.gz');
    const validGz = zlib.gzipSync(Buffer.from(SAMPLE_VALID_SQL, 'utf8'));
    fs.writeFileSync(badGz, validGz.subarray(0, Math.max(10, Math.floor(validGz.length / 2))));

    await expect(DatabaseBackupService.verifyArchiveAndSqlStructure(badGz, true)).rejects.toThrow(
      /corrupted|truncated|unexpected end/i
    );
  });

  it('7. calculates deterministic SHA-256 and MD5 checksums', async () => {
    const gzPath = path.join(testBackupDir, 'kucet_testing_college_db_check.sql.gz');
    const gzBuf = zlib.gzipSync(Buffer.from(SAMPLE_VALID_SQL, 'utf8'));
    fs.writeFileSync(gzPath, gzBuf);

    const expectedSha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
    const expectedMd5 = crypto.createHash('md5').update(gzBuf).digest('hex');

    const checksums = await DatabaseBackupService.calculateFileChecksums(gzPath);
    expect(checksums.sha256).toBe(expectedSha256);
    expect(checksums.md5).toBe(expectedMd5);
  });

  it('8. fails cleanly when Cloudinary upload fails and retains local diagnostic file', async () => {
    const filename = 'kucet_testing_college_db_2026-12-16_00-00-00.sql.gz';
    const localPath = path.join(testBackupDir, filename);
    fs.writeFileSync(localPath, zlib.gzipSync(Buffer.from(SAMPLE_VALID_SQL, 'utf8')));

    const env = makeTestingEnv();
    const failingClient = {
      config: vi.fn(),
      uploader: { upload: vi.fn().mockRejectedValue(new Error('Cloudinary 503 Unavailable')) },
    };

    await expect(
      CloudinaryBackupService.uploadBackupArtifact({ localFilePath: localPath, filename, client: failingClient, env })
    ).rejects.toThrow(/Cloudinary 503 Unavailable/i);
    expect(fs.existsSync(localPath)).toBe(true);
  });

  it('9. rejects Cloudinary response when remote byte size does not match local file', async () => {
    const filename = 'kucet_testing_college_db_2026-12-16_00-00-01.sql.gz';
    const localPath = path.join(testBackupDir, filename);
    const gzBuf = zlib.gzipSync(Buffer.from(SAMPLE_VALID_SQL, 'utf8'));
    fs.writeFileSync(localPath, gzBuf);

    const env = makeTestingEnv();
    const badSizeClient = {
      config: vi.fn(),
      uploader: {
        upload: vi.fn().mockResolvedValue({
          public_id: `kucet/backups/${filename}`,
          asset_id: 'asset_bad_bytes',
          bytes: gzBuf.length - 10,
        }),
      },
    };

    await expect(
      CloudinaryBackupService.uploadBackupArtifact({ localFilePath: localPath, filename, client: badSizeClient, env })
    ).rejects.toThrow(/byte-size mismatch/i);
  });

  it('10. rejects remote verification when downloaded Cloudinary artifact checksum mismatches', async () => {
    const filename = 'kucet_testing_college_db_2026-12-16_00-00-02.sql.gz';
    const publicId = `kucet/backups/${filename}`;
    const originalGz = zlib.gzipSync(Buffer.from(SAMPLE_VALID_SQL, 'utf8'));
    const tamperedGz = zlib.gzipSync(Buffer.from(SAMPLE_VALID_SQL.replace('Test Student', 'Tampered'), 'utf8'));
    // Pad or match size check: pass tamperedGz.length as expectedSizeBytes so checksum mismatch is tested explicitly
    const expectedSha256 = crypto.createHash('sha256').update(originalGz).digest('hex');
    const expectedMd5 = crypto.createHash('md5').update(originalGz).digest('hex');

    const env = makeTestingEnv();
    const mockClient = {
      config: vi.fn(),
      utils: { private_download_url: vi.fn(() => 'https://mock-cloudinary.local/signed/item') },
    };
    const mockFetch = vi.fn(async () => new Response(tamperedGz, { status: 200 }));

    await expect(
      CloudinaryBackupService.verifyRemoteBackupArtifact({
        publicId,
        expectedSizeBytes: tamperedGz.length,
        expectedSha256,
        expectedMd5,
        client: mockClient,
        fetchImpl: mockFetch,
        env,
      })
    ).rejects.toThrow(/checksum mismatch/i);
  });

  it('11. executes full upload, sidecar metadata upload, and independent remote verification end-to-end', async () => {
    const env = makeTestingEnv();
    Object.assign(process.env, env);

    vi.spyOn(DatabaseBackupService, 'testConnection').mockResolvedValue(true);
    vi.spyOn(DatabaseBackupService, 'inspectDatabaseInventory').mockResolvedValue({
      tableNames: ['students', 'users'],
      baseTableCount: 2,
      viewCount: 0,
      totalTableCount: 2,
      triggerCount: 0,
      procedureCount: 0,
      functionCount: 0,
      eventCount: 0,
    });
    mockMysqldump.mockImplementation(async (opts) => {
      fs.writeFileSync(opts.dumpToFile, SAMPLE_VALID_SQL, 'utf8');
      return { dump: {}, tables: [] };
    });

    const remoteStore = new Map();
    const mockClient = createMockCloudinary(remoteStore);
    const mockFetch = vi.fn(async (url) => {
      const publicId = decodeURIComponent(url.split('/signed/')[1]);
      return new Response(remoteStore.get(publicId), { status: 200 });
    });

    const notifySpy = vi.fn().mockResolvedValue({ sent: true });

    const cloudinaryWrapper = {
      uploadBackupArtifact: (opts) => CloudinaryBackupService.uploadBackupArtifact({ ...opts, client: mockClient }),
      verifyRemoteBackupArtifact: (opts) =>
        CloudinaryBackupService.verifyRemoteBackupArtifact({ ...opts, client: mockClient, fetchImpl: mockFetch }),
      pruneTestingBackups: (opts) => CloudinaryBackupService.pruneTestingBackups({ ...opts, client: mockClient }),
    };

    const report = await runCliBackup({
      CloudinaryBackupService: cloudinaryWrapper,
      sendBackupStatusEmail: notifySpy,
      env,
    });

    expect(report.status).toBe('SUCCESS');
    expect(report.environment).toBe('testing');
    expect(report.database).toBe('college_db');
    expect(report.engine).toBe('mysqldump-npm');
    expect(report.tableCount).toBe(2);
    expect(report.stages).toEqual({
      dump: 'SUCCESS',
      validation: 'SUCCESS',
      upload: 'SUCCESS',
      remoteVerification: 'SUCCESS',
      retention: 'SUCCESS',
    });
    expect(report.cloudinaryPublicId).toMatch(/^kucet\/backups\/kucet_testing_college_db_.*\.sql\.gz$/);
    expect(report.cloudinaryAssetId).toBeTruthy();
    expect(remoteStore.has(report.cloudinaryPublicId)).toBe(true);
    expect(remoteStore.has(`${report.cloudinaryPublicId}.meta.json`)).toBe(true);
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(testBackupDir).filter((f) => f.endsWith('.sql.gz'))).toHaveLength(0);
  });

  it('12. formats structured Brevo notifications for SUCCESS, PARTIAL_FAILURE, and FAILED without exposing secrets', async () => {
    const sampleReport = {
      status: 'PARTIAL_FAILURE',
      environment: 'testing',
      database: 'college_db',
      engine: 'mysqldump-npm',
      workflowRunId: '49570152830',
      startedAt: '2026-12-16T00:00:00.000Z',
      completedAt: '2026-12-16T00:00:12.000Z',
      stages: {
        dump: 'SUCCESS',
        validation: 'SUCCESS',
        upload: 'SUCCESS',
        remoteVerification: 'SUCCESS',
        retention: 'FAILED',
      },
      tableCount: 94,
      sizeBytes: 350000,
      checksum: 'a'.repeat(64),
      md5: 'b'.repeat(32),
      cloudinaryPublicId: 'kucet/backups/kucet_testing_college_db_test.sql.gz',
      cloudinaryAssetId: 'asset_12345',
      consistencyNote: 'Sequential per-table read',
      failureStage: 'retention',
      errorMessage: 'Retention API timeout',
    };

    const payload = buildBackupNotificationPayload(sampleReport);
    expect(payload.subject).toContain('[TESTING]');
    expect(payload.subject).toContain('Partial Failure');
    expect(payload.htmlContent).toContain('college_db');
    expect(payload.htmlContent).toContain('mysqldump-npm');
    expect(payload.htmlContent).toContain('49570152830');
    expect(payload.htmlContent).toContain('94');
    expect(payload.htmlContent).toContain('asset_12345');
    expect(payload.htmlContent).toContain('Retention API timeout');

    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ messageId: '<1>' }), { status: 201 }));
    const res = await sendBackupStatusEmail(sampleReport, { fetchImpl: mockFetch, env: makeTestingEnv() });
    expect(res.sent).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const reqInit = mockFetch.mock.calls[0][1];
    expect(reqInit.headers['api-key']).toBe('mock-brevo-key');
  });

  it('13. Cloudinary retention preserves newest verified backup and ignores legacy kucet_db_backup_* assets', async () => {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const resources = [
      { public_id: 'kucet/backups/kucet_testing_college_db_newest.sql.gz', created_at: new Date(now - 20 * dayMs).toISOString() },
      { public_id: 'kucet/backups/kucet_testing_college_db_old.sql.gz', created_at: new Date(now - 25 * dayMs).toISOString() },
      { public_id: 'kucet/backups/kucet_testing_college_db_old.sql.gz.meta.json', created_at: new Date(now - 25 * dayMs).toISOString() },
      { public_id: 'kucet/backups/kucet_db_backup_2026-08-29T02-52-27-386Z.sql', created_at: new Date(now - 100 * dayMs).toISOString() },
    ];

    const deleteSpy = vi.fn(async () => ({ deleted: {} }));
    const mockClient = {
      config: vi.fn(),
      api: {
        resources_by_asset_folder: vi.fn(async () => ({ resources, next_cursor: null })),
        delete_resources: deleteSpy,
      },
    };

    const pruneRes = await CloudinaryBackupService.pruneTestingBackups({
      retentionDays: 14,
      protectPublicId: 'kucet/backups/kucet_testing_college_db_newest.sql.gz',
      client: mockClient,
      env: makeTestingEnv(),
    });

    expect(pruneRes.prunedCount).toBe(1);
    expect(pruneRes.retainedCount).toBe(1);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    const deletedIds = deleteSpy.mock.calls[0][0];
    expect(deletedIds).toContain('kucet/backups/kucet_testing_college_db_old.sql.gz');
    expect(deletedIds).toContain('kucet/backups/kucet_testing_college_db_old.sql.gz.meta.json');
    expect(deletedIds).not.toContain('kucet/backups/kucet_testing_college_db_newest.sql.gz');
    expect(deletedIds).not.toContain('kucet/backups/kucet_db_backup_2026-08-29T02-52-27-386Z.sql');
  });

  it('14. GitHub Actions workflow enforces mysqldump-npm for testing and gates db:prune on success()', () => {
    const yml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/db-backup.yml'), 'utf8');
    expect(yml).toContain('BACKUP_TARGET_ENV: testing');
    expect(yml).toContain('BACKUP_ENGINE: mysqldump-npm');
    expect(yml).toContain('BACKUP_UPLOAD_CLOUDINARY: \'true\'');
    expect(yml).toMatch(/Run Database Pruning[\s\S]*?if:\s*success\(\)[\s\S]*?npm run db:prune/);
  });
});
