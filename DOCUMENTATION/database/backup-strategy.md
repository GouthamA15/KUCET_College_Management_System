# Automated Database Backup Strategy & Disaster Recovery Engine

## 1. System Overview

The **KUCET College Management System (CMS)** maintains an enterprise-grade, hybrid database backup and disaster recovery engine. Designed to guarantee zero data loss and institutional continuity, the engine supports both self-hosted VPS MySQL deployments and managed TiDB Cloud distributed clusters with full TLS 1.2+ SSL encryption.

The architecture integrates automated daily snapshots, persistent storage mounting, cryptographic SHA-256 verification, 14-day retention pruning, guarded admin panel controls, and automated pre-restore safety guarantees.

---

## 2. Core Operational Specifications

| Property | Value / Requirement | Details |
| :--- | :--- | :--- |
| **Schedule** | Daily at **02:00 AM IST** | Configured via host crontab (`0 2 * * *`) and `setup-cron.sh`. |
| **Retention Window** | **14 Days** (30 Days Emergency) | Routine backups older than 14 days are pruned; `_emergency_pre_restore` snapshots are protected 30 days. |
| **Safety Invariant** | **Newest Snapshot Preservation** | The most recent valid backup is **never deleted**, regardless of age. |
| **Storage Location** | `/var/kucet-db-backup` | Mounted as `/app/backups` in `kucet-cms-app`; mode `2770 root:1001`, files `0640` (least privilege). |
| **Database Coverage** | `kucet_cms` + `kucet_event` | `nightly-backup.sh` and `offsite-backup.sh` back up, verify, and sync both schemas independently. |
| **Naming Convention** | `kucet_cms_YYYY-MM-DD_HH-mm-ss.sql.gz` / `kucet_event_YYYY-MM-DD_HH-mm-ss.sql.gz` | Emergency pre-restore snapshots append `_emergency_pre_restore`. |
| **Compression** | Gzip Level 9 (`.sql.gz`) | High compression ratio with streaming pipe. |
| **Integrity Check** | SHA-256 Checksum | Computed post-compression and saved to `.sha256` sidecar & DB logs. |
| **Concurrency Guard** | File Lock (`.backup.lock`) | 15-minute stale timeout prevents concurrent backup/restore tasks. |
| **Database Support** | Hybrid (MySQL 8.0 & TiDB Cloud) | Auto-detects SSL/TLS mode (`--ssl-mode=REQUIRED` / `minVersion: TLSv1.2`). |
| **Admin Controls** | Super Admin (`/admin/infrastructure?tab=backups`) | View registry, trigger manual dump, download, and safe restore. |

---

## 3. Architecture & Execution Workflow

### Automated Backup Pipeline (02:00 AM IST Daily)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as Host Cron / Scheduler (02:00 AM IST)
    participant Engine as DatabaseBackupService / nightly-backup.sh
    participant DB as MySQL / TiDB Cloud
    participant Disk as Persistent Storage (/var/kucet-db-backup)
    participant Log as database_backup_logs & .backup-status.json

    Cron->>Engine: Trigger scheduled backup (0 2 * * *)
    Engine->>Disk: Acquire concurrency lock (.backup.lock)
    Engine->>DB: Test database reachability (SELECT 1)
    Engine->>Disk: Stream mysqldump to temporary .sql.tmp
    Engine->>Engine: Validate SQL header & structure (>1KB check)
    Engine->>Disk: Compress .sql.tmp to .sql.gz.tmp (Gzip-9)
    Engine->>Engine: Compute SHA-256 cryptographic hash
    Engine->>Disk: Atomically rename .sql.gz.tmp to final filename
    Engine->>Disk: Write SHA-256 sidecar file (.sha256)
    Engine->>Disk: Execute 14-day retention pruning (Preserve latest)
    Engine->>Log: Record success metadata in database_backup_logs
    Engine->>Disk: Release concurrency lock
    alt On Failure
        Engine->>Disk: Remove temporary .tmp files
        Engine->>Disk: Preserve all existing valid backups
        Engine->>Log: Record failure error & dispatch Brevo alert email
        Engine->>Disk: Release concurrency lock
    end
```

---

## 4. Guarded Database Restoration Workflow

Database restoration is a critical high-risk operation. To eliminate catastrophic data loss and accidental admin overwrites, the engine enforces a strict multi-stage safety protocol:

```mermaid
flowchart TD
    A[Super Admin Selects Backup in Admin Panel] --> B[Require Exact Confirmation Phrase: RESTORE]
    B --> C[Validate Filename Regex & Path Containment Guard]
    C --> D[Acquire Concurrency Lock]
    D --> E[Verify Archive Integrity / Decompression Test]
    E --> F[MANDATORY EMERGENCY PRE-RESTORE SNAPSHOT]
    F -->|Emergency Snapshot Fails| G[ABORT RESTORATION IMMEDIATELY]
    F -->|Emergency Snapshot Succeeded| H[Execute Database Restoration Stream]
    H --> I[Post-Restore Table Integrity Check]
    I --> J[Rebuild & Invalidate Domain Caches via Redis/In-Memory]
    J --> K[Log Action in audit_logs and database_backup_logs]
    K --> L[Release Lock & Return Success Response to Admin]
