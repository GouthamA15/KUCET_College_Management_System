import { z } from 'zod';
import logger from '@/lib/logger';
import { getAuthUser, apiError, apiResponse, logAudit } from '@/lib/api-utils';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { BACKUP_CONSTANTS } from '@/services/backup/backup.constants.js';

const restoreSchema = z.object({
  filename: z.string().min(1, 'Filename is required.').max(255),
  confirmPhrase: z.string().min(1, 'Confirmation phrase is required.'),
  target: z.enum(Object.values(BACKUP_CONSTANTS.RESTORE_TARGETS), {
    errorMap: () => ({
      message: `Target must be one of: ${Object.values(BACKUP_CONSTANTS.RESTORE_TARGETS).join(', ')}`,
    }),
  }),
  confirmTargetDatabase: z.string().min(1, 'Target database confirmation is required.').max(128).optional(),
});

export async function POST(req) {
  try {
    const user = await getAuthUser('admin');
    if (!user) return apiError('Unauthorized', 401);

    const rl = await checkRateLimit(getTieredKey(req, 'admin_backup_restore', user.email), 3, 600, { failClosed: true });
    if (!rl.success) {
      return apiError('Too many restore requests. Please wait before trying again.', 429);
    }

    const body = await req.json().catch(() => ({}));
    const parsed = restoreSchema.safeParse(body);
    if (!parsed.success) {
      const firstErr = parsed.error.issues?.[0]?.message || 'Invalid restore payload.';
      return apiError(firstErr, 400);
    }

    const { filename, confirmPhrase, target, confirmTargetDatabase } = parsed.data;

    if (confirmPhrase !== BACKUP_CONSTANTS.RESTORE_CONFIRM_PHRASE && confirmPhrase !== 'RESTORE_DATABASE') {
      return apiError(`Confirmation phrase must be exactly "${BACKUP_CONSTANTS.RESTORE_CONFIRM_PHRASE}".`, 400);
    }

    logger.warn(
      { admin: user.email, filename, target },
      `[CRITICAL_ACTION] Super Admin ${user.email} initiated DATABASE RESTORE using ${filename}`
    );

    const result = await DatabaseBackupService.restoreBackup({
      filename,
      adminEmail: user.email,
      confirmPhrase,
      target,
      confirmTargetDatabase,
    });

    await logAudit(req, {
      userId: user.id || 1,
      userType: 'admin',
      action: 'DATABASE_BACKUP_RESTORE',
      targetType: 'database',
      targetId: `${target}:${result.database}:${filename}`,
      after: {
        filename,
        target,
        database: result.database,
        verifiedTables: result.verifiedTables,
        emergencyBackupFilename: result.emergencyBackupFilename,
      },
    });

    return apiResponse(result);
  } catch (error) {
    logger.error({ err: error.message }, 'Error during database restore');
    const msg = error.message || 'Database restoration failed.';
    let status = 500;
    if (msg.includes('already in progress')) status = 409;
    else if (msg.includes('does not exist')) status = 404;
    else if (msg.includes('Permission denied') || msg.includes('Access denied') || msg.includes('Symbolic links')) status = 403;
    else if (
      msg.includes('Invalid') ||
      msg.includes('confirmation') ||
      msg.includes('Target assertion') ||
      msg.includes('Refusing') ||
      msg.includes('Cross-database') ||
      msg.includes('checksum mismatch') ||
      msg.includes('corrupted')
    ) {
      status = 400;
    }
    return apiError(msg, status);
  }
}
