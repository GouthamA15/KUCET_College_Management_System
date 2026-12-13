import logger from '@/lib/logger';
import { getAuthUser, apiError, apiResponse, logAudit } from '@/lib/api-utils';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants.js';

export async function GET(_req) {
  try {
    const user = await getAuthUser('admin');
    if (!user) return apiError('Unauthorized', 401);

    const backups = await DatabaseBackupService.listBackups();
    const lastBackupStatus = DatabaseBackupService.readLocalStatus(BACKUP_CONSTANTS.STATUS_FILE);
    const offsiteStatus = DatabaseBackupService.readLocalStatus(BACKUP_CONSTANTS.OFFSITE_STATUS_FILE);

    const verifiedBackups = backups.filter((b) => b.readable && b.checksum_status === 'VERIFIED' && b.size > 0);
    const latestVerified = verifiedBackups[0] || null;
    const latestTimeMs = latestVerified ? new Date(latestVerified.created_at).getTime() : 0;
    const ageHours = latestTimeMs ? (Date.now() - latestTimeMs) / (1000 * 60 * 60) : null;

    return apiResponse({
      backups,
      meta: {
        schedule: BACKUP_CONSTANTS.SCHEDULE_CRON,
        scheduleLabel: BACKUP_CONSTANTS.SCHEDULE_LABEL,
        timezone: BACKUP_CONSTANTS.TIMEZONE,
        retentionDays: BACKUP_CONSTANTS.RETENTION_DAYS,
        emergencyRetentionDays: BACKUP_CONSTANTS.EMERGENCY_RETENTION_DAYS,
        totalCount: backups.length,
        verifiedCount: verifiedBackups.length,
        unreadableCount: backups.filter((b) => b.readable === false).length,
        mismatchCount: backups.filter((b) => b.checksum_status === 'MISMATCH').length,
        isOverdue: ageHours === null || ageHours > BACKUP_CONSTANTS.OVERDUE_THRESHOLD_HOURS,
        latestVerifiedBackup: latestVerified
          ? {
              filename: latestVerified.filename,
              created_at: latestVerified.created_at,
              size: latestVerified.size,
              checksum_sha256: latestVerified.checksum_sha256,
            }
          : null,
        lastRunStatus: lastBackupStatus,
        offsiteStatus: offsiteStatus || { status: 'not_configured' },
      },
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Error listing backups');
    return apiError('Failed to retrieve backup registry.', 500, error.message);
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser('admin');
    if (!user) return apiError('Unauthorized', 401);

    const rl = await checkRateLimit(getTieredKey(req, 'admin_backup_create', user.email), 5, 300, { failClosed: true });
    if (!rl.success) {
      return apiError('Too many manual backup requests. Please wait before trying again.', 429);
    }

    logger.info(`[ADMIN] ${user.email} triggered manual database backup.`);

    const result = await DatabaseBackupService.createBackup({
      triggeredBy: user.email,
      type: BACKUP_CONSTANTS.BACKUP_TYPES.MANUAL,
    });

    await logAudit(req, {
      userId: user.id || 1,
      userType: 'admin',
      action: 'DATABASE_BACKUP_CREATE',
      targetType: 'database_backup',
      targetId: result.filename,
      after: {
        filename: result.filename,
        sizeBytes: result.sizeBytes,
        checksum: result.checksum,
        durationMs: result.durationMs,
      },
    });

    return apiResponse({
      success: true,
      message: `Database backup created successfully: ${result.filename}`,
      backup: result,
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Error creating manual backup');
    const status = error.message.includes('already in progress')
      ? 409
      : error.message.includes('inaccessible') || error.message.includes('Permission')
        ? 403
        : 500;
    return apiError(error.message || 'Backup creation failed.', status);
  }
}
