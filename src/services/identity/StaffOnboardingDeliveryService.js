import crypto from 'crypto';
import { db } from '@/db';
import { staffAccounts, staffOnboardingEmailJobs, auditLogs } from '@/db/schema';
import { eq, and, lte, inArray, isNull, or } from 'drizzle-orm';
import { encrypt, decrypt } from '@/lib/encryption';
import { sendInstitutionalEmail, getTrustedResetBaseUrl, getBaseUrl } from '@/lib/email';
import { EMAIL_CATEGORIES } from '@/lib/email-categories';
import { enqueueJob } from '@/lib/queue';
import logger from '@/lib/logger';

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // omit easily confused I, O
const LOWER = 'abcdefghijkmnopqrstuvwxyz'; // omit easily confused l
const DIGITS = '23456789'; // omit easily confused 0, 1
const SYMBOLS = '!@#$%^&*-_+=?';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

export const INITIAL_PASSWORD_LENGTH = 16;
export const MAX_DELIVERY_ATTEMPTS = 5;

/**
 * Exponential backoff delay (seconds): 60s, 5m, 15m, 60m, 4h
 */
export function computeBackoffSeconds(attemptCount) {
  const schedule = [60, 300, 900, 3600, 14400];
  const idx = Math.min(Math.max(0, attemptCount - 1), schedule.length - 1);
  return schedule[idx];
}

/**
 * Escapes HTML special characters for safe inclusion in transactional email templates.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates a cryptographically secure random initial password using crypto.randomInt
 * and Fisher-Yates shuffling. Guarantees at least one uppercase, lowercase, digit, and symbol.
 */
