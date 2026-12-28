import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { db } from '@/db';
import { passwordResetTokens, students, staffAccounts, principal, userSessions, refreshTokens, auditLogs } from '@/db/schema';
import { eq, and, isNull } from 'drizzle-orm';
import logger from '@/lib/logger';
import * as rateLimitLib from '@/lib/rate-limit';
import { getTrustedResetBaseUrl, sendInstitutionalEmail, EMAIL_CATEGORIES } from '@/lib/email';

export const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/;
const SALT_ROUNDS = 12;
const GENERIC_RESET_MESSAGE = 'If an account with those details exists, a password reset link has been sent.';

function getEnvName() {
  return (process.env.NEXT_PUBLIC_WORKING_ENV || process.env.NODE_ENV || 'production').trim().toLowerCase();
}

export function extractClientIp(req) {
  if (!req) return 'unknown_ip';
  const cfIp = req.headers?.get?.('cf-connecting-ip');
  if (cfIp) return cfIp.split(',')[0].trim();
  const realIp = req.headers?.get?.('x-real-ip');
  if (realIp) return realIp.split(',')[0].trim();
  const xff = req.headers?.get?.('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  if (req.ip) return String(req.ip).trim();
  return 'unknown_ip';
}

export function maskIdentifier(identifier, userType) {
  if (!identifier || typeof identifier !== 'string') return 'unknown';
  const trimmed = identifier.trim();
  if (userType === 'student') {
    if (trimmed.length <= 4) return '****';
    return `${trimmed.slice(0, 3)}****${trimmed.slice(-2)}`;
  }
  if (trimmed.includes('@')) {
    const [local, domain] = trimmed.split('@');
    const vis = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
    return `${vis}***@${domain}`;
  }
  return `${trimmed.slice(0, 2)}***`;
}

export function validatePasswordStrength(password) {
  if (!password || typeof password !== 'string') return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/\d/.test(password)) return 'Password must include at least one digit.';
  if (!/[^a-zA-Z\d]/.test(password)) return 'Password must include at least one special character.';
  return null;
}

export class PasswordResetService {
  /**
   * Hashes a raw token using SHA-256
   */
  static hashToken(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return '';
    return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
  }

  /**
   * Validates a password reset token and returns its status
   */
  static async validateToken(rawToken) {
    if (!rawToken) {
      return {
        valid: false,
        status: 'INVALID',
        statusCode: 400,
        message: 'This password reset link is invalid or malformed. Please request a new link.'
      };
    }

    const tokenHash = this.hashToken(rawToken);
    const tokenData = await db.query.passwordResetTokens.findFirst({
      where: eq(passwordResetTokens.token_hash, tokenHash)
    });

    if (!tokenData) {
      logger.warn({ event: 'PASSWORD_RESET_TOKEN_VALIDATION_FAILED', env: getEnvName(), reason: 'NOT_FOUND' }, '[PASSWORD_RESET_TOKEN_VALIDATION_FAILED]');
      return {
        valid: false,
        status: 'INVALID',
        statusCode: 400,
        message: 'This password reset link is invalid or was not found. Please request a new reset link.'
      };
    }

    if (tokenData.used_at) {
      logger.warn({ event: 'PASSWORD_RESET_TOKEN_REUSED', env: getEnvName(), userType: tokenData.user_type, maskedUser: maskIdentifier(tokenData.user_id, tokenData.user_type) }, '[PASSWORD_RESET_TOKEN_REUSED]');
      return {
        valid: false,
        status: 'USED',
        statusCode: 409,
        message: 'This password reset link has already been used. If you need to reset your password again, please request a new link.'
      };
    }

    if (new Date() > new Date(tokenData.expires_at)) {
      logger.warn({ event: 'PASSWORD_RESET_TOKEN_EXPIRED', env: getEnvName(), userType: tokenData.user_type, maskedUser: maskIdentifier(tokenData.user_id, tokenData.user_type) }, '[PASSWORD_RESET_TOKEN_EXPIRED]');
      return {
        valid: false,
        status: 'EXPIRED',
        statusCode: 410,
        message: 'This password reset link has expired (valid for 60 minutes). For security, please request a new reset link.'
      };
    }

    return {
      valid: true,
      status: 'VALID',
      statusCode: 200,
      tokenData
    };
  }

