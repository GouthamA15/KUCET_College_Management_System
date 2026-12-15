import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { eq } from 'drizzle-orm';
import { db } from './index.js';
import { databaseBackupLogs } from './schema/operations.js';
import { DatabaseBackupService } from '../services/backup/DatabaseBackupService.js';
import { CloudinaryBackupService } from '../services/backup/CloudinaryBackupService.js';
import { BACKUP_CONSTANTS } from '../services/backup/backup.constants.js';

// Load environment variables for local CLI execution
const envLocal = path.resolve(process.cwd(), '.env.local');
const envBase = path.resolve(process.cwd(), '.env');

if (fs.existsSync(envLocal)) {
  dotenv.config({ path: envLocal });
} else if (fs.existsSync(envBase)) {
  dotenv.config({ path: envBase });
}

export const DEVELOPER_EMAILS = [
  'sunnysunnit@gmail.com',
  'testersybau67@gmail.com',
  'uzair.mdf@gmail.com',
];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB (${bytes} bytes)`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB (${bytes} bytes)`;
}

/**
 * Resolves Brevo SYSTEM_OPERATIONS credentials without exposing secret values.
 */
export function resolveSystemOperationsBrevoConfig(env = process.env) {
  let apiKey = env.BREVO_API_KEY_SYSTEM_OPERATIONS?.trim();
  let senderEmail = env.BREVO_SENDER_EMAIL_SYSTEM_OPERATIONS?.trim();
  let senderName = env.BREVO_SENDER_NAME_SYSTEM_OPERATIONS?.trim();
  const replyTo = env.BREVO_REPLY_TO_EMAIL_SYSTEM_OPERATIONS?.trim();

  const allowFallback = env.ENABLE_LEGACY_BREVO_KEY_FALLBACK === 'true';

  if (allowFallback) {
    if (!apiKey && env.BREVO_API_KEY) {
      console.warn('[BACKUP_EMAIL_COMPATIBILITY] Using legacy BREVO_API_KEY for SYSTEM_OPERATIONS because BREVO_API_KEY_SYSTEM_OPERATIONS is not configured.');
      apiKey = env.BREVO_API_KEY.trim();
    }
    if (!senderEmail && env.EMAIL_USER) {
      console.warn('[BACKUP_EMAIL_COMPATIBILITY] Using legacy EMAIL_USER for SYSTEM_OPERATIONS because BREVO_SENDER_EMAIL_SYSTEM_OPERATIONS is not configured.');
      senderEmail = env.EMAIL_USER.trim();
    }
  }

  if (!senderName) {
    senderName = 'KUCET Backup System';
  }

  if (!apiKey || !senderEmail) {
    return null;
  }

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!EMAIL_REGEX.test(senderEmail)) {
    return null;
  }

  return {
    apiKey,
    senderEmail,
    senderName,
    replyTo: replyTo && EMAIL_REGEX.test(replyTo) ? replyTo : undefined,
  };
}

/**
 * Builds the structured Brevo email subject and HTML body for a backup execution report.
 */
