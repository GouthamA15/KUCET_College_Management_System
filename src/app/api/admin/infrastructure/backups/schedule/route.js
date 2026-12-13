import { z } from 'zod';
import logger from '@/lib/logger';
import { getAuthUser, apiError, apiResponse, logAudit } from '@/lib/api-utils';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import BackupService from '@/services/archive/BackupService';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants.js';

const scheduleActionSchema = z.object({
  action: z.enum(['run_backup', 'run_retention']).default('run_backup'),
  confirmRetention: z.boolean().optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
});

/**
 * Read-only backup schedule & policy inspection endpoint.
 * NEVER mutates or prunes files on GET.
 */
export async function GET(_req) {
  try {
    const user = await getAuthUser('admin');
    if (!user) return apiError('Unauthorized', 401);

    const lastBackupStatus = DatabaseBackupService.readLocalStatus(BACKUP_CONSTANTS.STATUS_FILE);
    const offsiteStatus = DatabaseBackupService.readLocalStatus(BACKUP_CONSTANTS.OFFSITE_STATUS_FILE);

    return apiResponse({
      schedule: BACKUP_CONSTANTS.SCHEDULE_CRON,
      scheduleLabel: BACKUP_CONSTANTS.SCHEDULE_LABEL,
      timezone: BACKUP_CONSTANTS.TIMEZONE,
      retentionDays: BACKUP_CONSTANTS.RETENTION_DAYS,
      emergencyRetentionDays: BACKUP_CONSTANTS.EMERGENCY_RETENTION_DAYS,
      overdueThresholdHours: BACKUP_CONSTANTS.OVERDUE_THRESHOLD_HOURS,
      lastRunStatus: lastBackupStatus,
      offsiteStatus: offsiteStatus || { status: 'not_configured' },
    });
  } catch (error) {
    logger.error({ err: error.message }, 'Failed to fetch backup schedule');
    return apiError(error.message || 'Failed to fetch backup schedule', 500);
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser('admin');
    if (!user) return apiError('Unauthorized', 401);

    const rl = await checkRateLimit(getTieredKey(req, 'admin_backup_schedule_post', user.email), 5, 300, { failClosed: true });
    if (!rl.success) {
      return apiError('Too many maintenance requests. Please wait before trying again.', 429);
    }

    const body = await req.json().catch(() => ({}));
    const parsed = scheduleActionSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(parsed.error.issues?.[0]?.message || 'Invalid maintenance request.', 400);
    }

    const { action, confirmRetention, retentionDays } = parsed.data;

    if (action === 'run_retention') {
      if (!confirmRetention) {
        return apiError('Explicit confirmRetention: true is required to run retention pruning.', 400);
      }
      const effectiveDays = retentionDays ?? BACKUP_CONSTANTS.RETENTION_DAYS;
      const pruneReport = await BackupService.pruneExpiredBackups(effectiveDays);
      await logAudit(req, {
        userId: user.id || 1,
        userType: 'admin',
        action: 'DATABASE_BACKUP_RETENTION_PRUNE',
        targetType: 'database_backup',
        targetId: `retention-${effectiveDays}d`,
        after: pruneReport,
      });
      return apiResponse({ success: true, pruneReport });
    }

    const summary = await BackupService.runAutomatedBackup({
      triggeredBy: user.email,
    });
    await logAudit(req, {
      userId: user.id || 1,
      userType: 'admin',
      action: 'DATABASE_BACKUP_SCHEDULED_RUN',
      targetType: 'database_backup',
      targetId: summary.databaseResult?.filename || summary.backupId,
      after: { backupId: summary.backupId, checksum: summary.checksum, status: summary.status },
    });
    return apiResponse(summary);
  } catch (error) {
    logger.error({ err: error.message }, 'Backup schedule action failed');
    const status = error.message?.includes('already in progress') ? 409 : 500;
    return apiError(error.message || 'Backup execution failed', status);
  }
}
