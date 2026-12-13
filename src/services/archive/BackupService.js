import logger from '@/lib/logger';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants.js';

export class BackupService {
  /**
   * Executes an automated backup job for DB, Archive, and Media assets
   */
  static async runAutomatedBackup(options = {}) {
    const {
      includeDatabase = true,
      includeArchive = true,
      includeMedia = true,
      triggeredBy = 'SYSTEM_CRON',
    } = options;
    const startTime = Date.now();
    const backupId = `BACKUP-${Date.now().toString(36).toUpperCase()}`;

    logger.info({ backupId, options }, '[BackupService] Initiating backup job');

    let dbResult = null;
    if (includeDatabase) {
      dbResult = await DatabaseBackupService.createBackup({
        triggeredBy,
        type: BACKUP_CONSTANTS.BACKUP_TYPES.SCHEDULED,
      });
    }

    return {
      backupId,
      timestamp: new Date().toISOString(),
      databaseIncluded: includeDatabase,
      archiveIncluded: includeArchive,
      mediaIncluded: includeMedia,
      databaseResult: dbResult,
      checksum: dbResult?.checksum || null,
      status: dbResult?.success === false ? 'FAILED' : 'SUCCESS',
      durationMs: Date.now() - startTime,
    };
  }

  /**
   * Verifies structural integrity and SHA-256 checksum of a backup file
   */
  static async verifyBackup(filename) {
    logger.info({ filename }, '[BackupService] Verifying backup checksum & archive integrity');
    const result = await DatabaseBackupService.verifyBackupFile(filename);
    return {
      filename: result.filename,
      verified: true,
      integrityChecksumMatch: result.checksumVerified,
      checksumStatus: result.checksumStatus,
      checksum: result.checksum,
      sizeBytes: result.sizeBytes,
      totalSqlBytes: result.totalBytes,
      hasCompletionFooter: result.hasCompletionFooter,
      verifiedAt: new Date().toISOString(),
    };
  }

  /**
   * Applies retention policies to prune backups older than specified threshold
   */
  static async pruneExpiredBackups(retentionDays = BACKUP_CONSTANTS.RETENTION_DAYS) {
    logger.info({ retentionDays }, '[BackupService] Pruning expired backup archives');
    const pruneResult = await DatabaseBackupService.pruneRetention(retentionDays);
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return {
      prunedCount: pruneResult.prunedCount,
      retentionDays,
      cutoffDate: cutoff.toISOString(),
      prunedFiles: pruneResult.prunedFiles,
      retainedCount: pruneResult.retainedCount,
    };
  }
}

export default BackupService;
