/**
 * Database Backup & Recovery System Constants
 * Single authoritative source for schedule, retention, locking, and target policy.
 */

export const BACKUP_CONSTANTS = {
  // Authoritative retention policy (days)
  RETENTION_DAYS: 14,

  // Guarded pre-restore snapshots are protected longer than routine daily dumps
  EMERGENCY_RETENTION_DAYS: 30,

  // Authoritative scheduled execution (02:00 AM IST daily)
  SCHEDULE_CRON: '0 2 * * *',
  SCHEDULE_LABEL: '02:00 AM IST',
  TIMEZONE: 'Asia/Kolkata',
  OVERDUE_THRESHOLD_HOURS: 25,

  // Default directory paths
  DEFAULT_VPS_BACKUP_PATH: '/var/kucet-db-backup',
  FALLBACK_LOCAL_BACKUP_PATH: 'backups',

  // Operational metadata sidecar files (inside backup directory)
  STATUS_FILE: '.backup-status.json',
  OFFSITE_STATUS_FILE: '.offsite-status.json',
  LOCK_FILE: '.backup.lock',

  // Lock timeout (15 minutes in milliseconds)
  LOCK_TIMEOUT_MS: 15 * 60 * 1000,

  // File naming pattern prefix and strict filename regex
  FILENAME_PREFIX: 'kucet_cms_',
  BACKUP_FILENAME_REGEX: /^[A-Za-z0-9._-]+\.sql(\.gz)?$/,

  // Confirmation phrase required for destructive restore
  RESTORE_CONFIRM_PHRASE: 'RESTORE',

  // Explicit restore environment targets (fail-closed separation)
  RESTORE_TARGETS: {
    LOCAL: 'local',
    DEVELOPMENT: 'development',
    STAGING: 'staging',
    PRODUCTION_VPS: 'production-vps',
    PRODUCTION_TIDB: 'production-tidb',
  },

  // Restore state machine stages
  RESTORE_STATES: {
    REQUESTED: 'REQUESTED',
    AUTHORIZED: 'AUTHORIZED',
    BACKUP_VERIFIED: 'BACKUP_VERIFIED',
    TARGET_VALIDATED: 'TARGET_VALIDATED',
    PRE_RESTORE_SNAPSHOT_CREATED: 'PRE_RESTORE_SNAPSHOT_CREATED',
    RESTORE_LOCK_ACQUIRED: 'RESTORE_LOCK_ACQUIRED',
    RESTORE_EXECUTED: 'RESTORE_EXECUTED',
    DATABASE_VALIDATED: 'DATABASE_VALIDATED',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED',
  },

  // Allowed backup types
  BACKUP_TYPES: {
    SCHEDULED: 'SCHEDULED',
    MANUAL: 'MANUAL',
    EMERGENCY_PRE_RESTORE: 'EMERGENCY_PRE_RESTORE',
  },

  // Supported backup engines
  BACKUP_ENGINES: {
    AUTO: 'auto',
    NATIVE_CLI: 'native-cli',
    MYSQLDUMP_NPM: 'mysqldump-npm',
  },

  // Explicit backup target environments
  BACKUP_TARGET_ENVS: {
    TESTING: 'testing',
    PRODUCTION_VPS: 'production-vps',
    STAGING: 'staging',
    LOCAL: 'local',
  },

  // Cloudinary testing backup namespace (strictly scoped)
  CLOUDINARY_BACKUP_FOLDER: 'kucet/backups',
  CLOUDINARY_TESTING_PREFIX: 'kucet_testing_',

  // Statuses
  STATUS: {
    IN_PROGRESS: 'IN_PROGRESS',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED',
    PARTIAL_FAILURE: 'PARTIAL_FAILURE',
  },
};

export default BACKUP_CONSTANTS;