export function generateInitialPassword(length = INITIAL_PASSWORD_LENGTH) {
  const targetLen = Math.max(12, Number(length) || INITIAL_PASSWORD_LENGTH);
  const pick = (charset) => charset[crypto.randomInt(0, charset.length)];

  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  while (chars.length < targetLen) {
    chars.push(pick(ALL_CHARS));
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

/**
 * Resolves the trusted login URL for staff onboarding emails.
 */
function resolveStaffLoginUrl() {
  try {
    return `${getTrustedResetBaseUrl().replace(/\/+$/, '')}/?login=true`;
  } catch {
    return `${getBaseUrl().replace(/\/+$/, '')}/?login=true`;
  }
}

/**
 * Encrypts the generated password for short-lived delivery retry persistence.
 * Never returns plaintext on error.
 */
export function encryptTemporaryPassword(plainPassword) {
  return encrypt(plainPassword);
}

/**
 * Sanitizes provider error messages so secrets/passwords can never appear in logs or DB.
 */
function sanitizeErrorMessage(rawMessage, secretToScrub = null) {
  let msg = String(rawMessage || 'Unknown email delivery error').slice(0, 480);
  if (secretToScrub && typeof secretToScrub === 'string') {
    msg = msg.split(secretToScrub).join('[REDACTED]');
  }
  return msg;
}

/**
 * Schedules a QStash retry webhook call if QSTASH_TOKEN is configured.
 * Non-blocking and never includes password material in the QStash payload.
 */
async function scheduleExternalRetryIfConfigured(jobId, delaySeconds) {
  if (!process.env.QSTASH_TOKEN || !process.env.QSTASH_CURRENT_SIGNING_KEY) {
    return false;
  }
  try {
    const res = await enqueueJob(
      '/api/webhooks/qstash/staff-onboarding-retry',
      { jobId },
      { delay: Math.max(10, Number(delaySeconds) || 60), retries: 1 }
    );
    return Boolean(res?.success);
  } catch (err) {
    logger.warn({ jobId, err: err?.message }, '[STAFF_ONBOARDING_DELIVERY] QStash scheduling failed; DB retry queue remains active');
    return false;
  }
}

export class StaffOnboardingDeliveryService {
  /**
   * Attempts delivery of a single persisted `staff_onboarding_email_jobs` record.
   *
   * Guarantees:
   * - Idempotent: already-SENT jobs return immediately without re-sending.
   * - Account activation occurs ONLY after the email provider returns `{ success: true }`.
   * - Encrypted password is wiped (`NULL`) immediately on SENT or EXHAUSTED.
   * - Plaintext password is never logged, audited, or returned.
   */
  static async attemptJobDelivery(jobId, { ipAddress = null } = {}) {
    const [job] = await db
      .select()
      .from(staffOnboardingEmailJobs)
      .where(eq(staffOnboardingEmailJobs.id, jobId))
      .limit(1);

    if (!job) {
      return { success: false, status: 'NOT_FOUND', error: 'Delivery job not found.' };
    }

    if (job.status === 'SENT') {
      return { success: true, status: 'SENT', alreadySent: true, messageId: job.message_id || null };
    }

    if (job.status === 'EXHAUSTED') {
      return { success: false, status: 'EXHAUSTED', error: job.last_error || 'Delivery attempts exhausted.' };
    }

    const nextAttempt = Number(job.attempt_count || 0) + 1;
    const maxAttempts = Number(job.max_attempts || MAX_DELIVERY_ATTEMPTS);

    // Atomically mark PROCESSING so concurrent workers do not double-send
    const [claimRes] = await db
      .update(staffOnboardingEmailJobs)
      .set({ status: 'PROCESSING', attempt_count: nextAttempt })
      .where(
        and(
          eq(staffOnboardingEmailJobs.id, job.id),
          inArray(staffOnboardingEmailJobs.status, ['PENDING', 'FAILED'])
        )
      );

    if (claimRes && claimRes.affectedRows === 0) {
      return { success: false, status: 'CONFLICT', error: 'Delivery job is already being processed.' };
    }

    let plainPassword = null;
    let emailResult = null;
    const loginUrl = resolveStaffLoginUrl();

    try {
      if (job.job_type === 'APPROVAL_CREDENTIALS') {
        if (!job.encrypted_password) {
          await db
            .update(staffOnboardingEmailJobs)
            .set({
              status: 'EXHAUSTED',
              last_error: 'Encrypted credential payload is missing or already purged.',
              next_retry_at: null,
            })
            .where(eq(staffOnboardingEmailJobs.id, job.id));
          return { success: false, status: 'EXHAUSTED', error: 'Encrypted credential payload is unavailable. Please resend credentials.' };
        }

        plainPassword = decrypt(job.encrypted_password);
        if (!plainPassword) {
          await db
            .update(staffOnboardingEmailJobs)
            .set({
              status: 'FAILED',
              last_error: 'Failed to decrypt credential payload (verify ENCRYPTION_KEY).',
              next_retry_at: new Date(Date.now() + computeBackoffSeconds(nextAttempt) * 1000),
            })
            .where(eq(staffOnboardingEmailJobs.id, job.id));
          return { success: false, status: 'FAILED', error: 'Credential decryption failed.' };
        }

        const safeName = escapeHtml(job.recipient_name);
        const safeEmpId = escapeHtml(job.employee_id || 'Assigned on Portal');
        const safeEmail = escapeHtml(job.recipient_email);
        const safeRole = escapeHtml(job.assigned_role || 'Staff');
        const safePassword = escapeHtml(plainPassword);

        emailResult = await sendInstitutionalEmail({
          to: job.recipient_email,
          subject: 'KUCET Staff Account Approved — Initial Login Credentials',
          title: 'Staff Account Approved',
          bodyHtml: `
            <p>Dear <strong>${safeName}</strong>,</p>
            <p>Your staff registration for Kakatiya University College of Engineering &amp; Technology (KUCET) CMS has been <strong>approved</strong>.</p>
            <p>You can now sign in using the credentials below. There is no forced password change on first login, and you may update your password at any time from your account settings.</p>
            <div style="margin: 16px 0; padding: 12px 14px; background: #fef3c7; border: 1px solid #f59e0b; border-radius: 6px; color: #78350f; font-size: 13px; line-height: 1.5;">
              <strong>Security Notice:</strong> This initial password was <strong>cryptographically generated by the system</strong> and was <strong>not chosen by you</strong>. Please keep it confidential and consider changing it from your settings page after signing in.
            </div>
          `,
          bodyText: `Dear ${job.recipient_name},\n\nYour staff registration for KUCET CMS has been approved.\n\nLogin ID / Employee ID: ${job.employee_id || ''}\nRegistered Email: ${job.recipient_email}\nAssigned Role: ${job.assigned_role || 'Staff'}\nInitial Password: ${plainPassword}\nLogin URL: ${loginUrl}\n\nSECURITY NOTICE: This initial password was cryptographically generated by the system and was not chosen by you. Keep it confidential. You may change your password anytime from account settings.`,
          infoRows: [
            { label: 'Login ID / Employee ID', value: `<code>${safeEmpId}</code>` },
            { label: 'Registered Email', value: safeEmail },
            { label: 'Assigned Role', value: safeRole },
            { label: 'Initial Password', value: `<code style="font-size:14px;font-weight:700;letter-spacing:0.5px;">${safePassword}</code>` },
            { label: 'Login URL', value: `<a href="${escapeHtml(loginUrl)}">${escapeHtml(loginUrl)}</a>` },
          ],
          action: {
            url: loginUrl,
            label: 'Sign In to KUCET CMS',
            expiresNote: 'This initial password does not expire automatically.',
          },
          category: EMAIL_CATEGORIES.STAFF_ONBOARDING,
        });
      } else if (job.job_type === 'REJECTION_NOTICE') {
        const safeName = escapeHtml(job.recipient_name);
        const safeEmail = escapeHtml(job.recipient_email);
        const safeRole = escapeHtml(job.assigned_role || 'Staff');
        const safeReason = escapeHtml(job.rejection_reason || 'Institutional verification requirements were not met.');

        emailResult = await sendInstitutionalEmail({
          to: job.recipient_email,
          subject: 'KUCET Staff Registration Request Update',
          title: 'Registration Request Not Approved',
          bodyHtml: `
            <p>Dear <strong>${safeName}</strong>,</p>
            <p>Thank you for submitting a staff registration request to Kakatiya University College of Engineering &amp; Technology (KUCET) CMS.</p>
            <p>After administrative review, your registration request for <strong>${safeRole}</strong> has been <strong>rejected</strong>.</p>
            <div style="margin: 16px 0; padding: 12px 14px; background: #fef2f2; border: 1px solid #ef4444; border-radius: 6px; color: #7f1d1d; font-size: 13px; line-height: 1.5;">
              <strong>Reason for Rejection:</strong> ${safeReason}
            </div>
            <p>If you believe this decision was made in error, please contact the Principal or Administrator's office.</p>
          `,
          bodyText: `Dear ${job.recipient_name},\n\nYour KUCET CMS staff registration request for ${job.assigned_role || 'Staff'} (${job.recipient_email}) was rejected.\n\nReason: ${job.rejection_reason || 'Institutional verification requirements were not met.'}\n\nPlease contact the Principal or Administrator's office if you believe this was an error.`,
          infoRows: [
            { label: 'Applicant Name', value: safeName },
            { label: 'Registered Email', value: safeEmail },
            { label: 'Requested Role', value: safeRole },
            { label: 'Status', value: 'REJECTED' },
          ],
          category: EMAIL_CATEGORIES.STAFF_ONBOARDING,
        });
      }
    } catch (sendErr) {
      emailResult = { success: false, message: sanitizeErrorMessage(sendErr?.message, plainPassword) };
    } finally {
      // Clear local reference promptly
      plainPassword = null;
    }

    const now = new Date();
    const deliverySucceeded = Boolean(emailResult && emailResult.success === true);

    if (deliverySucceeded) {
      const wasSuppressed = Boolean(emailResult.suppressed);

      await db.transaction(async (tx) => {
        // 1. Mark job SENT and IMMEDIATELY wipe encrypted_password
        await tx
          .update(staffOnboardingEmailJobs)
          .set({
            status: 'SENT',
            encrypted_password: null,
            message_id: emailResult.messageId || null,
            sent_at: now,
            next_retry_at: null,
            last_error: wasSuppressed ? `SUPPRESSED:${emailResult.reason || 'NON_PROD_ENV'}` : null,
          })
          .where(eq(staffOnboardingEmailJobs.id, job.id));

        // 2. Activate staff account ONLY when provider confirmed credential email submission
        if (job.job_type === 'APPROVAL_CREDENTIALS' && job.staff_account_id) {
          await tx
            .update(staffAccounts)
            .set({ account_status: 'ACTIVE' })
            .where(
              and(
                eq(staffAccounts.id, job.staff_account_id),
                eq(staffAccounts.account_status, 'PENDING_ACTIVATION')
              )
            );

          await tx.insert(auditLogs).values({
            user_id: job.staff_account_id,
            user_type: 'system',
            action: 'STAFF_ACCOUNT_ACTIVATED',
            target_type: 'staff_accounts',
            target_id: String(job.staff_account_id),
            payload_after: {
              account_status: 'ACTIVE',
              method: 'initial_password_email_delivered',
              job_id: job.id,
              suppressed: wasSuppressed,
            },
            ip_address: ipAddress || '127.0.0.1',
          });
        }
      });

      logger.info(
        {
          jobId: job.id,
          jobType: job.job_type,
          staffAccountId: job.staff_account_id,
          suppressed: wasSuppressed,
          messageId: emailResult.messageId || null,
        },
        '[STAFF_ONBOARDING_DELIVERY] Email delivery confirmed'
      );

      return {
        success: true,
        status: 'SENT',
        suppressed: wasSuppressed,
        messageId: emailResult.messageId || null,
        accountActivated: job.job_type === 'APPROVAL_CREDENTIALS',
      };
    }

    // Delivery failed — keep staff account INACTIVE and schedule retry or exhaust
    const safeError = sanitizeErrorMessage(emailResult?.message || 'Email provider returned failure.');
    const exhausted = nextAttempt >= maxAttempts;
    const delaySeconds = computeBackoffSeconds(nextAttempt);
    const nextRetryAt = exhausted ? null : new Date(now.getTime() + delaySeconds * 1000);

    await db
      .update(staffOnboardingEmailJobs)
      .set({
        status: exhausted ? 'EXHAUSTED' : 'FAILED',
        // Wipe encrypted password if retries are exhausted so it does not persist indefinitely
        ...(exhausted ? { encrypted_password: null } : {}),
        next_retry_at: nextRetryAt,
        last_error: safeError,
      })
      .where(eq(staffOnboardingEmailJobs.id, job.id));

    if (!exhausted) {
      await scheduleExternalRetryIfConfigured(job.id, delaySeconds);
    }

    logger.warn(
      {
        jobId: job.id,
        jobType: job.job_type,
        staffAccountId: job.staff_account_id,
        attempt: nextAttempt,
        maxAttempts,
        status: exhausted ? 'EXHAUSTED' : 'FAILED',
        error: safeError,
      },
      '[STAFF_ONBOARDING_DELIVERY] Email delivery failed; account remains inactive'
    );

    return {
      success: false,
      status: exhausted ? 'EXHAUSTED' : 'FAILED',
      attemptCount: nextAttempt,
      maxAttempts,
      nextRetryAt: nextRetryAt ? nextRetryAt.toISOString() : null,
      error: safeError,
      accountActivated: false,
    };
  }

  /**
   * Processes all due PENDING or FAILED onboarding email jobs (idempotent batch worker).
   */
  static async processDueRetries({ limit = 20 } = {}) {
    const now = new Date();
    const dueJobs = await db
      .select({ id: staffOnboardingEmailJobs.id })
      .from(staffOnboardingEmailJobs)
      .where(
        and(
          inArray(staffOnboardingEmailJobs.status, ['PENDING', 'FAILED']),
          or(
            isNull(staffOnboardingEmailJobs.next_retry_at),
            lte(staffOnboardingEmailJobs.next_retry_at, now)
          )
        )
      )
      .limit(Math.max(1, Math.min(100, Number(limit) || 20)));

    const results = [];
    for (const j of dueJobs || []) {
      results.push({ jobId: j.id, ...(await this.attemptJobDelivery(j.id)) });
    }

    return {
      processed: results.length,
      succeeded: results.filter((r) => r.success).length,
      failed: results.filter((r) => !r.success).length,
      results,
    };
  }
}

export default StaffOnboardingDeliveryService;