export function buildBackupNotificationPayload(report) {
  const status = report.status || BACKUP_CONSTANTS.STATUS.FAILED;
  const envLabel = report.environment || 'unknown';
  const dbLabel = report.database || 'unknown';
  const envTag = envLabel.toUpperCase();

  let subject = `❌ URGENT [${envTag}]: KUCET Database Backup Failed (${dbLabel})`;
  let headingColor = '#b91c1c';
  let badgeBg = '#fee2e2';
  let badgeBorder = '#f87171';
  let headingText = 'Database Backup Failed';

  if (status === BACKUP_CONSTANTS.STATUS.SUCCESS) {
    subject = `✅ [${envTag}] KUCET Database Backup Verified (${dbLabel})`;
    headingColor = '#15803d';
    badgeBg = '#dcfce7';
    badgeBorder = '#4ade80';
    headingText = 'Database Backup Verified';
  } else if (status === BACKUP_CONSTANTS.STATUS.PARTIAL_FAILURE) {
    subject = `⚠️ [${envTag}] KUCET Database Backup Partial Failure (${dbLabel})`;
    headingColor = '#b45309';
    badgeBg = '#fef3c7';
    badgeBorder = '#f59e0b';
    headingText = 'Database Backup Partial Failure';
  }

  const rows = [
    ['Final Status', status],
    ['Environment', envLabel],
    ['Database', dbLabel],
    ['Backup Engine', report.engine || 'unknown'],
    ['Workflow Run ID', report.workflowRunId || 'local-cli'],
    ['Started At', report.startedAt || 'N/A'],
    ['Completed At', report.completedAt || 'N/A'],
    ['Dump Status', report.stages?.dump || 'N/A'],
    ['Validation Status', report.stages?.validation || 'N/A'],
    ['Upload Status', report.stages?.upload || 'N/A'],
    ['Remote Verification Status', report.stages?.remoteVerification || 'N/A'],
    ['Retention Status', report.stages?.retention || 'N/A'],
    ['Table Count', report.tableCount != null ? String(report.tableCount) : 'N/A'],
    ['Compressed Size', formatBytes(report.sizeBytes)],
    ['SHA-256 Checksum', report.checksum || 'N/A'],
    ['MD5 Checksum', report.md5 || 'N/A'],
    ['Cloudinary Public ID', report.cloudinaryPublicId || 'N/A'],
    ['Cloudinary Asset ID', report.cloudinaryAssetId || 'N/A'],
    ['Failure Stage', report.failureStage || 'None'],
  ];

  const rowsHtml = rows
    .map(
      ([label, val]) =>
        `<tr><td style="padding:6px 10px;border:1px solid #e5e7eb;font-weight:600;background:#f9fafb;">${escapeHtml(label)}</td><td style="padding:6px 10px;border:1px solid #e5e7eb;font-family:monospace;">${escapeHtml(val)}</td></tr>`
    )
    .join('');

  const errorBlock = report.errorMessage
    ? `<div style="background:${badgeBg};border:1px solid ${badgeBorder};padding:14px;border-radius:6px;margin:16px 0;">
        <strong>Error Detail (${escapeHtml(report.failureStage || 'execution')}):</strong><br/>
        <code style="color:${headingColor};word-break:break-word;">${escapeHtml(report.errorMessage)}</code>
      </div>`
    : '';

  const consistencyBlock = report.consistencyNote
    ? `<p style="font-size:12px;color:#4b5563;"><strong>Consistency Note:</strong> ${escapeHtml(report.consistencyNote)}</p>`
    : '';

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; padding: 20px; color: #1f2937; max-width: 720px;">
      <h2 style="color: ${headingColor}; margin-bottom: 8px;">${escapeHtml(headingText)}</h2>
      <p style="margin-top: 0;">Automated database backup report for <strong>KUCET College Management System</strong>.</p>
      ${errorBlock}
      <table style="border-collapse: collapse; width: 100%; font-size: 13px; margin: 16px 0;">
        <tbody>${rowsHtml}</tbody>
      </table>
      ${consistencyBlock}
      <hr style="border: 0; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="font-size: 12px; color: #6b7280;">Automated system notification from KUCET CMS (Category: SYSTEM_OPERATIONS).</p>
    </div>
  `;

  return { subject, htmlContent };
}

/**
 * Sends structured backup status notification to developer emails via Brevo API (Category: SYSTEM_OPERATIONS).
 */
export async function sendBackupStatusEmail(report, { fetchImpl = fetch, env = process.env } = {}) {
  const cfg = resolveSystemOperationsBrevoConfig(env);
  if (!cfg) {
    console.warn('[BACKUP_EMAIL] Brevo configuration missing or invalid for SYSTEM_OPERATIONS. Skipping email notification.');
    return { sent: false, reason: 'missing_configuration' };
  }

  const { subject, htmlContent } = buildBackupNotificationPayload(report);
  const payload = {
    sender: { email: cfg.senderEmail, name: cfg.senderName },
    to: DEVELOPER_EMAILS.map((email) => ({ email })),
    subject,
    htmlContent,
  };
  if (cfg.replyTo) {
    payload.replyTo = { email: cfg.replyTo };
  }

  try {
    const response = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': cfg.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (response.ok) {
      console.info(`✅ Backup status alert dispatched via Brevo (${report.status}).`);
      return { sent: true, status: response.status, subject };
    }
    const errText = await response.text().catch(() => '');
    console.warn(`⚠️ Brevo API returned HTTP ${response.status}: ${errText.slice(0, 200)}`);
    return { sent: false, status: response.status, reason: 'http_error' };
  } catch (error) {
    console.error('❌ Exception dispatching backup status alert:', error.message);
    return { sent: false, reason: error.message };
  }
}

async function updateBackupLogFailure(logId, errorMessage, startedAtMs) {
  if (!logId) return;
  try {
    await db
      .update(databaseBackupLogs)
      .set({
        status: BACKUP_CONSTANTS.STATUS.FAILED,
        error_message: errorMessage,
        duration_ms: Date.now() - startedAtMs,
        completed_at: new Date(),
      })
      .where(eq(databaseBackupLogs.id, logId));
  } catch (_err) {
    // Non-fatal: do not mask original backup error
  }
}

/**
 * Executes the full backup workflow:
 * 1. Dump + local validation + gzip + SHA-256/MD5
 * 2. Cloudinary upload (when enabled)
 * 3. Independent remote download & checksum/integrity verification
 * 4. Post-verification Cloudinary retention pruning
 * 5. Structured Brevo notification
 */
export async function runCliBackup(deps = {}) {
  const backupService = deps.DatabaseBackupService || DatabaseBackupService;
  const cloudinaryService = deps.CloudinaryBackupService || CloudinaryBackupService;
  const notifyFn = deps.sendBackupStatusEmail || sendBackupStatusEmail;
  const env = deps.env || process.env;

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const targetEnv = String(env.BACKUP_TARGET_ENV || '').trim().toLowerCase() || 'default';
  const uploadToCloudinary = env.BACKUP_UPLOAD_CLOUDINARY === 'true' || targetEnv === BACKUP_CONSTANTS.BACKUP_TARGET_ENVS.TESTING;
  const cleanupLocalAfterRemoteVerify = env.BACKUP_CLEANUP_LOCAL_AFTER_REMOTE_VERIFY === 'true' || Boolean(env.GITHUB_ACTIONS);
  const notifyOnSuccess = env.BACKUP_NOTIFY_ON_SUCCESS !== 'false';

  const report = {
    status: BACKUP_CONSTANTS.STATUS.FAILED,
    environment: targetEnv,
    database: env.DB_DATABASE || 'unknown',
    engine: env.BACKUP_ENGINE || BACKUP_CONSTANTS.BACKUP_ENGINES.AUTO,
    workflowRunId: env.GITHUB_RUN_ID || 'local-cli',
    startedAt,
    completedAt: null,
    stages: {
      dump: 'PENDING',
      validation: 'PENDING',
      upload: uploadToCloudinary ? 'PENDING' : 'NOT_APPLICABLE',
      remoteVerification: uploadToCloudinary ? 'PENDING' : 'NOT_APPLICABLE',
      retention: uploadToCloudinary ? 'PENDING' : 'NOT_APPLICABLE',
    },
    tableCount: null,
    sizeBytes: null,
    checksum: null,
    md5: null,
    cloudinaryPublicId: null,
    cloudinaryAssetId: null,
    consistencyNote: null,
    failureStage: null,
    errorMessage: null,
  };

  console.info(`--- STARTING DATABASE BACKUP [${new Date().toLocaleString()}] ---`);

  let result = null;
  let localFilePath = null;
  let currentStage = 'dump';

  try {
    // Stage 1 & 2: Database Dump + Local Archive Validation + Checksums
    result = await backupService.createBackup({
      triggeredBy: env.GITHUB_ACTIONS ? 'GITHUB_ACTIONS_CRON' : 'SYSTEM_CLI_OR_CRON',
      type: BACKUP_CONSTANTS.BACKUP_TYPES.SCHEDULED,
      engine: env.BACKUP_ENGINE,
      targetEnv: env.BACKUP_TARGET_ENV,
    });

    report.database = result.database || report.database;
    report.engine = result.engine || report.engine;
    report.tableCount = result.tableCount ?? null;
    report.sizeBytes = result.sizeBytes ?? null;
    report.checksum = result.checksum ?? null;
    report.md5 = result.md5 ?? null;
    report.consistencyNote = result.consistencyNote || null;
    report.stages.dump = 'SUCCESS';
    report.stages.validation = 'SUCCESS';

    const resolved = backupService.resolveSafeBackupPath(result.filename, { requireReadable: true });
    localFilePath = resolved.filePath;

    console.info('✅ LOCAL BACKUP COMPLETED AND VERIFIED.');
    console.info(`Filename: ${result.filename}`);
    console.info(`Engine: ${result.engine} | Tables: ${result.tableCount ?? 'N/A'}`);
    console.info(`Size: ${(result.sizeBytes / 1024 / 1024).toFixed(2)} MB`);
    console.info(`SHA-256: ${result.checksum}`);
    console.info(`MD5: ${result.md5}`);

    if (uploadToCloudinary) {
      // Stage 3: Cloudinary Upload
      currentStage = 'upload';
      const uploadRes = await cloudinaryService.uploadBackupArtifact({
        localFilePath,
        filename: result.filename,
        metadata: {
          environment: report.environment,
          database: report.database,
          engine: report.engine,
          tableCount: result.tableCount,
          baseTableCount: result.baseTableCount,
          viewCount: result.viewCount,
          triggerCount: result.triggerCount,
          uncompressedBytes: result.uncompressedBytes,
          sha256: result.checksum,
          md5: result.md5,
          consistencyGuaranteed: result.consistencyGuaranteed,
          consistencyNote: result.consistencyNote,
          workflowRunId: report.workflowRunId,
          startedAt: result.startedAt,
          completedAt: result.completedAt,
        },
        env,
      });

      report.stages.upload = 'SUCCESS';
      report.cloudinaryPublicId = uploadRes.publicId;
      report.cloudinaryAssetId = uploadRes.assetId;
      console.info(`☁️ Cloudinary Upload Complete: ${uploadRes.publicId} (asset_id: ${uploadRes.assetId})`);

      // Stage 4: Independent Remote Download & Verification
      currentStage = 'remoteVerification';
      const remoteRes = await cloudinaryService.verifyRemoteBackupArtifact({
        publicId: uploadRes.publicId,
        expectedSizeBytes: result.sizeBytes,
        expectedSha256: result.checksum,
        expectedMd5: result.md5,
        env,
      });

      report.stages.remoteVerification = 'SUCCESS';
      console.info(
        `🔒 Remote Verification Passed: ${remoteRes.remoteBytes} bytes, SHA-256 verified, ${remoteRes.exportedTableCount} tables.`
      );

      // Clean up local artifact only AFTER remote verification succeeds
      if (cleanupLocalAfterRemoteVerify && localFilePath) {
        try {
          if (fs.existsSync(localFilePath)) fs.unlinkSync(localFilePath);
          const sidecar = `${localFilePath}.sha256`;
          if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
        } catch (_cleanupErr) { /* non-fatal on ephemeral runner */ }
      }

      // Stage 5: Nonessential Post-Backup Cloudinary Retention
      try {
        const pruneRes = await cloudinaryService.pruneTestingBackups({
          retentionDays: BACKUP_CONSTANTS.RETENTION_DAYS,
          protectPublicId: uploadRes.publicId,
          env,
        });
        report.stages.retention = 'SUCCESS';
        console.info(`🧹 Cloudinary Retention Pruned: ${pruneRes.prunedCount} expired archives removed (${pruneRes.retainedCount} retained).`);
      } catch (pruneErr) {
        report.stages.retention = 'FAILED';
        report.status = BACKUP_CONSTANTS.STATUS.PARTIAL_FAILURE;
        report.failureStage = 'retention';
        report.errorMessage = `Backup verified in Cloudinary, but retention pruning failed: ${pruneErr.message}`;
        report.completedAt = new Date().toISOString();
        console.warn(`⚠️ ${report.errorMessage}`);
        await notifyFn(report, { env });
        return report;
      }
    }

    report.status = BACKUP_CONSTANTS.STATUS.SUCCESS;
    report.completedAt = new Date().toISOString();

    if (notifyOnSuccess) {
      await notifyFn(report, { env });
    }
    return report;
  } catch (error) {
    if (currentStage === 'dump') {
      report.stages.dump = 'FAILED';
      report.stages.validation = 'SKIPPED';
      if (uploadToCloudinary) {
        report.stages.upload = 'SKIPPED';
        report.stages.remoteVerification = 'SKIPPED';
        report.stages.retention = 'SKIPPED';
      }
    } else if (currentStage === 'upload') {
      report.stages.upload = 'FAILED';
      report.stages.remoteVerification = 'SKIPPED';
      report.stages.retention = 'SKIPPED';
    } else if (currentStage === 'remoteVerification') {
      report.stages.remoteVerification = 'FAILED';
      report.stages.retention = 'SKIPPED';
    }

    report.status = BACKUP_CONSTANTS.STATUS.FAILED;
    report.failureStage = currentStage;
    report.errorMessage = error.message;
    report.completedAt = new Date().toISOString();

    if (currentStage !== 'dump' && result?.logId) {
      await updateBackupLogFailure(result.logId, `[${currentStage}] ${error.message}`, startedAtMs);
    }

    console.error(`❌ Backup Execution Failed [${currentStage}]: ${error.message}`);
    await notifyFn(report, { env });
    throw error;
  }
}

if (!process.env.VITEST) {
  runCliBackup()
    .then((report) => {
      process.exit(report.status === BACKUP_CONSTANTS.STATUS.FAILED ? 1 : 0);
    })
    .catch(() => {
      process.exit(1);
    });
}