```

### Safety Features
1. **Confirmation & Target Separation Guard**: Admin must select an explicit target (`staging`, `development`, `local`, `production-vps`, `production-tidb`), confirm the target database name, and type `RESTORE`.
2. **Pre-Flight Checksum & Full Archive Verification**: Validates SHA-256 sidecar and streams the full `.sql.gz` archive before creating the emergency snapshot.
3. **Emergency Pre-Restore Snapshot**: The system automatically captures a live backup of the current database (`kucet_cms_YYYY-MM-DD_HH-mm-ss_emergency_pre_restore.sql.gz`) while holding the continuous restore lock.
4. **Native MySQL Execution**: Uses the native `mysql` client with a protected `0600` `--defaults-extra-file` (no CLI passwords, no unsafe regex SQL splitting).
5. **Cache Invalidation**: Automatically calls `DisasterRecoveryService.rebuildDomainCaches()` to invalidate Redis and in-memory caches for `academic`, `config`, and `finance` domains.

---

## 5. Retention Pruning Policy

To prevent storage exhaustion while preserving institutional recoverability, `DatabaseBackupService.pruneRetention()` and `DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh` enforce per-prefix retention:

1. Gathers `.sql.gz` and `.sql` snapshots independently per database prefix (`kucet_cms_*` / `db_*`, and `kucet_event_*`).
2. Sorts snapshots in descending order by timestamp (newest first).
3. **Inviolable Invariant**: Index `0` (the newest snapshot for **each** database) is **always protected** from deletion, even if older than 14 days.
4. All other routine snapshots older than 14 days (`mtime > 14 days`) are safely unlinked along with their `.sha256` sidecars (emergency pre-restore snapshots are retained 30 days).
5. `nightly-backup.sh` streams credentials via a `0600` `--defaults-extra-file` over stdin (`docker exec -i` without `exec`, preserving `EXIT INT TERM` cleanup) rather than CLI `-p` arguments, and runs retention **only after** both `kucet_cms` and `kucet_event` dumps succeed (partial failure marks the failing DB as `FAILED` in `.backup-status.json`, exits non-zero, and skips pruning).
6. `offsite-backup.sh` syncs `kucet_cms_*`, `kucet_event_*`, and `db_*` archives plus `.sha256` sidecars, verifies uploads via `rclone check --one-way` (note: against an `rclone` `crypt` remote without a common unencrypted hash, `rclone check` validates object presence and decrypted sizes; live production `rclone.conf` remains pending host provisioning), and when `OFFSITE_PRUNE_ENABLED=true` excludes the newest remote snapshot per prefix from deletion.
7. `scripts/deployment/verify-restore-drill.mjs` runs production refusal checks before dynamically importing `DatabaseBackupService`, rejecting `kucet_cms`, `kucet_event`, `experiment_college_db`, `db`/`db.*`, `tidbcloud.com`, and non-allowlisted targets (`local`, `development`, `staging`, `ci`, `drill`).

---

## 5a. Required Environment Variables & Operational Recovery

- **Local Backup (`nightly-backup.sh`):** `ENV_FILE`, `DB_BACKUP_PATH`, `CONTAINER_NAME`, `BACKUP_GID`, `RETENTION_DAYS`, `EMERGENCY_RETENTION_DAYS`, `BACKUP_INCLUDE_EVENT_DB`, `BACKUP_DB_USER` / `BACKUP_DB_PASSWORD` (optional dedicated backup account overriding `DB_USER` / `DB_PASSWORD`), `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `EXPERIMENT_DB_HOST`, `EXPERIMENT_DB_PORT`, `EXPERIMENT_DB_USER`, `EXPERIMENT_DB_PASSWORD`, `EXPERIMENT_DB_DATABASE`, `BACKUP_ALERT_WEBHOOK_URL` *(never store or print plaintext values in logs)*.
- **Offsite Sync (`offsite-backup.sh`):** `RCLONE_CONFIG` (with configured encrypted `crypt` remote matching `OFFSITE_REMOTE_NAME` and `OFFSITE_REMOTE_DIR`), `OFFSITE_RETENTION_DAYS`, `OFFSITE_PRUNE_ENABLED`, `DB_BACKUP_PATH`, `BACKUP_GID`, `BACKUP_ALERT_WEBHOOK_URL`.
- **Restore Drill (`verify-restore-drill.mjs`):** `RESTORE_DRILL_TARGET` (`local` / `development` / `staging` / `ci` / `drill`), `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_DATABASE` *(non-production schema only)*.
- **Operational Recovery Steps:**
  1. Verify local (or fetched offsite) archive checksum (`sha256sum -c <file>.sql.gz.sha256`) and gzip stream (`gzip -t <file>.sql.gz`).
  2. Never test recovery against production; verify restore mechanics beforehand against an isolated DB (`RESTORE_DRILL_TARGET=staging DB_DATABASE=kucet_restore_drill npx tsx scripts/deployment/verify-restore-drill.mjs`).
  3. Trigger guarded restore via Super Admin UI (`/admin/infrastructure?tab=backups`) or CLI (`scripts/deployment/backup-restore.sh`), confirming the mandatory `_emergency_pre_restore` snapshot succeeds first.
  4. Run post-mortem verification (`SELECT COUNT(*) FROM information_schema.tables`, login/auth checks, and `database_backup_logs` inspection). *(Note: Offsite sync, dual-DB backup scripts, and restore drill scripts remain uncommitted mixed WIP locally and are not yet active in production.)*

