import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { spawn, spawnSync } from 'child_process';
import mysqldump from 'mysqldump';
import logger from '@/lib/logger';
import { db } from '@/db';
import { databaseBackupLogs } from '@/db/schema/operations.js';
import { auditLogs } from '@/db/schema/security.js';
import { eq, desc } from 'drizzle-orm';
import { BACKUP_CONSTANTS } from './backup.constants.js';
import { resolveRestoreTarget, assertBackupMatchesTargetDatabase } from './restore-target.js';
import { DisasterRecoveryService } from '@/services/archive/DisasterRecoveryService.js';

// In-memory verification cache keyed by `${filename}:${size}:${mtimeMs}`
const _checksumVerifyCache = new Map();
const MAX_VERIFY_CACHE_ENTRIES = 200;

export class DatabaseBackupService {
  /**
   * Resolves and ensures the canonical backup storage directory.
   * Rejects symlinks and refuses silent fallback if DB_BACKUP_PATH is explicitly configured.
   */
  static getBackupDirectory({ requireWritable = false } = {}) {
    const explicitPath = process.env.DB_BACKUP_PATH ? String(process.env.DB_BACKUP_PATH).trim() : '';
    const configuredPath = explicitPath || BACKUP_CONSTANTS.DEFAULT_VPS_BACKUP_PATH;

    try {
      if (!fs.existsSync(configuredPath)) {
        fs.mkdirSync(configuredPath, { recursive: true, mode: 0o750 });
      }
      const stat = fs.lstatSync(configuredPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Backup directory "${configuredPath}" must not be a symbolic link.`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`Backup path "${configuredPath}" is not a directory.`);
      }
      fs.accessSync(configuredPath, requireWritable ? (fs.constants.R_OK | fs.constants.W_OK) : fs.constants.R_OK);
      return path.resolve(configuredPath);
    } catch (err) {
      if (explicitPath) {
        throw new Error(`Configured DB_BACKUP_PATH "${explicitPath}" is inaccessible: ${err.message}`);
      }
      const fallbackPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), BACKUP_CONSTANTS.FALLBACK_LOCAL_BACKUP_PATH);
      if (!fs.existsSync(fallbackPath)) {
        fs.mkdirSync(fallbackPath, { recursive: true, mode: 0o750 });
      }
      fs.accessSync(fallbackPath, requireWritable ? (fs.constants.R_OK | fs.constants.W_OK) : fs.constants.R_OK);
      return fallbackPath;
    }
  }

  /**
   * Safely resolves a backup filename inside the canonical directory, blocking traversal and symlinks.
   */
  static resolveSafeBackupPath(filename, { requireReadable = true, requireWritable = false } = {}) {
    if (!filename || typeof filename !== 'string' || !BACKUP_CONSTANTS.BACKUP_FILENAME_REGEX.test(filename)) {
      throw new Error('Invalid backup filename format.');
    }

    const backupDir = this.getBackupDirectory({ requireWritable });
    const resolvedDir = fs.realpathSync(backupDir);
    const candidatePath = path.resolve(backupDir, filename);

    if (!candidatePath.startsWith(backupDir + path.sep)) {
      throw new Error('Access denied: Illegal file path.');
    }

    if (!fs.existsSync(candidatePath)) {
      throw new Error(`Backup file does not exist on disk: ${filename}`);
    }

    const lstat = fs.lstatSync(candidatePath);
    if (lstat.isSymbolicLink()) {
      throw new Error(`Access denied: Symbolic links are not permitted (${filename}).`);
    }
    if (!lstat.isFile()) {
      throw new Error(`Invalid backup target: ${filename} is not a regular file.`);
    }

    const realCandidate = fs.realpathSync(candidatePath);
    if (!realCandidate.startsWith(resolvedDir + path.sep)) {
      throw new Error('Access denied: Resolved backup path escapes canonical directory.');
    }

    if (requireReadable) {
      try {
        fs.accessSync(candidatePath, fs.constants.R_OK);
      } catch (_err) {
        throw new Error(`Permission denied reading backup file: ${filename}`);
      }
    }

    return { backupDir, filePath: candidatePath, stats: lstat };
  }

  /**
   * Acquire an atomic operation lock
   */
  static acquireLock(operation = 'backup') {
    const backupDir = this.getBackupDirectory({ requireWritable: true });
    const lockFile = path.join(backupDir, BACKUP_CONSTANTS.LOCK_FILE);

    if (fs.existsSync(lockFile)) {
      try {
        const content = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        const ageMs = Date.now() - (content.timestamp || 0);
        if (ageMs < BACKUP_CONSTANTS.LOCK_TIMEOUT_MS) {
          throw new Error(
            `Another ${content.operation || 'backup/restore'} operation is already in progress (PID: ${content.pid}, age: ${Math.round(ageMs / 1000)}s).`
          );
        }
        logger.warn({ lockFile, ageMs }, '[DatabaseBackupService] Removing stale lock file');
      } catch (err) {
        if (err.message.includes('already in progress')) {
          throw err;
        }
        try { fs.unlinkSync(lockFile); } catch (_e) { /* ignore */ }
      }
    }

    const lockData = {
      operation,
      timestamp: Date.now(),
      pid: process.pid,
    };
    fs.writeFileSync(lockFile, JSON.stringify(lockData, null, 2), { mode: 0o640 });
    return lockFile;
  }

  /**
   * Checks whether an active (non-stale) operation lock currently exists.
   */
  static isLockActive() {
    try {
      const backupDir = this.getBackupDirectory();
      const lockFile = path.join(backupDir, BACKUP_CONSTANTS.LOCK_FILE);
      if (!fs.existsSync(lockFile)) return false;
      const content = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      const ageMs = Date.now() - (content.timestamp || 0);
      return ageMs < BACKUP_CONSTANTS.LOCK_TIMEOUT_MS;
    } catch (_e) {
      return false;
    }
  }

  /**
   * Release the operation lock
   */
  static releaseLock() {
    try {
      const backupDir = this.getBackupDirectory();
      const lockFile = path.join(backupDir, BACKUP_CONSTANTS.LOCK_FILE);
      if (fs.existsSync(lockFile)) {
        fs.unlinkSync(lockFile);
      }
    } catch (err) {
      logger.warn({ err: err.message }, '[DatabaseBackupService] Failed to cleanly remove lock file');
    }
  }

  /**
   * Calculates SHA-256 and MD5 checksums of a file in a single streaming pass.
   */
  static async calculateFileChecksums(filePath) {
    return new Promise((resolve, reject) => {
      const sha256 = crypto.createHash('sha256');
      const md5 = crypto.createHash('md5');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => {
        sha256.update(chunk);
        md5.update(chunk);
      });
      stream.on('end', () => resolve({
        sha256: sha256.digest('hex'),
        md5: md5.digest('hex'),
      }));
      stream.on('error', (err) => reject(err));
    });
  }

  /**
   * Calculates SHA-256 checksum of a file
   */
  static async calculateFileSha256(filePath) {
    const { sha256 } = await this.calculateFileChecksums(filePath);
    return sha256;
  }

  /**
   * Format timestamp for backup filename: YYYY-MM-DD_HH-mm-ss
   */
  static formatTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const year = date.getFullYear();
    const month = pad(date.getMonth() + 1);
    const day = pad(date.getDate());
    const hours = pad(date.getHours());
    const minutes = pad(date.getMinutes());
    const seconds = pad(date.getSeconds());
    return `${year}-${month}-${day}_${hours}-${minutes}-${seconds}`;
  }

  /**
   * Verify database connection is healthy
   */
  static async testConnection() {
    const { getDb } = await import('@/lib/db.js');
    const pool = getDb();
    const [rows] = await pool.query('SELECT 1 as is_alive');
    return rows && rows.length > 0;
  }

  /**
   * Detects installed mysql/mysqldump binary variant (Oracle vs MariaDB) for safe CLI flags.
   */
  static detectClientFlavor(binary = 'mysql') {
    const res = spawnSync(/*turbopackIgnore: true*/ binary, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (res.error || res.status !== 0) {
      return { available: false, isMariaDb: false, version: null };
    }
    const output = `${res.stdout || ''} ${res.stderr || ''}`.trim();
    return {
      available: true,
      isMariaDb: /mariadb/i.test(output),
      version: output,
    };
  }

  /**
   * Creates a protected 0600 temporary MySQL defaults-extra-file so credentials
   * never appear in process arguments or environment dumps.
   */
  static createTempClientCnf({ host, port, user, password }) {
    const tmpDir = os.tmpdir();
    const cnfPath = path.join(tmpDir, `.kucet_my_${process.pid}_${crypto.randomBytes(8).toString('hex')}.cnf`);
    const escapedPassword = String(password ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const content = [
      '[client]',
      `host=${host}`,
      `port=${Number(port) || 3306}`,
      `user="${String(user).replace(/"/g, '\\"')}"`,
      `password="${escapedPassword}"`,
      '',
    ].join('\n');
    fs.writeFileSync(cnfPath, content, { mode: 0o600 });
    return cnfPath;
  }

  /**
   * Validates an uncompressed or gzip-compressed SQL dump file end-to-end.
   * Rejects empty, truncated, corrupted, incomplete, or non-MySQL files.
   */
  static async verifyArchiveAndSqlStructure(
    filePath,
    isGzip,
    { expectedTables = null, requireCompletionFooter = false } = {}
  ) {
    return new Promise((resolve, reject) => {
      const readStream = fs.createReadStream(filePath);
      const sourceStream = isGzip ? readStream.pipe(zlib.createGunzip()) : readStream;

      let totalBytes = 0;
      let headChunk = '';
      let tailChunk = '';
      let lineRemainder = '';
      const exportedTables = new Set();

      const scanLineForObject = (line) => {
        const tableMatch = line.match(/^CREATE TABLE (?:IF NOT EXISTS )?`([^`]+)`/i);
        if (tableMatch?.[1]) {
          exportedTables.add(tableMatch[1]);
          return;
        }
        const viewMatch = line.match(/^CREATE (?:OR REPLACE )?(?:ALGORITHM=\S+ )?(?:DEFINER=\S+ )?(?:SQL SECURITY \S+ )?VIEW `([^`]+)`/i);
        if (viewMatch?.[1]) {
          exportedTables.add(viewMatch[1]);
        }
      };

      readStream.on('error', (err) => reject(new Error(`Failed to read backup file: ${err.message}`)));
      sourceStream.on('error', (err) => reject(new Error(`Backup archive is corrupted or truncated: ${err.message}`)));

      sourceStream.on('data', (chunk) => {
        const str = chunk.toString('utf8');
        totalBytes += chunk.length;
        if (headChunk.length < 4096) {
          headChunk += str.slice(0, 4096 - headChunk.length);
        }
        tailChunk = (tailChunk + str).slice(-4096);

        const combined = lineRemainder + str;
        const lines = combined.split(/\r?\n/);
        lineRemainder = lines.pop() ?? '';
        for (const line of lines) {
          scanLineForObject(line);
        }
      });

      sourceStream.on('end', () => {
        if (lineRemainder) {
          scanLineForObject(lineRemainder);
        }
        if (totalBytes < 100) {
          return reject(new Error(`Backup SQL content is suspiciously small (${totalBytes} bytes).`));
        }
        const hasHeader =
          headChunk.includes('MySQL dump') ||
          headChunk.includes('CREATE TABLE') ||
          headChunk.includes('Table structure') ||
          headChunk.includes('INSERT INTO') ||
          headChunk.includes('/*!40101');
        if (!hasHeader) {
          return reject(new Error('Backup content does not contain a valid MySQL dump header.'));
        }

        const hasCompletionFooter =
          tailChunk.includes('Dump completed') ||
          tailChunk.includes('SET SQL_NOTES=@OLD_SQL_NOTES');
        if (requireCompletionFooter && !hasCompletionFooter) {
          return reject(new Error('Backup SQL content is incomplete: missing dump completion footer.'));
        }

        if (Array.isArray(expectedTables) && expectedTables.length > 0) {
          const missingTables = expectedTables.filter((name) => !exportedTables.has(name));
          if (missingTables.length > 0) {
            return reject(
              new Error(
                `Backup SQL dump is missing ${missingTables.length} of ${expectedTables.length} database tables/views: ${missingTables.slice(0, 10).join(', ')}`
              )
            );
          }
        }

        resolve({
          totalBytes,
          hasCompletionFooter,
          exportedTableCount: exportedTables.size,
          exportedTables: Array.from(exportedTables),
        });
      });
    });
  }

  /**
   * Verifies checksum sidecar (if present) and full archive integrity for a backup file.
   */
  static async verifyBackupFile(filename, { requireChecksum = false } = {}) {
    const { filePath, stats } = this.resolveSafeBackupPath(filename, { requireReadable: true });
    if (stats.size <= 0) {
      throw new Error(`Backup file is empty (0 bytes): ${filename}`);
    }

    const sidecarPath = `${filePath}.sha256`;
    let expectedChecksum = null;
    if (fs.existsSync(sidecarPath)) {
      const sidecarStat = fs.lstatSync(sidecarPath);
      if (sidecarStat.isSymbolicLink() || !sidecarStat.isFile()) {
        throw new Error(`Invalid checksum sidecar for ${filename}.`);
      }
      const raw = fs.readFileSync(sidecarPath, 'utf8').trim();
      expectedChecksum = raw.split(/\s+/)[0]?.toLowerCase() || null;
    } else if (requireChecksum) {
      throw new Error(`Missing SHA-256 checksum sidecar for ${filename}.`);
    }

    const actualChecksum = await this.calculateFileSha256(filePath);
    if (expectedChecksum && actualChecksum !== expectedChecksum) {
      throw new Error(`SHA-256 checksum mismatch for ${filename}. File may be corrupted or tampered with.`);
    }

    const structure = await this.verifyArchiveAndSqlStructure(filePath, filename.endsWith('.gz'));

    return {
      filename,
      sizeBytes: stats.size,
      checksum: actualChecksum,
      checksumVerified: Boolean(expectedChecksum),
      checksumStatus: expectedChecksum ? 'VERIFIED' : 'MISSING',
      ...structure,
    };
  }

  /**
   * Writes local operational status file so health checks remain accurate even if DB is down.
   */
  static writeLocalStatus(statusFilename, payload) {
    try {
      const backupDir = this.getBackupDirectory({ requireWritable: true });
      const target = path.join(backupDir, statusFilename);
      const tmp = `${target}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o640 });
      fs.renameSync(tmp, target);
    } catch (err) {
      logger.warn({ err: err.message, statusFilename }, '[DatabaseBackupService] Failed writing local status sidecar');
    }
  }

  /**
   * Reads a local JSON status sidecar safely.
   */
  static readLocalStatus(statusFilename) {
    try {
      const backupDir = this.getBackupDirectory();
      const target = path.join(backupDir, statusFilename);
      if (!fs.existsSync(target)) return null;
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      return JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch (_e) {
      return null;
    }
  }

  /**
   * Executes native mysqldump CLI using protected 0600 defaults-extra-file.
   */
  static async dumpWithNativeCli({ host, port, user, password, database, sslEnabled, outSqlPath }) {
    const flavor = this.detectClientFlavor('mysqldump');
    if (!flavor.available) {
      return false;
    }

    const cnfPath = this.createTempClientCnf({ host, port, user, password });
    try {
      const args = [
        `--defaults-extra-file=${cnfPath}`,
        '--single-transaction',
        '--quick',
        '--routines',
        '--triggers',
        '--events',
        '--hex-blob',
        '--no-tablespaces',
      ];
      if (sslEnabled) {
        if (flavor.isMariaDb) {
          args.push('--ssl', '--ssl-verify-server-cert');
        } else {
          args.push('--ssl-mode=REQUIRED');
        }
      } else if (flavor.isMariaDb) {
        args.push('--skip-ssl');
      }
      args.push(database);

      await new Promise((resolve, reject) => {
        const outStream = fs.createWriteStream(outSqlPath, { mode: 0o600 });
        const proc = spawn('mysqldump', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stderrText = '';

        proc.stdout.pipe(outStream);
        proc.stderr.on('data', (d) => { stderrText += d.toString(); });

        const timer = setTimeout(() => {
          proc.kill('SIGTERM');
          reject(new Error('mysqldump timed out after 5 minutes.'));
        }, 5 * 60 * 1000);

        proc.on('error', (err) => {
          clearTimeout(timer);
          outStream.destroy();
          reject(err);
        });

        outStream.on('error', (err) => {
          clearTimeout(timer);
          proc.kill('SIGTERM');
          reject(err);
        });

        proc.on('close', (code) => {
          clearTimeout(timer);
          outStream.end(() => {
            if (code === 0) {
              resolve();
            } else {
              reject(new Error(`mysqldump exited with code ${code}: ${stderrText.trim() || 'unknown error'}`));
            }
          });
        });
      });

      return true;
    } finally {
      try { if (fs.existsSync(cnfPath)) fs.unlinkSync(cnfPath); } catch (_e) { /* ignore */ }
    }
  }

  /**
   * Resolves explicit backup engine, target environment, and connection settings.
   * Fail-closed when targetEnv is 'testing': requires explicit TiDB testing config
   * and refuses native mysqldump --single-transaction or production DB targets.
   */
  static resolveBackupConfig({ engine, targetEnv, env = process.env } = {}) {
    const resolvedTargetEnv = String(targetEnv ?? env.BACKUP_TARGET_ENV ?? '').trim().toLowerCase();
    const rawEngine = String(engine ?? env.BACKUP_ENGINE ?? BACKUP_CONSTANTS.BACKUP_ENGINES.AUTO).trim().toLowerCase();
    const validEngines = new Set(Object.values(BACKUP_CONSTANTS.BACKUP_ENGINES));
    if (!validEngines.has(rawEngine)) {
      throw new Error(`Invalid BACKUP_ENGINE "${rawEngine}". Expected one of: ${Array.from(validEngines).join(', ')}.`);
    }

    if (resolvedTargetEnv === BACKUP_CONSTANTS.BACKUP_TARGET_ENVS.TESTING) {
      const dbHost = String(env.DB_HOST || '').trim();
      const dbPort = parseInt(env.DB_PORT, 10);
      const dbUser = String(env.DB_USER || '').trim();
      const dbPassword = env.DB_PASSWORD ?? '';
      const dbDatabase = String(env.DB_DATABASE || '').trim();

      if (!dbHost || !dbPort || !dbUser || !dbPassword || !dbDatabase) {
        throw new Error('Testing backup requires explicit DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, and DB_DATABASE.');
      }
      if (dbDatabase === 'kucet_cms' || dbDatabase === 'kucet_event') {
        throw new Error(`Testing backup refused: database "${dbDatabase}" is a protected production database name.`);
      }
      const expectedDb = String(env.BACKUP_EXPECTED_DATABASE || 'college_db').trim();
      if (dbDatabase !== expectedDb) {
        throw new Error(`Testing backup target mismatch: expected DB_DATABASE="${expectedDb}", got "${dbDatabase}".`);
      }
      if (!dbHost.includes('tidbcloud.com')) {
        throw new Error('Testing backup refused: DB_HOST must explicitly target a TiDB Cloud endpoint.');
      }
      if (env.DB_SSL === 'false') {
        throw new Error('Testing backup refused: TLS (DB_SSL) cannot be disabled for TiDB Cloud.');
      }

      const resolvedEngine =
        rawEngine === BACKUP_CONSTANTS.BACKUP_ENGINES.AUTO
          ? BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM
          : rawEngine;

      if (resolvedEngine !== BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM) {
        throw new Error(
          `Backup engine "${resolvedEngine}" is incompatible with TiDB testing backups. Use BACKUP_ENGINE=mysqldump-npm.`
        );
      }

      return {
        targetEnv: resolvedTargetEnv,
        engine: resolvedEngine,
        dbHost,
        dbPort,
        dbUser,
        dbPassword,
        dbDatabase,
        isSsl: true,
        isTiDB: true,
      };
    }

    const dbHost = String(env.DB_HOST || '127.0.0.1').trim();
    const dbPort = parseInt(env.DB_PORT, 10) || (dbHost.includes('tidbcloud.com') ? 4000 : 3306);
    const dbUser = String(env.DB_USER || 'root').trim();
    const dbPassword = env.DB_PASSWORD ?? '';
    const dbDatabase = String(env.DB_DATABASE || 'kucet_cms').trim();
    const isTiDB = dbHost.includes('tidbcloud.com');
    const isSsl = env.DB_SSL === 'true' || isTiDB;

    return {
      targetEnv: resolvedTargetEnv || 'default',
      engine: rawEngine,
      dbHost,
      dbPort,
      dbUser,
      dbPassword,
      dbDatabase,
      isSsl,
      isTiDB,
    };
  }

  /**
   * Inspects live database object inventory (tables, views, triggers, routines, events)
   * over TLS so completeness can be verified against the generated SQL dump.
   */
  static async inspectDatabaseInventory({ host, port, user, password, database, sslEnabled }) {
    const mysql2 = await import('mysql2/promise');
    const conn = await mysql2.createConnection({
      host,
      port,
      user,
      password,
      database,
      ssl: sslEnabled ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
    });

    try {
      const [tableRows] = await conn.query(`SHOW FULL TABLES FROM \`${database.replace(/`/g, '')}\``);
      const baseTables = [];
      const views = [];
      for (const row of tableRows || []) {
        const values = Object.values(row);
        const name = values[0];
        const tableType = String(values[1] || 'BASE TABLE').toUpperCase();
        if (tableType === 'VIEW') {
          views.push(name);
        } else {
          baseTables.push(name);
        }
      }

      const [triggers] = await conn.query(`SHOW TRIGGERS FROM \`${database.replace(/`/g, '')}\``);
      const [procedures] = await conn.query('SHOW PROCEDURE STATUS WHERE Db = ?', [database]);
      const [functions] = await conn.query('SHOW FUNCTION STATUS WHERE Db = ?', [database]);
      const [events] = await conn.query(`SHOW EVENTS FROM \`${database.replace(/`/g, '')}\``);

      return {
        tableNames: [...baseTables, ...views],
        baseTableCount: baseTables.length,
        viewCount: views.length,
        totalTableCount: baseTables.length + views.length,
        triggerCount: Array.isArray(triggers) ? triggers.length : 0,
        procedureCount: Array.isArray(procedures) ? procedures.length : 0,
        functionCount: Array.isArray(functions) ? functions.length : 0,
        eventCount: Array.isArray(events) ? events.length : 0,
      };
    } finally {
      await conn.end();
    }
  }

  /**
   * Executes pure-JavaScript mysqldump npm engine over TLS without --single-transaction
   * or SAVEPOINT sp lock-cycling, streaming rows to disk in 500-row batches.
   * Note: Tables are dumped sequentially without a cross-table snapshot transaction.
   */
  static async dumpWithNpmMysqldump({ host, port, user, password, database, sslEnabled, outSqlPath }) {
    try {
      await mysqldump({
        connection: {
          host,
          port,
          user,
          password,
          database,
          ssl: sslEnabled ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
        },
        dumpToFile: outSqlPath,
        dump: {
          schema: {
            format: false,
            autoIncrement: true,
            engine: true,
            table: { ifNotExist: false, dropIfExist: true, charset: true },
            view: { createOrReplace: true },
          },
          data: {
            format: false,
            verbose: true,
            lockTables: false,
            returnFromFunction: false,
            maxRowsPerInsertStatement: 500,
          },
          trigger: {
            delimiter: ';;',
            dropIfExist: true,
            definer: false,
          },
        },
      });
    } catch (err) {
      const details = [err?.code, err?.errno ? `errno=${err.errno}` : null, err?.sqlState ? `sqlState=${err.sqlState}` : null]
        .filter(Boolean)
        .join(', ');
      const suffix = details ? ` (${details})` : '';
      throw new Error(`mysqldump-npm failed: ${err?.message || 'unknown error'}${suffix}`);
    }
  }

  /**
   * Creates a consistent database backup atomically and verifies integrity before publishing.
   */
  static async createBackup(options = {}) {
    const {
      triggeredBy = 'SYSTEM_CRON',
      type = BACKUP_CONSTANTS.BACKUP_TYPES.SCHEDULED,
      engine,
      targetEnv,
      _holdingLock = false,
    } = options;

    const startTime = Date.now();
    const startedAt = new Date(startTime).toISOString();
    const config = this.resolveBackupConfig({ engine, targetEnv });
    const backupDir = this.getBackupDirectory({ requireWritable: true });
    if (!_holdingLock) {
      this.acquireLock(`backup-${type.toLowerCase()}`);
    }

    const timestampStr = this.formatTimestamp();
    const uniqueSuffix = crypto.randomBytes(3).toString('hex');
    const suffix = type === BACKUP_CONSTANTS.BACKUP_TYPES.EMERGENCY_PRE_RESTORE ? '_emergency_pre_restore' : '';
    const filenamePrefix =
      config.targetEnv === BACKUP_CONSTANTS.BACKUP_TARGET_ENVS.TESTING
        ? `${BACKUP_CONSTANTS.CLOUDINARY_TESTING_PREFIX}${config.dbDatabase}_`
        : BACKUP_CONSTANTS.FILENAME_PREFIX;
    const finalFilename = `${filenamePrefix}${timestampStr}${suffix}.sql.gz`;
    const finalFilePath = path.join(backupDir, finalFilename);
    const tempSqlPath = path.join(backupDir, `.tmp_${finalFilename}.${uniqueSuffix}.sql`);
    const tempGzPath = path.join(backupDir, `.tmp_${finalFilename}.${uniqueSuffix}.gz`);

    let logId = null;
    let usedEngine = config.engine;
    let inventory = null;

    try {
      if (fs.existsSync(finalFilePath)) {
        throw new Error(`Refusing to overwrite existing backup file: ${finalFilename}`);
      }

      logger.info(
        { finalFilename, type, triggeredBy, engine: config.engine, targetEnv: config.targetEnv, database: config.dbDatabase },
        '[DatabaseBackupService] Starting database backup'
      );

      // 1. Verify DB reachability
      await this.testConnection();

      // 2. Insert initial log record
      try {
        const [insertResult] = await db.insert(databaseBackupLogs).values({
          filename: finalFilename,
          file_path: finalFilename, // Never store absolute server paths
          backup_type: type,
          status: BACKUP_CONSTANTS.STATUS.IN_PROGRESS,
          triggered_by: String(triggeredBy),
          created_at: new Date(),
        });
        logId = insertResult?.insertId || null;
      } catch (dbLogErr) {
        logger.warn({ err: dbLogErr.message }, '[DatabaseBackupService] Initial log insertion warning');
      }

      // 3. Database Dump (explicit engine selection; testing TiDB uses mysqldump-npm exclusively)
      if (config.engine === BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM) {
        inventory = await this.inspectDatabaseInventory({
          host: config.dbHost,
          port: config.dbPort,
          user: config.dbUser,
          password: config.dbPassword,
          database: config.dbDatabase,
          sslEnabled: config.isSsl,
        });
        if (inventory.procedureCount > 0 || inventory.functionCount > 0 || inventory.eventCount > 0) {
          logger.warn(
            {
              procedureCount: inventory.procedureCount,
              functionCount: inventory.functionCount,
              eventCount: inventory.eventCount,
            },
            '[DatabaseBackupService] mysqldump-npm does not export stored routines or scheduled events'
          );
        }
        await this.dumpWithNpmMysqldump({
          host: config.dbHost,
          port: config.dbPort,
          user: config.dbUser,
          password: config.dbPassword,
          database: config.dbDatabase,
          sslEnabled: config.isSsl,
          outSqlPath: tempSqlPath,
        });
        usedEngine = BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM;
      } else if (config.engine === BACKUP_CONSTANTS.BACKUP_ENGINES.NATIVE_CLI) {
        const usedNative = await this.dumpWithNativeCli({
          host: config.dbHost,
          port: config.dbPort,
          user: config.dbUser,
          password: config.dbPassword,
          database: config.dbDatabase,
          sslEnabled: config.isSsl,
          outSqlPath: tempSqlPath,
        });
        if (!usedNative) {
          throw new Error('Native mysqldump CLI binary is unavailable (BACKUP_ENGINE=native-cli refuses silent fallback).');
        }
        usedEngine = BACKUP_CONSTANTS.BACKUP_ENGINES.NATIVE_CLI;
      } else {
        const usedNative = await this.dumpWithNativeCli({
          host: config.dbHost,
          port: config.dbPort,
          user: config.dbUser,
          password: config.dbPassword,
          database: config.dbDatabase,
          sslEnabled: config.isSsl,
          outSqlPath: tempSqlPath,
        });
        if (usedNative) {
          usedEngine = BACKUP_CONSTANTS.BACKUP_ENGINES.NATIVE_CLI;
        } else {
          await this.dumpWithNpmMysqldump({
            host: config.dbHost,
            port: config.dbPort,
            user: config.dbUser,
            password: config.dbPassword,
            database: config.dbDatabase,
            sslEnabled: config.isSsl,
            outSqlPath: tempSqlPath,
          });
          usedEngine = BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM;
        }
      }

      // 4. Validate exported SQL file before compressing
      if (!fs.existsSync(tempSqlPath)) {
        throw new Error(`${usedEngine} failed: temporary SQL file was not generated.`);
      }
      const sqlValidation = await this.verifyArchiveAndSqlStructure(tempSqlPath, false, {
        expectedTables: inventory?.tableNames || null,
        requireCompletionFooter: usedEngine === BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM,
      });

      // 5. Compress to .tmp.gz
      await new Promise((resolve, reject) => {
        const readStream = fs.createReadStream(tempSqlPath);
        const gzipStream = zlib.createGzip({ level: 9 });
        const writeStream = fs.createWriteStream(tempGzPath, { mode: 0o640 });

        readStream.on('error', reject);
        gzipStream.on('error', reject);
        writeStream.on('error', reject);
        writeStream.on('finish', resolve);

        readStream.pipe(gzipStream).pipe(writeStream);
      });

      if (fs.existsSync(tempSqlPath)) {
        fs.unlinkSync(tempSqlPath);
      }

      // 6. Verify compressed archive integrity BEFORE computing checksum and publishing
      const gzValidation = await this.verifyArchiveAndSqlStructure(tempGzPath, true, {
        expectedTables: inventory?.tableNames || null,
        requireCompletionFooter: usedEngine === BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM,
      });

      // 7. Calculate SHA-256 and MD5 Checksums of verified compressed backup
      const { sha256: sha256Checksum, md5: md5Checksum } = await this.calculateFileChecksums(tempGzPath);
      const compressedSize = fs.statSync(tempGzPath).size;

      // 8. Atomic publish (.sql.gz + .sha256) with least-privilege permissions (0640)
      const checksumSidecarPath = `${finalFilePath}.sha256`;
      const tempSidecarPath = `${checksumSidecarPath}.tmp.${uniqueSuffix}`;
      fs.writeFileSync(tempSidecarPath, `${sha256Checksum}  ${finalFilename}\n`, { mode: 0o640 });

      fs.renameSync(tempGzPath, finalFilePath);
      fs.renameSync(tempSidecarPath, checksumSidecarPath);

      try {
        fs.chmodSync(finalFilePath, 0o640);
        fs.chmodSync(checksumSidecarPath, 0o640);
      } catch (_e) { /* ignore fs limitation */ }

      const durationMs = Date.now() - startTime;
      const completedAt = new Date().toISOString();
      const tableCount = inventory?.totalTableCount ?? gzValidation.exportedTableCount ?? sqlValidation.exportedTableCount;
      const consistencyGuaranteed = usedEngine !== BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM;
      const consistencyNote = consistencyGuaranteed
        ? 'Single-transaction consistent snapshot (--single-transaction).'
        : 'Sequential per-table TiDB MVCC read via mysqldump-npm (no cross-table snapshot transaction).';

      // 9. Retention Pruning (14 days; skip during emergency pre-restore to avoid touching files mid-restore)
      const pruneReport =
        type === BACKUP_CONSTANTS.BACKUP_TYPES.EMERGENCY_PRE_RESTORE
          ? { prunedCount: 0, prunedFiles: [], retainedCount: null }
          : await this.pruneRetention(BACKUP_CONSTANTS.RETENTION_DAYS, { _holdingLock: true });

      // 10. Update local status sidecar & DB log
      this.writeLocalStatus(BACKUP_CONSTANTS.STATUS_FILE, {
        status: BACKUP_CONSTANTS.STATUS.SUCCESS,
        filename: finalFilename,
        database: config.dbDatabase,
        environment: config.targetEnv,
        engine: usedEngine,
        tableCount,
        sizeBytes: compressedSize,
        checksum: sha256Checksum,
        md5: md5Checksum,
        consistencyGuaranteed,
        type,
        triggeredBy: String(triggeredBy),
        durationMs,
        startedAt,
        completedAt,
      });

      if (logId) {
        try {
          await db.update(databaseBackupLogs).set({
            status: BACKUP_CONSTANTS.STATUS.SUCCESS,
            file_size_bytes: compressedSize,
            checksum_sha256: sha256Checksum,
            duration_ms: durationMs,
            completed_at: new Date(),
          }).where(eq(databaseBackupLogs.id, logId));
        } catch (dbUpdateErr) {
          logger.warn({ err: dbUpdateErr.message }, '[DatabaseBackupService] DB log update warning');
        }
      }

      logger.info({
        finalFilename,
        engine: usedEngine,
        targetEnv: config.targetEnv,
        tableCount,
        sizeBytes: compressedSize,
        checksum: sha256Checksum,
        md5: md5Checksum,
        durationMs,
        prunedCount: pruneReport.prunedCount,
      }, '[DatabaseBackupService] Database backup completed successfully');

      return {
        success: true,
        logId,
        filename: finalFilename,
        database: config.dbDatabase,
        environment: config.targetEnv,
        engine: usedEngine,
        tableCount,
        baseTableCount: inventory?.baseTableCount ?? tableCount,
        viewCount: inventory?.viewCount ?? 0,
        triggerCount: inventory?.triggerCount ?? 0,
        procedureCount: inventory?.procedureCount ?? 0,
        functionCount: inventory?.functionCount ?? 0,
        eventCount: inventory?.eventCount ?? 0,
        sizeBytes: compressedSize,
        uncompressedBytes: sqlValidation.totalBytes,
        checksum: sha256Checksum,
        md5: md5Checksum,
        hasCompletionFooter: gzValidation.hasCompletionFooter,
        consistencyGuaranteed,
        consistencyNote,
        startedAt,
        completedAt,
        durationMs,
        pruneReport,
      };
    } catch (error) {
      logger.error({ err: error.message, finalFilename, engine: usedEngine }, '[DatabaseBackupService] Backup creation failed');

      for (const tmp of [tempSqlPath, tempGzPath]) {
        if (fs.existsSync(/*turbopackIgnore: true*/ tmp)) {
          try { fs.unlinkSync(/*turbopackIgnore: true*/ tmp); } catch (_e) { /* ignore */ }
        }
      }

      this.writeLocalStatus(BACKUP_CONSTANTS.STATUS_FILE, {
        status: BACKUP_CONSTANTS.STATUS.FAILED,
        filename: finalFilename,
        database: config.dbDatabase,
        environment: config.targetEnv,
        engine: usedEngine,
        error: error.message,
        type,
        triggeredBy: String(triggeredBy),
        durationMs: Date.now() - startTime,
        startedAt,
        completedAt: new Date().toISOString(),
      });

      if (logId) {
        try {
          await db.update(databaseBackupLogs).set({
            status: BACKUP_CONSTANTS.STATUS.FAILED,
            error_message: error.message,
            duration_ms: Date.now() - startTime,
            completed_at: new Date(),
          }).where(eq(databaseBackupLogs.id, logId));
        } catch (_e) { /* ignore */ }
      }

      throw error;
    } finally {
      if (!_holdingLock) {
        this.releaseLock();
      }
    }
  }

  /**
   * Pruning Retention Policy:
   * - Retains routine backups for 14 days (configurable).
   * - Protects emergency pre-restore snapshots for EMERGENCY_RETENTION_DAYS (30 days).
   * - INVIOLABLE SAFETY: Never deletes the newest/latest valid backup regardless of age.
   * - Refuses to prune while another backup/restore lock is active.
   * - Rejects symlinks and files escaping canonical directory.
   */
  static async pruneRetention(retentionDays = BACKUP_CONSTANTS.RETENTION_DAYS, { _holdingLock = false } = {}) {
    if (!_holdingLock && this.isLockActive()) {
      throw new Error('Cannot prune backups while another backup or restore operation is in progress.');
    }

    const backupDir = this.getBackupDirectory({ requireWritable: true });
    const resolvedDir = fs.realpathSync(backupDir);
    logger.info({ retentionDays, backupDir }, '[DatabaseBackupService] Evaluating backup retention');

    const files = fs.readdirSync(backupDir)
      .filter((f) => BACKUP_CONSTANTS.BACKUP_FILENAME_REGEX.test(f) && !f.startsWith('.'))
      .map((filename) => {
        const fullPath = path.join(backupDir, filename);
        const lstat = fs.lstatSync(fullPath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
        if (!fs.realpathSync(fullPath).startsWith(resolvedDir + path.sep)) return null;
        return {
          filename,
          fullPath,
          size: lstat.size,
          mtime: lstat.mtimeMs,
          isEmergency: filename.includes('_emergency_pre_restore'),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length <= 1) {
      logger.info('[DatabaseBackupService] Only 0 or 1 backup exists. Skipping retention pruning.');
      return { prunedCount: 0, prunedFiles: [], retainedCount: files.length };
    }

    const now = Date.now();
    const routineCutoffMs = now - retentionDays * 24 * 60 * 60 * 1000;
    const emergencyRetentionDays = Math.max(retentionDays, BACKUP_CONSTANTS.EMERGENCY_RETENTION_DAYS);
    const emergencyCutoffMs = now - emergencyRetentionDays * 24 * 60 * 60 * 1000;
    const prunedFiles = [];

    // Keep index 0 (newest backup) ALWAYS.
    for (let i = 1; i < files.length; i++) {
      const file = files[i];
      const cutoff = file.isEmergency ? emergencyCutoffMs : routineCutoffMs;
      if (file.mtime < cutoff) {
        try {
          fs.unlinkSync(file.fullPath);
          const sidecar = `${file.fullPath}.sha256`;
          if (fs.existsSync(sidecar) && !fs.lstatSync(sidecar).isSymbolicLink()) {
            fs.unlinkSync(sidecar);
          }
          prunedFiles.push(file.filename);
          logger.info({ filename: file.filename }, '[DatabaseBackupService] Expired backup removed');
        } catch (unlinkErr) {
          logger.warn({ filename: file.filename, err: unlinkErr.message }, '[DatabaseBackupService] Failed to prune backup');
        }
      }
    }

    return {
      prunedCount: prunedFiles.length,
      prunedFiles,
      retainedCount: files.length - prunedFiles.length,
    };
  }

  /**
   * Lists all local backups with real permission, checksum verification, and DB log metadata.
   * Never exposes absolute filesystem paths to callers.
   */
  static async listBackups() {
    const backupDir = this.getBackupDirectory();
    if (!fs.existsSync(backupDir)) {
      return [];
    }

    const resolvedDir = fs.realpathSync(backupDir);

    let dbLogs = [];
    try {
      dbLogs = await db.select().from(databaseBackupLogs).orderBy(desc(databaseBackupLogs.created_at)).limit(100);
    } catch (_e) {
      logger.warn('[DatabaseBackupService] Could not query databaseBackupLogs table');
    }

    const dbLogsMap = new Map();
    dbLogs.forEach((log) => {
      dbLogsMap.set(log.filename, log);
    });

    const rawFilenames = fs.readdirSync(backupDir)
      .filter((f) => BACKUP_CONSTANTS.BACKUP_FILENAME_REGEX.test(f) && !f.startsWith('.'));

    const fileEntries = await Promise.all(
      rawFilenames.map(async (filename) => {
        const fullPath = path.join(backupDir, filename);
        try {
          const lstat = fs.lstatSync(fullPath);
          if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
          if (!fs.realpathSync(fullPath).startsWith(resolvedDir + path.sep)) return null;

          const dbLog = dbLogsMap.get(filename);
          let readable = false;
          try {
            fs.accessSync(fullPath, fs.constants.R_OK);
            readable = true;
          } catch (_e) {
            readable = false;
          }

          let expectedChecksum = dbLog?.checksum_sha256 || null;
          const sidecarPath = `${fullPath}.sha256`;
          if (fs.existsSync(sidecarPath) && !fs.lstatSync(sidecarPath).isSymbolicLink()) {
            try {
              const content = fs.readFileSync(sidecarPath, 'utf8').trim();
              const parsed = content.split(/\s+/)[0]?.toLowerCase();
              if (parsed && /^[a-f0-9]{64}$/.test(parsed)) {
                expectedChecksum = parsed;
              }
            } catch (_e) { /* ignore */ }
          }

          let checksumStatus = 'MISSING';
          if (!readable) {
            checksumStatus = 'UNREADABLE';
          } else if (lstat.size <= 0) {
            checksumStatus = 'EMPTY';
          } else if (expectedChecksum) {
            const cacheKey = `${filename}:${lstat.size}:${lstat.mtimeMs}:${expectedChecksum}`;
            if (_checksumVerifyCache.has(cacheKey)) {
              checksumStatus = _checksumVerifyCache.get(cacheKey);
            } else {
              try {
                const actual = await this.calculateFileSha256(fullPath);
                checksumStatus = actual === expectedChecksum ? 'VERIFIED' : 'MISMATCH';
                if (_checksumVerifyCache.size >= MAX_VERIFY_CACHE_ENTRIES) {
                  _checksumVerifyCache.clear();
                }
                _checksumVerifyCache.set(cacheKey, checksumStatus);
              } catch (_e) {
                checksumStatus = 'UNREADABLE';
              }
            }
          }

          const isEmergency = filename.includes('_emergency_pre_restore');
          const backupType = dbLog?.backup_type || (isEmergency ? 'EMERGENCY_PRE_RESTORE' : 'SCHEDULED');

          return {
            name: filename,
            filename,
            size: lstat.size,
            created_at: dbLog?.created_at ? new Date(dbLog.created_at).toISOString() : new Date(lstat.mtime).toISOString(),
            checksum_sha256: expectedChecksum,
            checksum_status: checksumStatus,
            readable,
            etag: expectedChecksum ? expectedChecksum.slice(0, 16) : null,
            status: dbLog?.status || (lstat.size > 0 ? 'SUCCESS' : 'FAILED'),
            backup_type: backupType,
            isEmergency,
            duration_ms: dbLog?.duration_ms || null,
          };
        } catch (_err) {
          return null;
        }
      })
    );

    return fileEntries
      .filter(Boolean)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  /**
   * Returns complete operational metadata + backup list for the infrastructure dashboard & health endpoints.
   */
  static async getBackupRegistrySummary() {
    const backups = await this.listBackups();
    const lastBackupStatus = this.readLocalStatus(BACKUP_CONSTANTS.STATUS_FILE);
    const offsiteStatus = this.readLocalStatus(BACKUP_CONSTANTS.OFFSITE_STATUS_FILE);
    const lockActive = this.isLockActive();

    const verifiedBackups = backups.filter((b) => b.readable && b.checksum_status === 'VERIFIED' && b.size > 0);
    const latestBackup = backups[0] || null;
    const latestVerifiedBackup = verifiedBackups[0] || null;
    const unreadableCount = backups.filter((b) => !b.readable).length;
    const mismatchCount = backups.filter((b) => b.checksum_status === 'MISMATCH').length;

    const latestTimeMs = latestVerifiedBackup ? new Date(latestVerifiedBackup.created_at).getTime() : 0;
    const ageHours = latestTimeMs ? (Date.now() - latestTimeMs) / (1000 * 60 * 60) : null;
    const isOverdue = ageHours === null || ageHours > BACKUP_CONSTANTS.OVERDUE_THRESHOLD_HOURS;

    return {
      backups,
      meta: {
        schedule: BACKUP_CONSTANTS.SCHEDULE_CRON,
        scheduleLabel: BACKUP_CONSTANTS.SCHEDULE_LABEL,
        timezone: BACKUP_CONSTANTS.TIMEZONE,
        retentionDays: BACKUP_CONSTANTS.RETENTION_DAYS,
        emergencyRetentionDays: BACKUP_CONSTANTS.EMERGENCY_RETENTION_DAYS,
        totalCount: backups.length,
        verifiedCount: verifiedBackups.length,
        unreadableCount,
        mismatchCount,
        lockActive,
        isOverdue,
        latestBackupAt: latestBackup?.created_at || null,
        latestVerifiedBackup: latestVerifiedBackup
          ? {
              filename: latestVerifiedBackup.filename,
              created_at: latestVerifiedBackup.created_at,
              size: latestVerifiedBackup.size,
              checksum_sha256: latestVerifiedBackup.checksum_sha256,
            }
          : null,
        lastRunStatus: lastBackupStatus,
        offsiteStatus: offsiteStatus || { status: 'not_configured' },
      },
    };
  }

  /**
   * Restores a database snapshot through a strict fail-closed state machine:
   * REQUESTED -> AUTHORIZED -> BACKUP_VERIFIED -> TARGET_VALIDATED ->
   * PRE_RESTORE_SNAPSHOT_CREATED -> RESTORE_LOCK_ACQUIRED -> RESTORE_EXECUTED ->
   * DATABASE_VALIDATED -> SUCCESS / FAILED
   */
  static async restoreBackup({
    filename,
    adminEmail,
    confirmPhrase,
    target,
    confirmTargetDatabase,
  }) {
    let state = BACKUP_CONSTANTS.RESTORE_STATES.REQUESTED;

    if (!filename) {
      throw new Error('Filename is required.');
    }

    if (!confirmPhrase || (confirmPhrase !== BACKUP_CONSTANTS.RESTORE_CONFIRM_PHRASE && confirmPhrase !== 'RESTORE_DATABASE')) {
      throw new Error(`Restoration aborted: confirmation phrase must be exactly "${BACKUP_CONSTANTS.RESTORE_CONFIRM_PHRASE}".`);
    }

    if (!adminEmail) {
      throw new Error('Authorized administrator identity is required for database restoration.');
    }
    state = BACKUP_CONSTANTS.RESTORE_STATES.AUTHORIZED;

    // 1. Validate filename, path, symlink safety, readability, SHA-256, and full gzip/SQL integrity
    const verifiedBackup = await this.verifyBackupFile(filename);
    state = BACKUP_CONSTANTS.RESTORE_STATES.BACKUP_VERIFIED;

    // 2. Validate explicit restore target (staging / development / local / production-vps / production-tidb)
    const targetConfig = resolveRestoreTarget({
      target,
      confirmTargetDatabase,
      env: process.env,
    });
    assertBackupMatchesTargetDatabase(filename, targetConfig.database);
    state = BACKUP_CONSTANTS.RESTORE_STATES.TARGET_VALIDATED;

    // 3. Acquire continuous restore lock BEFORE emergency snapshot
    this.acquireLock('restore');
    state = BACKUP_CONSTANTS.RESTORE_STATES.RESTORE_LOCK_ACQUIRED;

    const { backupDir, filePath: targetFilePath } = this.resolveSafeBackupPath(filename, { requireReadable: true });
    let tempDecompressedPath = null;

    try {
      logger.warn(
        {
          state,
          filename,
          adminEmail,
          target: targetConfig.target,
          host: targetConfig.sanitizedHost,
          database: targetConfig.database,
          checksum: verifiedBackup.checksum,
        },
        '[DatabaseBackupService] INITIATING GUARDED RESTORE PROCEDURE'
      );

      // 4. Mandatory Emergency Pre-Restore Snapshot (holding the same lock atomically)
      logger.info('[DatabaseBackupService] Creating mandatory emergency pre-restore snapshot...');
      let emergencyResult;
      try {
        emergencyResult = await this.createBackup({
          triggeredBy: adminEmail,
          type: BACKUP_CONSTANTS.BACKUP_TYPES.EMERGENCY_PRE_RESTORE,
          _holdingLock: true,
        });
        state = BACKUP_CONSTANTS.RESTORE_STATES.PRE_RESTORE_SNAPSHOT_CREATED;
      } catch (emergencyErr) {
        throw new Error(
          `MANDATORY EMERGENCY BACKUP FAILED: ${emergencyErr.message}. Aborting restoration to prevent data loss.`
        );
      }

      // 5. Decompress full archive to temporary .sql file inside backupDir
      let sqlFilePathToExecute = targetFilePath;
      if (filename.endsWith('.gz')) {
        tempDecompressedPath = path.join(
          backupDir,
          `.tmp_restore_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.sql`
        );
        await new Promise((resolve, reject) => {
          const readStream = fs.createReadStream(targetFilePath);
          const gunzipStream = zlib.createGunzip();
          const writeStream = fs.createWriteStream(tempDecompressedPath, { mode: 0o600 });

          readStream.on('error', reject);
          gunzipStream.on('error', reject);
          writeStream.on('error', reject);
          writeStream.on('finish', resolve);

          readStream.pipe(gunzipStream).pipe(writeStream);
        });
        sqlFilePathToExecute = tempDecompressedPath;
      }

      // 6. Execute SQL via native MySQL client against validated targetConfig
      await this.executeSqlFile(sqlFilePathToExecute, targetConfig);
      state = BACKUP_CONSTANTS.RESTORE_STATES.RESTORE_EXECUTED;

      // 7. Post-Restore Database Validation
      const tableCount = await this.verifyPostRestore(targetConfig);
      state = BACKUP_CONSTANTS.RESTORE_STATES.DATABASE_VALIDATED;

      // 8. Rebuild Domain Caches
      try {
        await DisasterRecoveryService.rebuildDomainCaches();
      } catch (cacheErr) {
        logger.warn({ err: cacheErr.message }, '[DatabaseBackupService] Domain cache rebuild warning post-restore');
      }

      // 9. Audit Log
      try {
        await db.insert(auditLogs).values({
          user_id: 1,
          user_type: 'admin',
          action: 'DATABASE_RESTORE',
          target_type: 'database',
          target_id: `${targetConfig.target}:${targetConfig.database}:${filename}`,
          payload_after: {
            restoredFilename: filename,
            target: targetConfig.target,
            database: targetConfig.database,
            emergencyBackupFilename: emergencyResult.filename,
            verifiedTables: tableCount,
            restoredBy: adminEmail,
            timestamp: new Date().toISOString(),
          },
          created_at: new Date(),
        });
      } catch (auditErr) {
        logger.warn({ err: auditErr.message }, '[DatabaseBackupService] Audit log insertion warning');
      }

      state = BACKUP_CONSTANTS.RESTORE_STATES.SUCCESS;
      logger.info({
        state,
        restoredFilename: filename,
        target: targetConfig.target,
        database: targetConfig.database,
        emergencyBackup: emergencyResult.filename,
        verifiedTables: tableCount,
      }, '[DatabaseBackupService] RESTORE COMPLETED SUCCESSFULLY');

      return {
        success: true,
        state,
        target: targetConfig.target,
        database: targetConfig.database,
        message: `Database "${targetConfig.database}" (${targetConfig.target}) successfully restored from ${filename}.`,
        verifiedTables: tableCount,
        emergencyBackupFilename: emergencyResult.filename,
      };
    } catch (err) {
      logger.error(
        { state, filename, target: targetConfig.target, err: err.message },
        '[DatabaseBackupService] Restore procedure failed'
      );
      throw err;
    } finally {
      if (tempDecompressedPath && fs.existsSync(tempDecompressedPath)) {
        try { fs.unlinkSync(tempDecompressedPath); } catch (_e) { /* ignore */ }
      }
      this.releaseLock();
    }
  }

  /**
   * Executes a full SQL dump file strictly via native MySQL client using a 0600 temp defaults file.
   * Regex SQL splitting has been completely removed as unsafe for real MySQL dumps.
   */
  static async executeSqlFile(sqlFilePath, targetConfig) {
    const flavor = this.detectClientFlavor('mysql');
    if (!flavor.available) {
      throw new Error(
        'Native MySQL client binary ("mysql") is not installed in this runtime. Refusing unsafe regex SQL fallback.'
      );
    }

    const cnfPath = this.createTempClientCnf({
      host: targetConfig.host,
      port: targetConfig.port,
      user: targetConfig.user,
      password: targetConfig.password,
    });

    try {
      const mysqlArgs = [`--defaults-extra-file=${cnfPath}`];
      if (targetConfig.sslEnabled) {
        if (flavor.isMariaDb) {
          mysqlArgs.push('--ssl', '--ssl-verify-server-cert');
        } else {
          mysqlArgs.push('--ssl-mode=REQUIRED');
        }
      } else if (flavor.isMariaDb) {
        mysqlArgs.push('--skip-ssl');
      }
      mysqlArgs.push(targetConfig.database);

      await new Promise((resolve, reject) => {
        const proc = spawn('mysql', mysqlArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
        let errOutput = '';

        const timer = setTimeout(() => {
          proc.kill('SIGTERM');
          reject(new Error('MySQL restore timed out after 10 minutes.'));
        }, 10 * 60 * 1000);

        proc.stderr.on('data', (d) => { errOutput += d.toString(); });
        proc.on('error', (err) => {
          clearTimeout(timer);
          reject(new Error(`Failed to spawn mysql client: ${err.message}`));
        });
        proc.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`MySQL restore exited with code ${code}: ${errOutput.trim() || 'unknown error'}`));
          }
        });

        const stream = fs.createReadStream(sqlFilePath);
        stream.on('error', (err) => {
          clearTimeout(timer);
          proc.kill('SIGTERM');
          reject(err);
        });
        stream.pipe(proc.stdin);
      });
    } finally {
      try { if (fs.existsSync(cnfPath)) fs.unlinkSync(cnfPath); } catch (_e) { /* ignore */ }
    }
  }

  /**
   * Post-restore verification of database tables on the target database.
   */
  static async verifyPostRestore(targetConfig) {
    if (targetConfig && targetConfig.host) {
      const mysql2 = await import('mysql2/promise');
      const conn = await mysql2.createConnection({
        host: targetConfig.host,
        port: targetConfig.port,
        user: targetConfig.user,
        password: targetConfig.password,
        database: targetConfig.database,
        ssl: targetConfig.sslEnabled ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
      });
      try {
        const [rows] = await conn.query('SHOW TABLES');
        const count = Array.isArray(rows) ? rows.length : 0;
        if (count === 0) {
          throw new Error(`Post-restore verification failed: no tables found in database "${targetConfig.database}".`);
        }
        return count;
      } finally {
        await conn.end();
      }
    }

    const { getDb } = await import('@/lib/db.js');
    const pool = getDb();
    const [rows] = await pool.query('SHOW TABLES');
    const count = Array.isArray(rows) ? rows.length : 0;
    if (count === 0) {
      throw new Error('Post-restore verification failed: no tables found in database.');
    }
    return count;
  }

  /**
   * Returns a streaming response for safely downloading a readable, non-symlink backup file.
   */
  static getBackupStream(filename) {
    const { filePath, stats } = this.resolveSafeBackupPath(filename, { requireReadable: true });
    const stream = fs.createReadStream(filePath);
    return {
      stream,
      size: stats.size,
      filename,
      isGzip: filename.endsWith('.gz'),
    };
  }
}

export default DatabaseBackupService;
