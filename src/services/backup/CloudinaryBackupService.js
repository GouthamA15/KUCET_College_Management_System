import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { v2 as cloudinary } from 'cloudinary';
import logger from '@/lib/logger';
import { BACKUP_CONSTANTS } from './backup.constants.js';
import { DatabaseBackupService } from './DatabaseBackupService.js';

/**
 * Configures and validates Cloudinary SDK credentials without logging secrets.
 */
export function ensureCloudinaryConfigured(client = cloudinary, env = process.env) {
  const cloudName = String(env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = String(env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = String(env.CLOUDINARY_API_SECRET || '').trim();

  if (!cloudName || !apiKey || !apiSecret) {
    const missing = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
      .filter((k) => !String(env[k] || '').trim());
    throw new Error(`Cloudinary configuration incomplete: missing ${missing.join(', ')}.`);
  }

  client.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  return client;
}

export class CloudinaryBackupService {
  /**
   * Uploads a validated compressed testing backup and its metadata sidecar
   * to Cloudinary under `kucet/backups/` with authenticated access mode.
   */
  static async uploadBackupArtifact({
    localFilePath,
    filename,
    metadata = {},
    client = cloudinary,
    env = process.env,
  }) {
    if (!localFilePath || !fs.existsSync(localFilePath)) {
      throw new Error(`Cannot upload backup: local file does not exist (${filename || 'unknown'}).`);
    }
    if (!filename || !filename.startsWith(BACKUP_CONSTANTS.CLOUDINARY_TESTING_PREFIX)) {
      throw new Error(`Cloudinary testing backup refused: filename "${filename}" must start with "${BACKUP_CONSTANTS.CLOUDINARY_TESTING_PREFIX}".`);
    }

    ensureCloudinaryConfigured(client, env);

    const fileStats = fs.statSync(localFilePath);
    const expectedBytes = fileStats.size;
    if (expectedBytes <= 0) {
      throw new Error(`Cannot upload empty backup file (${filename}).`);
    }

    const checksums =
      metadata.sha256 && metadata.md5
        ? { sha256: metadata.sha256, md5: metadata.md5 }
        : await DatabaseBackupService.calculateFileChecksums(localFilePath);

    const folder = BACKUP_CONSTANTS.CLOUDINARY_BACKUP_FOLDER;
    const expectedPrefix = `${folder}/${BACKUP_CONSTANTS.CLOUDINARY_TESTING_PREFIX}`;

    const uploadResult = await client.uploader.upload(localFilePath, {
      folder,
      resource_type: 'raw',
      type: 'upload',
      public_id: filename,
      use_filename: false,
      unique_filename: false,
      overwrite: false,
      access_mode: 'authenticated',
      context: {
        environment: String(metadata.environment || 'testing'),
        database: String(metadata.database || 'college_db'),
        engine: String(metadata.engine || BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM),
        sha256: checksums.sha256,
        md5: checksums.md5,
        table_count: String(metadata.tableCount ?? ''),
        created_at: String(metadata.completedAt || new Date().toISOString()),
      },
    });

    if (!uploadResult || !uploadResult.public_id || !uploadResult.asset_id) {
      throw new Error('Cloudinary upload failed: incomplete upload response (missing public_id or asset_id).');
    }
    if (!uploadResult.public_id.startsWith(expectedPrefix)) {
      throw new Error(`Cloudinary upload namespace mismatch: unexpected public_id "${uploadResult.public_id}".`);
    }
    if (Number(uploadResult.bytes) !== expectedBytes) {
      throw new Error(
        `Cloudinary byte-size mismatch for ${uploadResult.public_id}: expected ${expectedBytes} bytes, got ${uploadResult.bytes} bytes.`
      );
    }
    if (uploadResult.etag && uploadResult.etag.toLowerCase() !== checksums.md5.toLowerCase()) {
      throw new Error(
        `Cloudinary upload ETag/MD5 mismatch for ${uploadResult.public_id}: expected ${checksums.md5}, got ${uploadResult.etag}.`
      );
    }

    const sidecarPayload = {
      filename,
      publicId: uploadResult.public_id,
      assetId: uploadResult.asset_id,
      environment: metadata.environment || 'testing',
      database: metadata.database || 'college_db',
      engine: metadata.engine || BACKUP_CONSTANTS.BACKUP_ENGINES.MYSQLDUMP_NPM,
      tableCount: metadata.tableCount ?? null,
      baseTableCount: metadata.baseTableCount ?? null,
      viewCount: metadata.viewCount ?? 0,
      triggerCount: metadata.triggerCount ?? 0,
      sizeBytes: expectedBytes,
      uncompressedBytes: metadata.uncompressedBytes ?? null,
      sha256: checksums.sha256,
      md5: checksums.md5,
      consistencyGuaranteed: Boolean(metadata.consistencyGuaranteed),
      consistencyNote: metadata.consistencyNote || null,
      workflowRunId: metadata.workflowRunId || null,
      startedAt: metadata.startedAt || null,
      completedAt: metadata.completedAt || new Date().toISOString(),
    };

    const sidecarTmpPath = path.join(
      os.tmpdir(),
      `.kucet_meta_${process.pid}_${crypto.randomBytes(6).toString('hex')}.json`
    );
    let sidecarResult;
    try {
      fs.writeFileSync(sidecarTmpPath, JSON.stringify(sidecarPayload, null, 2), { mode: 0o600 });
      sidecarResult = await client.uploader.upload(sidecarTmpPath, {
        folder,
        resource_type: 'raw',
        type: 'upload',
        public_id: `${filename}.meta.json`,
        use_filename: false,
        unique_filename: false,
        overwrite: false,
        access_mode: 'authenticated',
      });
    } finally {
      if (fs.existsSync(sidecarTmpPath)) {
        try { fs.unlinkSync(sidecarTmpPath); } catch (_e) { /* ignore */ }
      }
    }

    if (!sidecarResult || !sidecarResult.public_id || !sidecarResult.asset_id) {
      throw new Error('Cloudinary metadata sidecar upload failed: incomplete upload response.');
    }

    logger.info(
      {
        publicId: uploadResult.public_id,
        assetId: uploadResult.asset_id,
        bytes: uploadResult.bytes,
        metadataPublicId: sidecarResult.public_id,
      },
      '[CloudinaryBackupService] Backup and metadata sidecar uploaded'
    );

    return {
      publicId: uploadResult.public_id,
      assetId: uploadResult.asset_id,
      bytes: Number(uploadResult.bytes),
      etag: uploadResult.etag || null,
      version: uploadResult.version || null,
      createdAt: uploadResult.created_at || new Date().toISOString(),
      metadataPublicId: sidecarResult.public_id,
      metadataAssetId: sidecarResult.asset_id,
    };
  }

  /**
   * Independently downloads a Cloudinary raw backup via a short-lived signed URL
   * and verifies byte size, SHA-256, MD5, gzip decompression, and SQL integrity.
   * Never logs or returns signed URLs.
   */
  static async verifyRemoteBackupArtifact({
    publicId,
    expectedSizeBytes,
    expectedSha256,
    expectedMd5,
    expectedTables = null,
    client = cloudinary,
    fetchImpl = fetch,
    env = process.env,
  }) {
    if (!publicId || !publicId.startsWith(`${BACKUP_CONSTANTS.CLOUDINARY_BACKUP_FOLDER}/${BACKUP_CONSTANTS.CLOUDINARY_TESTING_PREFIX}`)) {
      throw new Error(`Invalid Cloudinary testing backup publicId "${publicId || ''}".`);
    }

    ensureCloudinaryConfigured(client, env);

    const downloadUrl = client.utils.private_download_url(publicId, '', {
      resource_type: 'raw',
      type: 'upload',
      expires_at: Math.floor(Date.now() / 1000) + 120,
    });

    const tmpPath = path.join(
      os.tmpdir(),
      `.kucet_verify_${process.pid}_${crypto.randomBytes(6).toString('hex')}.sql.gz`
    );

    try {
      const response = await fetchImpl(downloadUrl);
      if (!response || !response.ok) {
        throw new Error(`Remote Cloudinary artifact download failed (HTTP ${response?.status || 'unknown'}).`);
      }

      if (response.body && typeof response.body.getReader === 'function') {
        await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tmpPath, { mode: 0o600 }));
      } else {
        const arrayBuf = await response.arrayBuffer();
        fs.writeFileSync(tmpPath, Buffer.from(arrayBuf), { mode: 0o600 });
      }

      const remoteBytes = fs.statSync(tmpPath).size;
      if (remoteBytes !== expectedSizeBytes) {
        throw new Error(
          `Remote Cloudinary byte-size mismatch for ${publicId}: expected ${expectedSizeBytes} bytes, downloaded ${remoteBytes} bytes.`
        );
      }

      const { sha256: remoteSha256, md5: remoteMd5 } = await DatabaseBackupService.calculateFileChecksums(tmpPath);
      if (expectedSha256 && remoteSha256 !== expectedSha256) {
        throw new Error(`Remote Cloudinary SHA-256 checksum mismatch for ${publicId}.`);
      }
      if (expectedMd5 && remoteMd5 !== expectedMd5) {
        throw new Error(`Remote Cloudinary MD5 checksum mismatch for ${publicId}.`);
      }

      const structure = await DatabaseBackupService.verifyArchiveAndSqlStructure(tmpPath, true, {
        expectedTables,
        requireCompletionFooter: true,
      });

      logger.info(
        {
          publicId,
          remoteBytes,
          remoteSha256,
          exportedTableCount: structure.exportedTableCount,
          hasCompletionFooter: structure.hasCompletionFooter,
        },
        '[CloudinaryBackupService] Remote artifact independently verified'
      );

      return {
        verified: true,
        publicId,
        remoteBytes,
        sha256: remoteSha256,
        md5: remoteMd5,
        totalSqlBytes: structure.totalBytes,
        exportedTableCount: structure.exportedTableCount,
        hasCompletionFooter: structure.hasCompletionFooter,
      };
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch (_err) { /* ignore cleanup error */ }
      }
    }
  }

  /**
   * Applies retention pruning strictly to `kucet/backups/kucet_testing_*.sql.gz` assets.
   * Always protects the newest verified backup and `protectPublicId`, and never touches
   * legacy `kucet_db_backup_*` assets.
   */
  static async pruneTestingBackups({
    retentionDays = BACKUP_CONSTANTS.RETENTION_DAYS,
    protectPublicId = null,
    client = cloudinary,
    env = process.env,
  } = {}) {
    ensureCloudinaryConfigured(client, env);

    const folder = BACKUP_CONSTANTS.CLOUDINARY_BACKUP_FOLDER;
    const resources = [];
    let nextCursor = undefined;

    do {
      const page = await client.api.resources_by_asset_folder(folder, {
        resource_type: 'raw',
        max_results: 500,
        ...(nextCursor ? { next_cursor: nextCursor } : {}),
      });
      if (Array.isArray(page?.resources)) {
        resources.push(...page.resources);
      }
      nextCursor = page?.next_cursor;
    } while (nextCursor);

    const testingPrefix = `${folder}/${BACKUP_CONSTANTS.CLOUDINARY_TESTING_PREFIX}`;
    const allPublicIds = new Set(resources.map((r) => r.public_id));
    const archives = resources
      .filter((r) => r.public_id.startsWith(testingPrefix) && r.public_id.endsWith('.sql.gz'))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    if (archives.length <= 1) {
      return {
        prunedCount: 0,
        prunedPublicIds: [],
        retainedCount: archives.length,
      };
    }

    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const toDelete = [];

    // Index 0 is ALWAYS protected regardless of age.
    for (let i = 1; i < archives.length; i++) {
      const item = archives[i];
      if (protectPublicId && item.public_id === protectPublicId) {
        continue;
      }
      const createdMs = new Date(item.created_at).getTime();
      if (Number.isFinite(createdMs) && createdMs < cutoffMs) {
        toDelete.push(item.public_id);
        const sidecarId = `${item.public_id}.meta.json`;
        if (allPublicIds.has(sidecarId)) {
          toDelete.push(sidecarId);
        }
      }
    }

    if (toDelete.length > 0) {
      for (let i = 0; i < toDelete.length; i += 100) {
        const batch = toDelete.slice(i, i + 100);
        await client.api.delete_resources(batch, { resource_type: 'raw', type: 'upload' });
      }
    }

    const prunedArchivesCount = toDelete.filter((id) => id.endsWith('.sql.gz')).length;
    return {
      prunedCount: prunedArchivesCount,
      prunedPublicIds: toDelete,
      retainedCount: archives.length - prunedArchivesCount,
    };
  }
}

export default CloudinaryBackupService;
