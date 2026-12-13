import logger from '@/lib/logger';
import { getAuthUser, apiError, logAudit } from '@/lib/api-utils';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { DatabaseBackupService } from '@/services/backup/DatabaseBackupService.js';
import { NextResponse } from 'next/server';
import { Readable } from 'stream';

export async function GET(req, context) {
  try {
    const user = await getAuthUser('admin');
    if (!user) return apiError('Unauthorized', 401);

    const rl = await checkRateLimit(getTieredKey(req, 'admin_backup_download', user.email), 20, 300, { failClosed: true });
    if (!rl.success) {
      return apiError('Too many download requests. Please wait before trying again.', 429);
    }

    const { filename } = await context.params;
    if (!filename) return apiError('Filename is required.', 400);

    const backupInfo = DatabaseBackupService.getBackupStream(filename);
    const nodeStream = backupInfo.stream;
    const webStream = Readable.toWeb(nodeStream);

    await logAudit(req, {
      userId: user.id || 1,
      userType: 'admin',
      action: 'DATABASE_BACKUP_DOWNLOAD',
      targetType: 'database_backup',
      targetId: backupInfo.filename,
      after: { filename: backupInfo.filename, size: backupInfo.size },
    });

    const headers = new Headers({
      'Content-Type': backupInfo.isGzip ? 'application/gzip' : 'application/sql',
      'Content-Disposition': `attachment; filename="${backupInfo.filename}"`,
      'Content-Length': String(backupInfo.size),
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    });

    return new NextResponse(webStream, { headers });
  } catch (error) {
    logger.error({ err: error.message }, 'Error serving backup download');
    const msg = error.message || 'Error downloading backup file.';
    let status = 500;
    if (msg.includes('does not exist') || msg.includes('not found')) status = 404;
    else if (msg.includes('Access denied') || msg.includes('Permission denied') || msg.includes('Symbolic links')) status = 403;
    else if (msg.includes('Invalid')) status = 400;
    return apiError(msg, status);
  }
}