  /**
   * Atomically consumes the token, resets the password, revokes all active sessions & refresh tokens.
   */
  static async executeReset({ rawToken, newPassword, clientIp = null, userAgent = null }) {
    if (!rawToken || !newPassword) {
      return { success: false, statusCode: 400, error: 'Missing token or password' };
    }

    const strengthError = validatePasswordStrength(newPassword);
    if (strengthError) {
      return { success: false, statusCode: 400, error: strengthError };
    }

    const validation = await this.validateToken(rawToken);
    if (!validation.valid) {
      return { success: false, statusCode: validation.statusCode, error: validation.message, status: validation.status };
    }

    const { tokenData } = validation;
    const tokenHash = this.hashToken(rawToken);
    const hashedPassword = await bcrypt.hash(newPassword, SALT_ROUNDS);
    const now = new Date();

    try {
      await db.transaction(async (tx) => {
        let numericUserId = null;

        // 1. Update user password in appropriate table
        if (tokenData.user_type === 'student') {
          const studentRecord = await tx.query.students.findFirst({
            where: eq(students.roll_no, tokenData.user_id),
            columns: { id: true }
          });
          if (!studentRecord?.id) {
            throw new Error('USER_NOT_FOUND');
          }
          numericUserId = studentRecord.id;

          await tx.update(students)
            .set({ 
              password_hash: hashedPassword,
              password_changed_at: now
            })
            .where(eq(students.roll_no, tokenData.user_id));
        } else if (tokenData.user_type === 'staff') {
          const staffRecord = await tx.query.staffAccounts.findFirst({
            where: eq(staffAccounts.email, tokenData.user_id),
            columns: { id: true }
          });
          if (!staffRecord?.id) {
            throw new Error('USER_NOT_FOUND');
          }
          numericUserId = staffRecord.id;

          await tx.update(staffAccounts)
            .set({ 
              password_hash: hashedPassword,
              password_changed_at: now
            })
            .where(eq(staffAccounts.email, tokenData.user_id));
        } else if (tokenData.user_type === 'admin') {
          const adminRecord = await tx.query.principal.findFirst({
            where: eq(principal.email, tokenData.user_id),
            columns: { id: true }
          });
          if (!adminRecord?.id) {
            throw new Error('USER_NOT_FOUND');
          }
          numericUserId = adminRecord.id;

          await tx.update(principal)
            .set({ 
              password_hash: hashedPassword,
              password_changed_at: now
            })
            .where(eq(principal.email, tokenData.user_id));
        } else {
          throw new Error('USER_NOT_FOUND');
        }

        // 2. Atomically mark token as used
        const [res] = await tx.update(passwordResetTokens)
          .set({ used_at: now })
          .where(and(eq(passwordResetTokens.token_hash, tokenHash), isNull(passwordResetTokens.used_at)));

        if (res.affectedRows === 0) {
          throw new Error('TOKEN_ALREADY_USED');
        }

        // 3. Invalidate active sessions in userSessions
        if (numericUserId) {
          const roleUpper = tokenData.user_type === 'student' ? 'STUDENT' : tokenData.user_type === 'staff' ? 'STAFF' : 'ADMIN';
          await tx.update(userSessions)
            .set({ is_revoked: true })
            .where(and(
              eq(userSessions.user_id, numericUserId),
              eq(userSessions.user_type, roleUpper)
            ));
        }

        // 4. Invalidate refresh tokens in refreshTokens
        const userIdVariants = [tokenData.user_id];
        if (numericUserId) userIdVariants.push(numericUserId.toString());

        for (const uid of userIdVariants) {
          await tx.update(refreshTokens)
            .set({ revoked_at: now })
            .where(and(
              eq(refreshTokens.user_id, uid),
              eq(refreshTokens.user_type, tokenData.user_type),
              isNull(refreshTokens.revoked_at)
            ));
        }

        // 5. Insert security audit log
        try {
          await tx.insert(auditLogs).values({
            user_id: numericUserId,
            user_type: tokenData.user_type,
            action: 'PASSWORD_RESET',
            target_id: tokenData.user_id,
            target_type: tokenData.user_type,
            payload_after: { reset_at: now.toISOString(), revoked_sessions: true },
            ip_address: clientIp ? clientIp.substring(0, 45) : null,
            user_agent: userAgent ? userAgent.substring(0, 500) : null,
          });
        } catch (auditErr) {
          logger.warn({ err: auditErr.message }, '[PASSWORD_RESET] Audit log insertion skipped');
        }
      });

      // Clear any login account lockout so the user can immediately sign in with their new password
      const lockoutKey = tokenData.user_type === 'student'
        ? `login_student_acct:${String(tokenData.user_id).trim().toUpperCase()}`
        : `login_employee_acct:${String(tokenData.user_id).trim().toLowerCase()}`;
      if (typeof rateLimitLib.resetRateLimit === 'function') {
        await rateLimitLib.resetRateLimit(lockoutKey);
      }

      logger.info(
        {
          event: 'PASSWORD_RESET_COMPLETED',
          env: getEnvName(),
          userType: tokenData.user_type,
          maskedUser: maskIdentifier(tokenData.user_id, tokenData.user_type),
        },
        '[PASSWORD_RESET_SUCCESS]'
      );
      return { success: true, statusCode: 200, message: 'Password reset successful' };
    } catch (err) {
      if (err.message === 'TOKEN_ALREADY_USED') {
        return { success: false, statusCode: 409, error: 'This password reset link has already been used. Please request a new link.' };
      }
      if (err.message === 'USER_NOT_FOUND') {
        return { success: false, statusCode: 400, error: 'Account could not be found for this reset token.' };
      }
      logger.error({ err }, 'PASSWORD RESET EXECUTION ERROR');
      return { success: false, statusCode: 500, error: 'Internal server error while resetting password' };
    }
  }

