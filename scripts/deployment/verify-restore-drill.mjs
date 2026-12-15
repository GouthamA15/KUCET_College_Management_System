#!/usr/bin/env node
/**
 * Isolated MySQL 8.0 Backup & Restore Drill Verification Script.
 *
 * Proves end-to-end recoverability of tables, foreign keys, views, triggers,
 * stored procedures, and MySQL conditional comments against an isolated
 * disposable database (NEVER production `kucet_cms`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';

const target = String(process.env.RESTORE_DRILL_TARGET || 'staging').trim().toLowerCase();
const dbHost = process.env.DB_HOST || '127.0.0.1';
const dbPort = parseInt(process.env.DB_PORT || '3306', 10);
const dbUser = process.env.DB_USER || 'root';
const dbPassword = process.env.DB_PASSWORD ?? '';
const dbDatabase = String(process.env.DB_DATABASE || 'kucet_restore_drill').trim();

const ALLOWED_DRILL_TARGETS = new Set(['local', 'development', 'staging', 'ci', 'drill']);
const PROTECTED_DATABASES = new Set(['kucet_cms', 'kucet_event', 'experiment_college_db']);
const normalizedHost = String(dbHost).trim().toLowerCase();
const combinedUrls = [
  normalizedHost,
  process.env.DATABASE_URL || '',
  process.env.EXPERIMENT_DATABASE_URL || '',
  process.env.MYSQL_URL || '',
  process.env.DB_URL || '',
  process.env.TIDB_HOST || '',
]
  .join(' ')
  .toLowerCase();

if (
  !ALLOWED_DRILL_TARGETS.has(target) ||
  target.includes('prod') ||
  PROTECTED_DATABASES.has(dbDatabase.toLowerCase()) ||
  combinedUrls.includes('tidbcloud.com') ||
  combinedUrls.includes('kucet_cms') ||
  combinedUrls.includes('kucet_event') ||
  combinedUrls.includes('experiment_college_db') ||
  normalizedHost === 'db' ||
  normalizedHost.startsWith('db.') ||
  normalizedHost.includes('prod')
) {
  console.error(
    `REFUSAL: Isolated restore drill cannot target production databases/hosts (target="${target}", db="${dbDatabase}").`
  );
  process.exit(2);
}

const drillBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kucet_restore_drill_'));
process.env.DB_BACKUP_PATH = drillBackupDir;
process.env.DB_HOST = dbHost;
process.env.DB_PORT = String(dbPort);
process.env.DB_USER = dbUser;
process.env.DB_PASSWORD = dbPassword;
process.env.DB_DATABASE = dbDatabase;
process.env.DB_SSL = process.env.RESTORE_DRILL_SSL === 'true' ? 'true' : 'false';

async function runDrill() {
  // Dynamically import DatabaseBackupService and db pool only AFTER production-target refusal checks pass
  const { DatabaseBackupService } = await import('../../src/services/backup/DatabaseBackupService.js');
  const { getDb } = await import('../../src/lib/db.js');
  const conn = await mysql.createConnection({
    host: dbHost,
    port: dbPort,
    user: dbUser,
    password: dbPassword,
    database: dbDatabase,
    multipleStatements: true,
  });

  try {
    console.info(`[RESTORE_DRILL] Preparing synthetic & operational log schema in "${dbDatabase}" on ${dbHost}:${dbPort}...`);
    await conn.query('DROP VIEW IF EXISTS drill_summary_view');
    await conn.query('DROP TRIGGER IF EXISTS drill_audit_trigger');
    await conn.query('DROP PROCEDURE IF EXISTS drill_count_items');
    await conn.query('DROP TABLE IF EXISTS drill_audit_log');
    await conn.query('DROP TABLE IF EXISTS drill_items');
    await conn.query('DROP TABLE IF EXISTS database_backup_logs');
    await conn.query('DROP TABLE IF EXISTS audit_logs');

    await conn.query(`
      CREATE TABLE database_backup_logs (
        id INT AUTO_INCREMENT NOT NULL,
        filename VARCHAR(255) NOT NULL,
        file_path VARCHAR(500) NOT NULL,
        file_size_bytes BIGINT,
        checksum_sha256 VARCHAR(64),
        backup_type ENUM('SCHEDULED','MANUAL','EMERGENCY_PRE_RESTORE') NOT NULL DEFAULT 'SCHEDULED',
        status ENUM('IN_PROGRESS','SUCCESS','FAILED') NOT NULL DEFAULT 'IN_PROGRESS',
        error_message TEXT,
        duration_ms INT,
        triggered_by VARCHAR(255) NOT NULL DEFAULT 'SYSTEM_CRON',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP NULL,
        PRIMARY KEY (id),
        INDEX idx_backup_filename (filename),
        INDEX idx_backup_status (status),
        INDEX idx_backup_created_at (created_at)
      ) ENGINE=InnoDB;
    `);

    await conn.query(`
      CREATE TABLE audit_logs (
        id INT AUTO_INCREMENT NOT NULL,
        user_id INT,
        user_type ENUM('admin','staff','student','system') NOT NULL,
        action VARCHAR(100) NOT NULL,
        target_id VARCHAR(255),
        target_type VARCHAR(100),
        payload_before JSON,
        payload_after JSON,
        ip_address VARCHAR(45),
        user_agent TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_audit_action (action),
        INDEX idx_audit_user (user_id, user_type),
        INDEX idx_audit_target (target_id, target_type)
      ) ENGINE=InnoDB;
    `);

    await conn.query(`
      CREATE TABLE drill_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        code VARCHAR(64) NOT NULL,
        note TEXT NOT NULL
      ) ENGINE=InnoDB;
    `);

    await conn.query(`
      CREATE TABLE drill_audit_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        item_id INT NOT NULL,
        event_label VARCHAR(64) NOT NULL,
        FOREIGN KEY (item_id) REFERENCES drill_items(id) ON DELETE CASCADE
      ) ENGINE=InnoDB;
    `);

    await conn.query(`
      CREATE VIEW drill_summary_view AS
      SELECT id, code FROM drill_items;
    `);

    await conn.query(`
      CREATE TRIGGER drill_audit_trigger AFTER INSERT ON drill_items
      FOR EACH ROW
      BEGIN
        INSERT INTO drill_audit_log (item_id, event_label) VALUES (NEW.id, 'CREATED');
      END;
    `);

    await conn.query(`
      CREATE PROCEDURE drill_count_items(OUT total INT)
      BEGIN
        SELECT COUNT(*) INTO total FROM drill_items;
      END;
    `);

    // Include semicolon inside string value to prove native mysql handles real SQL safely
    await conn.query(`INSERT INTO drill_items (code, note) VALUES ('DRILL-1', 'semicolon;inside;string'), ('DRILL-2', 'row-two');`);

    console.info('[RESTORE_DRILL] Creating backup snapshot...');
    const backup = await DatabaseBackupService.createBackup({
      triggeredBy: 'CI_RESTORE_DRILL',
      type: 'MANUAL',
    });
    console.info(`[RESTORE_DRILL] Created ${backup.filename} (SHA-256: ${backup.checksum})`);

    const [backupLogRows] = await conn.query(
      'SELECT filename, status, checksum_sha256 FROM database_backup_logs WHERE filename = ?',
      [backup.filename]
    );
    if (
      !Array.isArray(backupLogRows) ||
      backupLogRows.length !== 1 ||
      backupLogRows[0].status !== 'SUCCESS' ||
      backupLogRows[0].checksum_sha256 !== backup.checksum
    ) {
      throw new Error(`Expected persisted database_backup_logs SUCCESS entry missing or invalid: ${JSON.stringify(backupLogRows)}`);
    }

    console.info('[RESTORE_DRILL] Simulating data loss (dropping schema objects)...');
    await conn.query('DROP VIEW IF EXISTS drill_summary_view');
    await conn.query('DROP TRIGGER IF EXISTS drill_audit_trigger');
    await conn.query('DROP PROCEDURE IF EXISTS drill_count_items');
    await conn.query('DROP TABLE IF EXISTS drill_audit_log');
    await conn.query('DROP TABLE IF EXISTS drill_items');

    console.info('[RESTORE_DRILL] Executing guarded restore...');
    const restoreRes = await DatabaseBackupService.restoreBackup({
      filename: backup.filename,
      adminEmail: 'ci-drill@kucet.ac.in',
      confirmPhrase: 'RESTORE',
      target,
      confirmTargetDatabase: dbDatabase,
    });

    if (!restoreRes.success || restoreRes.verifiedTables < 2) {
      throw new Error(`Unexpected restore result: ${JSON.stringify(restoreRes)}`);
    }

    const [rows] = await conn.query('SELECT code, note FROM drill_items ORDER BY id ASC');
    const [viewRows] = await conn.query('SELECT COUNT(*) AS cnt FROM drill_summary_view');
    const [auditRows] = await conn.query('SELECT COUNT(*) AS cnt FROM drill_audit_log');
    await conn.query('CALL drill_count_items(@total);');
    const [procRows] = await conn.query('SELECT @total AS total;');

    if (rows.length !== 2 || rows[0].note !== 'semicolon;inside;string') {
      throw new Error(`Restored row mismatch: ${JSON.stringify(rows)}`);
    }
    if (Number(viewRows[0].cnt) !== 2) {
      throw new Error(`Restored view count mismatch: ${viewRows[0].cnt}`);
    }
    if (Number(auditRows[0].cnt) !== 2) {
      throw new Error(`Restored trigger audit count mismatch: ${auditRows[0].cnt}`);
    }
    if (Number(procRows[0].total) !== 2) {
      throw new Error(`Restored procedure output mismatch: ${procRows[0].total}`);
    }

    const expectedAuditTarget = `${target}:${dbDatabase}:${backup.filename}`;
    const [restoreAuditRows] = await conn.query(
      'SELECT action, target_id, target_type, user_type FROM audit_logs WHERE action = ? AND target_id = ?',
      ['DATABASE_RESTORE', expectedAuditTarget]
    );
    if (!Array.isArray(restoreAuditRows) || restoreAuditRows.length !== 1 || restoreAuditRows[0].target_type !== 'database') {
      throw new Error(`Expected persisted audit_logs entry missing or invalid: ${JSON.stringify(restoreAuditRows)}`);
    }

    console.info(
      `[RESTORE_DRILL] SUCCESS: Verified tables=${restoreRes.verifiedTables}, rows=2, view=2, trigger_audit=2, proc=2, backupLogs=1, auditLogs=1, emergencyBackup=${restoreRes.emergencyBackupFilename}`
    );
  } finally {
    await conn.end();
    try {
      await getDb().end();
    } catch (_poolErr) {
      // Ignore pool shutdown errors if never initialized
    }
    fs.rmSync(drillBackupDir, { recursive: true, force: true });
  }
}

runDrill()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('[RESTORE_DRILL] FAILED:', err);
    process.exit(1);
  });
