import { BACKUP_CONSTANTS } from './backup.constants.js';

const VALID_TARGETS = new Set(Object.values(BACKUP_CONSTANTS.RESTORE_TARGETS));

/**
 * Masks sensitive hostname segments for safe operational logging.
 */
export function sanitizeHost(host) {
  const value = String(host || 'unknown');
  if (value === '127.0.0.1' || value === 'localhost' || value === 'db') {
    return value;
  }
  return value.replace(/(.{4}).*(.{4}\.[^.]+$)/, '$1***$2');
}

/**
 * Resolves and strictly validates the database target for a restore operation.
 * Never rewrites Docker service hostname `db` to `127.0.0.1`, and never infers
 * target environment from arbitrary user-supplied hostnames.
 *
 * @param {object} params
 * @param {string} params.target - Explicit restore target ('local'|'development'|'staging'|'production-vps'|'production-tidb')
 * @param {string} [params.confirmTargetDatabase] - Explicit database name confirmation required for production targets
 * @param {NodeJS.ProcessEnv} [params.env] - Environment configuration
 */
export function resolveRestoreTarget({ target, confirmTargetDatabase, env = process.env } = {}) {
  const normalizedTarget = String(target || '').trim().toLowerCase();
  if (!normalizedTarget || !VALID_TARGETS.has(normalizedTarget)) {
    throw new Error(
      `Invalid or missing restore target "${target || ''}". Expected one of: ${Array.from(VALID_TARGETS).join(', ')}.`
    );
  }

  const host = String(env.DB_HOST || '').trim();
  const port = parseInt(env.DB_PORT, 10) || (host.includes('tidbcloud.com') ? 4000 : 3306);
  const user = String(env.DB_USER || '').trim();
  const password = env.DB_PASSWORD ?? '';
  const database = String(env.DB_DATABASE || '').trim();
  const isTiDB = host.includes('tidbcloud.com');
  const sslEnabled = env.DB_SSL === 'true' || isTiDB;

  if (!host || !user || !database) {
    throw new Error('Database target configuration is incomplete (DB_HOST, DB_USER, DB_DATABASE are required).');
  }

  if (normalizedTarget === 'local' || normalizedTarget === 'development') {
    if (env.NODE_ENV === 'production' && env.NEXT_PUBLIC_WORKING_ENV === 'production') {
      throw new Error(`Refusing "${normalizedTarget}" restore while running in production environment.`);
    }
    if (isTiDB) {
      throw new Error(`Target assertion failed for "${normalizedTarget}": resolved host "${sanitizeHost(host)}" is TiDB Cloud.`);
    }
    if (database === 'kucet_cms' && env.ALLOW_LOCAL_PROD_DB_NAME_RESTORE !== 'true') {
      throw new Error(`Target assertion failed for "${normalizedTarget}": database "kucet_cms" is protected. Use an isolated test/dev database.`);
    }
  } else if (normalizedTarget === 'staging') {
    if (isTiDB && env.ALLOW_STAGING_TIDB !== 'true') {
      throw new Error(`Target assertion failed for "staging": resolved host "${sanitizeHost(host)}" is TiDB Cloud.`);
    }
    if (database === 'kucet_cms') {
      throw new Error('Target assertion failed for "staging": refusing to restore into production database "kucet_cms".');
    }
  } else if (normalizedTarget === 'production-vps') {
    if (isTiDB) {
      throw new Error(`Target assertion failed for "production-vps": expected VPS MySQL host, got TiDB host "${sanitizeHost(host)}".`);
    }
    if (confirmTargetDatabase !== database && env.ALLOW_PRODUCTION_RESTORE !== 'true') {
      throw new Error(
        `Production restore confirmation failed: expected target database "${database}" to be explicitly confirmed.`
      );
    }
  } else if (normalizedTarget === 'production-tidb') {
    if (!isTiDB && !sslEnabled) {
      throw new Error(`Target assertion failed for "production-tidb": expected TLS/TiDB host, got "${sanitizeHost(host)}".`);
    }
    if (confirmTargetDatabase !== database && env.ALLOW_PRODUCTION_RESTORE !== 'true') {
      throw new Error(
        `Production restore confirmation failed: expected target database "${database}" to be explicitly confirmed.`
      );
    }
  }

  return {
    target: normalizedTarget,
    host,
    sanitizedHost: sanitizeHost(host),
    port,
    user,
    password,
    database,
    sslEnabled,
    isTiDB,
  };
}

/**
 * Prevents accidentally restoring an event-DB backup into the primary CMS DB or vice-versa.
 */
export function assertBackupMatchesTargetDatabase(filename, targetDatabase) {
  const name = String(filename || '').toLowerCase();
  const dbName = String(targetDatabase || '').toLowerCase();
  if (name.startsWith('kucet_event_') && dbName === 'kucet_cms') {
    throw new Error(
      `Cross-database restore refused: "${filename}" is an events backup and cannot be restored into "${targetDatabase}".`
    );
  }
  if (name.startsWith('kucet_cms_') && (dbName === 'kucet_event' || dbName === 'experiment_college_db')) {
    throw new Error(
      `Cross-database restore refused: "${filename}" is a primary CMS backup and cannot be restored into "${targetDatabase}".`
    );
  }
}