  /**
   * Shared, hardened handler for forgot-password requests across student, staff, and admin.
   * Enforces layered rate limiting (global, per-IP, per-account, cooldown), kill switch,
   * token rotation, trusted base URL, and privacy-safe security event logging.
   */
  static async requestPasswordReset({
    req,
    userType,
    normalizedId,
    lookupAccount,
    subject,
    title,
    bodyHtml,
    bodyTextBuilder,
  }) {
    const correlationId = crypto.randomUUID();
    const envName = getEnvName();
    const clientIp = extractClientIp(req);
    const maskedUser = maskIdentifier(normalizedId, userType);

    if (process.env.DISABLE_PASSWORD_RESET_EMAILS === 'true') {
      logger.warn(
        { event: 'PASSWORD_RESET_EMAIL_SUPPRESSED', correlationId, env: envName, userType, reason: 'KILL_SWITCH' },
        '[PASSWORD_RESET_KILL_SWITCH]'
      );
      return {
        statusCode: 503,
        body: { message: 'Password reset emails are temporarily paused for maintenance. Please contact support@kucet.ac.in.' },
      };
    }

    // 1. Global abuse threshold (50 per 15 min per userType)
    const globalCheck = await rateLimitLib.checkRateLimit(`forgot_pwd_global:${userType}`, 50, 900, { failClosed: true });
    if (!globalCheck.success) {
      logger.error(
        { event: 'PASSWORD_RESET_ABUSE_SUSPECTED', correlationId, env: envName, userType, layer: 'global' },
        '[PASSWORD_RESET_GLOBAL_LIMIT]'
      );
      return {
        statusCode: 429,
        headers: { 'Retry-After': '900' },
        body: { message: GENERIC_RESET_MESSAGE },
      };
    }

    // 2. Per-IP rate limit (5 per 15 min)
    const ipCheck = await rateLimitLib.checkRateLimit(`forgot_pwd_ip:${userType}:${clientIp}`, 5, 900, { failClosed: true });
    if (!ipCheck.success) {
      logger.warn(
        { event: 'PASSWORD_RESET_RATE_LIMITED', correlationId, env: envName, userType, layer: 'ip' },
        '[PASSWORD_RESET_IP_LIMIT]'
      );
      return {
        statusCode: 429,
        headers: { 'Retry-After': String(ipCheck.resetIn || ipCheck.ttl || 900) },
        body: { message: GENERIC_RESET_MESSAGE },
      };
    }

    // 3. Per-account rate limit (3 per 15 min) — checked BEFORE DB lookup to prevent enumeration
    const acctCheck = await rateLimitLib.checkRateLimit(`forgot_pwd_acct:${userType}:${normalizedId}`, 3, 900, { failClosed: true });
    if (!acctCheck.success) {
      logger.warn(
        { event: 'PASSWORD_RESET_RATE_LIMITED', correlationId, env: envName, userType, maskedUser, layer: 'account' },
        '[PASSWORD_RESET_ACCOUNT_LIMIT]'
      );
      return {
        statusCode: 429,
        headers: { 'Retry-After': String(acctCheck.resetIn || acctCheck.ttl || 900) },
        body: { message: GENERIC_RESET_MESSAGE },
      };
    }

    // 4. Per-account cooldown / duplicate-request suppression (1 per 120s)
    const cooldownCheck = await rateLimitLib.checkRateLimit(`forgot_pwd_cooldown:${userType}:${normalizedId}`, 1, 120, { failClosed: true });
    if (!cooldownCheck.success) {
      logger.info(
        { event: 'PASSWORD_RESET_RATE_LIMITED', correlationId, env: envName, userType, maskedUser, layer: 'cooldown' },
        '[PASSWORD_RESET_COOLDOWN]'
      );
      return {
        statusCode: 200,
        body: { message: GENERIC_RESET_MESSAGE },
      };
    }

    logger.info(
      { event: 'PASSWORD_RESET_REQUESTED', correlationId, env: envName, userType, maskedUser },
      '[PASSWORD_RESET_REQUESTED]'
    );

    const account = await lookupAccount(normalizedId);
    if (!account || !account.eligible || !account.email) {
      return {
        statusCode: 200,
        body: { message: GENERIC_RESET_MESSAGE },
      };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

    // Invalidate any previous unused tokens for this account before issuing a new one
    await db.update(passwordResetTokens)
      .set({ used_at: now })
      .where(and(
        eq(passwordResetTokens.user_id, normalizedId),
        eq(passwordResetTokens.user_type, userType),
        isNull(passwordResetTokens.used_at)
      ));

    await db.insert(passwordResetTokens).values({
      token_hash: tokenHash,
      user_id: normalizedId,
      user_type: userType,
      expires_at: expiresAt,
      used_at: null
    });

    const baseUrl = getTrustedResetBaseUrl();
    const resetLink = `${baseUrl}/reset-password/${token}`;

    logger.info(
      { event: 'PASSWORD_RESET_EMAIL_QUEUED', correlationId, env: envName, userType, maskedUser },
      '[PASSWORD_RESET_EMAIL_QUEUED]'
    );

    const resolvedSubject = account.customSubject || subject;
    const resolvedTitle = account.customTitle || title;
    const resolvedBodyHtml = account.customBodyHtml || bodyHtml;
    const resolvedBodyText = (account.customBodyTextBuilder || bodyTextBuilder)(resetLink);
    const resolvedActionLabel = account.customActionLabel || 'Reset Password';

    const emailResult = await sendInstitutionalEmail({
      to: account.email,
      subject: resolvedSubject,
      title: resolvedTitle,
      bodyHtml: resolvedBodyHtml,
      bodyText: resolvedBodyText,
      action: {
        url: resetLink,
        label: resolvedActionLabel,
        expiresIn: '60 minutes'
      },
      category: EMAIL_CATEGORIES.PASSWORD_RECOVERY,
    });

    if (!emailResult || emailResult.success === false) {
      logger.error(
        {
          event: 'PASSWORD_RESET_EMAIL_FAILED',
          correlationId,
          env: envName,
          userType,
          maskedUser,
          error: emailResult?.message || 'Unknown email delivery failure',
        },
        '[PASSWORD_RESET_EMAIL_FAILED]'
      );
      return {
        statusCode: 200,
        body: { message: GENERIC_RESET_MESSAGE },
      };
    }

    logger.info(
      {
        event: 'PASSWORD_RESET_EMAIL_SENT',
        correlationId,
        env: envName,
        userType,
        maskedUser,
        suppressed: Boolean(emailResult.suppressed),
        messageId: emailResult.messageId || null,
      },
      '[PASSWORD_RESET_EMAIL_SENT]'
    );

    return {
      statusCode: 200,
      body: { message: GENERIC_RESET_MESSAGE },
    };
  }
}

export default PasswordResetService;