---

## 6. Hybrid Database Environment Compatibility

The backup engine is designed for dual deployment models:

### Model A: Local Dockerized / VPS MySQL
- Uses `docker exec kucet-cms-db mysqldump ...` or container-level `DatabaseBackupService`.
- Connects over local internal network bridge.

### Model B: TiDB Cloud (Serverless / Dedicated)
- Auto-detects `DB_SSL=true` or host containing `tidbcloud.com`.
- Enforces TLS 1.2+ encrypted channels (`rejectUnauthorized: true`, `--ssl-mode=REQUIRED`).
- Handles TiDB multi-table constraints cleanly during restoration.

---

## 7. Administrative Controls & API Reference

### Endpoints (`src/app/api/admin/infrastructure/backups/`)

| Method | Endpoint | Authorization | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/infrastructure/backups` | Super Admin | Lists all persistent backups, metadata, sizes, types, and SHA-256 hashes. |
| `POST` | `/api/admin/infrastructure/backups` | Super Admin | Triggers an on-demand manual backup snapshot with progress feedback. |
| `GET` | `/api/admin/infrastructure/backups/download/[filename]` | Super Admin | Securely streams compressed backup file with path-traversal protection. |
| `GET` | `/api/admin/infrastructure/backups/schedule` | Super Admin | Read-only policy & last-run status (`0 2 * * *`, 14-day retention). |
| `POST` | `/api/admin/infrastructure/backups/restore` | Super Admin | Initiates guarded restore (requires `{ filename, confirmPhrase: "RESTORE", target, confirmTargetDatabase }`). |

---

## 8. CLI & Shell Tools

| Script | Purpose | Usage |
| :--- | :--- | :--- |
| `scripts/deployment/verify-restore-drill.mjs` | Isolated MySQL 8.0 restore verification | `npx tsx scripts/deployment/verify-restore-drill.mjs` |
| `DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh` | Host cron backup runner (02:00 AM IST) | `bash DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh` |
| `DEPLOYMENT_PACKAGE/SCRIPTS/offsite-backup.sh` | Offsite rclone sync + `rclone check` (04:00 AM IST) | `bash DEPLOYMENT_PACKAGE/SCRIPTS/offsite-backup.sh` |
| `scripts/deployment/backup-restore.sh` | CLI backup and recovery utility | `bash scripts/deployment/backup-restore.sh restore <file.sql.gz> <target> <db>` |
| `npm run db:backup` | Node.js backup execution | `npm run db:backup` |

---

## 9. Verification & Post-Mortem Checklist

After performing a restore or verifying disaster recovery readiness:
1. Verify table counts: `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'kucet_cms';`
2. Test admin login and role authorization.
3. Verify student and staff profile records.
4. Check `database_backup_logs` and `audit_logs` for operational records.
5. Verify that recent backup files in `/var/kucet-db-backup` have companion `.sha256` files.

---

## 10. Data Safety Hierarchy: Application vs. Database Recovery

To guarantee data safety and operational efficiency, the system strictly separates **operational business transitions** from **cluster disaster recovery**:

```
                              DATA SAFETY STRATEGY
                                       │
            ┌──────────────────────────┴──────────────────────────┐
            ▼                                                     ▼
┌─────────────────────────────────┐                 ┌─────────────────────────────────┐
│     APPLICATION-LEVEL LAYER     │                 │      DATABASE-LEVEL LAYER       │
│    (Operational Data Safety)    │                 │       (Disaster Recovery)       │
├─────────────────────────────────┤                 ├─────────────────────────────────┤
│ • Soft Rejection (REJECTED enum)│                 │ • Automated Daily Gzip-9 Dumps  │
│ • admission_status_history      │                 │ • SHA-256 Checksum Sidecars     │
│ • Preserved Proof Media Files   │                 │ • Emergency Pre-Restore Dumps   │
│ • 1-Click Surgical Restoration  │                 │ • Continuous WAL & PITR Logs    │
│ • Zero Physical SQL DELETEs     │                 │ • Cluster Hardware Recovery     │
└─────────────────────────────────┘                 └─────────────────────────────────┘
```

1. **Application-Level Operational Recovery:** Rejection of admission applications, student profile changes, or document disputes must **never** physically delete rows or assets. Instead, records transition into `REJECTED` status with full audit logging in `admission_status_history`, enabling staff to inspect rationale or surgically restore records in 1 click without affecting any other database record.
2. **Database-Level Disaster Recovery:** Full-cluster restoration via `DatabaseBackupService` and point-in-time recovery (PITR) is reserved for catastrophic cluster outages, disk corruption, or infrastructure migration.

