import { db } from '@/db';
import { securityNotifications } from '@/db/schema';
import { CoordinatorAssignmentService } from '@/services/identity/CoordinatorAssignmentService';
import { PushNotificationService } from '@/services/security/PushNotificationService';
import logger from '@/lib/logger';

export class InternshipNotificationService {
  /**
   * Dispatches an optional Web Push notification via the existing PushNotificationService.
   * Non-blocking: push errors never roll back or corrupt the underlying internship workflow.
   */
  static async dispatchWebPush({ userId, userType, title, message, url }) {
    try {
      await PushNotificationService.sendToRecipients(
        [{ userId: String(userId), userType: userType.toLowerCase() }],
        {
          title,
          body: message,
          message,
          url,
          category: 'approvals',
        }
      );
    } catch (err) {
      logger.warn({ err: err.message, userId, userType }, '[INTERNSHIP_WEB_PUSH_SKIPPED]');
    }
  }

  /**
   * Notifies an individual student with an in-app notification + optional Web Push.
   */
  static async notifyStudent({ studentId, title, message, severity = 'INFO', url = '/student/internships' }) {
    try {
      const sId = Number(studentId);
      if (!sId) return;

      await db.insert(securityNotifications).values({
        user_type: 'STUDENT',
        user_id: sId,
        title,
        message,
        severity,
        is_read: false,
        created_at: new Date(),
      });

      await this.dispatchWebPush({
        userId: sId,
        userType: 'student',
        title,
        message,
        url,
      });

      logger.info({ studentId: sId, title }, '[INTERNSHIP_STUDENT_NOTIFIED]');
    } catch (err) {
      logger.error({ err: err.message, studentId }, '[NOTIFY_STUDENT_INTERNSHIP_ERROR]');
    }
  }

  /**
   * Notifies the currently active designated Internship Coordinator (in-app + optional Web Push).
   */
  static async notifyCoordinator({ title, message, severity = 'INFO', url = '/staff/internship/dashboard' }) {
    try {
      const activeCoordinator = await CoordinatorAssignmentService.getActiveInternshipCoordinator();
      if (!activeCoordinator?.staff_id) {
        logger.warn('[INTERNSHIP_NOTIFICATION_NO_ACTIVE_COORDINATOR]');
        return;
      }

      const staffId = Number(activeCoordinator.staff_id);

      await db.insert(securityNotifications).values({
        user_type: 'STAFF',
        user_id: staffId,
        title,
        message,
        severity,
        is_read: false,
        created_at: new Date(),
      });

      await this.dispatchWebPush({
        userId: staffId,
        userType: 'staff',
        title,
        message,
        url,
      });

      logger.info({ coordinatorStaffId: staffId, title }, '[INTERNSHIP_COORDINATOR_NOTIFIED]');
    } catch (err) {
      logger.error({ err: err.message }, '[NOTIFY_COORDINATOR_INTERNSHIP_ERROR]');
    }
  }
}
