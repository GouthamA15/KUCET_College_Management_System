# KUCET CMS — Phase II Isolated Staging Infrastructure Provisioning Plan

**Date:** 2026-11-29  
**Target Branch:** `testvanilla` (verified Phase II base commit: `bda025cd`)  
**Safety Guarantee:** Production containers (`deployment_package` / `kucet-cms-*`), `.env.production`, `kucet_cms`, shared TiDB `college_db`, `/var/www/kucet-storage`, and `/var/kucet-db-backup` remain completely untouched and isolated.

---

## Status Classification Overview (`PREPARED` / `PROVISIONED` / `VERIFIED`)

| Component | Lifecycle Status | Details & Evidence |
|---|---|---|
| `.env.staging.example` | **PREPARED & VERIFIED (Static)** | Placeholder-only staging template created; `.env.staging` added to `.gitignore` |
| `DEPLOYMENT_PACKAGE/docker-compose.staging.yml` | **PREPARED & VERIFIED (YAML/Config)** | Isolated Compose project `kucet_cms_staging`, `${STAGING_ENV_FILE:-../.env.staging}` `env_file`, bridge `kucet_cms_staging_net`, separate volumes & loopback ports (`3100`, `4100`, `8080`, `3307`, `6380`) verified via `docker compose config` |
| `DEPLOYMENT_PACKAGE/nginx/nginx.staging.conf` | **PREPARED** | Upstream DNS points solely to `kucet-cms-staging-app:3000` & `kucet-cms-staging-realtime:4000` |
| `DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh` | **PREPARED & VERIFIED (Dry-Run/Refusal)** | `bash -n` OK; symlink & parent path traversal checks added (`readlink -f`, `-L`); refuses `kucet_cms`, `college_db`, unconfirmed `tidbcloud.com`, prod storage/backup paths |
| `DEPLOYMENT_PACKAGE/SCRIPTS/backup-staging-db.sh` | **PREPARED & VERIFIED (Dry-Run/Refusal)** | `bash -n` OK; refuses non-`kucet_cms_staging` DB, non-`/var/kucet-staging-db-backup` path, and symlinks; streams `DB_ROOT_PASSWORD` over stdin into container `mktemp` `0600` `--defaults-extra-file` + SHA-256 |
| `DEPLOYMENT_PACKAGE/SCRIPTS/staging-health-check.sh` | **PREPARED & VERIFIED (Syntax)** | `bash -n` OK; targets exclusively `kucet-cms-staging-*`, `127.0.0.1:8080`, `127.0.0.1:4100` |
| HP Pro Tower Host Inspection & Live Containers | **BLOCKED / NOT TESTED** | HP host (`kucet-dev-hp-pro-tower-280-g9-pci-desktop-pc`) offline on Tailscale (`ssh` exit `255`); live container boot & hardware check deferred until reachable |

---

## 1. Existing Infrastructure Findings

1. **Docker Compose (`DEPLOYMENT_PACKAGE/docker-compose.yml`):** Production defines project `deployment_package`, containers `kucet-cms-{app,realtime,proxy,db,redis,monitor}`, network `cms-network`, host mounts `/var/www/kucet-storage` + `/var/kucet-db-backup`, and host port `80:80` plus loopback ports `3000`, `4000`, `3001`, `3306`, `6379`.
2. **Nginx (`DEPLOYMENT_PACKAGE/nginx/nginx.conf`):** Hardcodes `http://kucet-cms-app:3000`, `http://kucet-cms-realtime:4000`, and redirects `X-Forwarded-Proto: http` -> HTTPS; cannot be shared directly without routing risk.
3. **Database Migrations (`src/db/migrate-config.js`):** Already provides `MIGRATE_TARGET=staging`, loading `.env.staging` cleanly and rejecting `tidbcloud.com` unless `ALLOW_STAGING_TIDB=true`.
4. **Storage (`src/lib/providers/storage/LocalStorageProvider.js`, `prepare-storage.sh`):** Uses `/app/storage` inside containers (`UID 1001 nextjs`). `prepare-storage.sh` hardcodes `/var/kucet-db-backup`, so a dedicated `setup-staging.sh` is required to isolate both `/var/www/kucet-staging-storage` and `/var/kucet-staging-db-backup`.
5. **`.gitignore`:** Previously ignored `.env.production` and `.env.test`, but **did not ignore `.env.staging`** — fixed in `.gitignore` before provisioning.

---

## 2. Proposed Isolated Staging Architecture

```text
  Host Loopback (Staging Only)        Docker Network: kucet_cms_staging_net
  ─────────────────────────────       ─────────────────────────────────────
  127.0.0.1:8080 ──▶ nginx-staging ──▶ app-staging (kucet-cms-staging-app:3000)
                                   ├──▶ realtime-staging (kucet-cms-staging-realtime:4000)
  127.0.0.1:3307 ─────────────────────▶ db-staging (MySQL 8.0 / kucet_cms_staging)
  127.0.0.1:6380 ─────────────────────▶ redis-staging (redis:7-alpine)
  (or optional TLS -> Isolated TiDB Serverless staging branch with ALLOW_STAGING_TIDB=true)
```

- **Separate Compose Project:** `kucet_cms_staging` (`DEPLOYMENT_PACKAGE/docker-compose.staging.yml`).
- **Separate Internal Network:** `kucet_cms_staging_net` (zero container DNS overlap with `cms-network`).
- **Separate Named Volumes:** `kucet_cms_staging_db_data`, `kucet_cms_staging_redis_data`.
- **Zero Production Port Collisions:** All staging host bindings remain strictly on `127.0.0.1` (`8080`, `3100`, `4100`, `3307`, `6380`).

---

## 3. Required Environment Variables (`.env.staging.example`)

Copy `.env.staging.example` to `.env.staging` (`chmod 600 .env.staging`, gitignored) and supply isolated non-production secrets:

- **Runtime:** `NODE_ENV=production`, `NEXT_PUBLIC_WORKING_ENV=staging`
- **Database (Option A — Docker MySQL 8.0):** `DB_HOST=db-staging`, `DB_PORT=3306`, `DB_DATABASE=kucet_cms_staging`, `DB_USER`, `DB_PASSWORD`, `DB_ROOT_PASSWORD`, `DB_SSL=false`, `DB_BACKUP_PATH=/var/kucet-staging-db-backup`
- **Database (Option B — Isolated TiDB Cloud Staging):** Dedicated staging cluster/branch (`DB_DATABASE=kucet_cms_staging`, NEVER `college_db`), `DB_PORT=4000`, `DB_SSL=true`, `ALLOW_STAGING_TIDB=true`
- **Secrets:** Distinct `JWT_SECRET` (>=32 chars), `CERTIFICATE_SECRET`, `ENCRYPTION_KEY` (64 hex chars) generated via `openssl rand -hex 32`
- **Redis & Rate Limiter:** `REDIS_URL=redis://redis-staging:6379`, `RATE_LIMIT_MULTI_INSTANCE=false` (set `true` during multi-replica tests)
- **Storage & URLs:** `STORAGE_PROVIDER=local`, `NEXT_PUBLIC_STORAGE_TYPE=local`, `LOCAL_STORAGE_PATH=/app/storage`, `STAGING_STORAGE_ROOT=/var/www/kucet-staging-storage`, `NEXT_PUBLIC_BASE_URL=http://127.0.0.1:8080`

---

## 4. DNS, Firewall & Port Configuration

- **Host Binding:** All exposed staging ports (`127.0.0.1:8080`, `3100`, `4100`, `3307`, `6380`) bind strictly to loopback, preventing public LAN/WAN access or collision with production ports (`80`, `3000`, `4000`, `3001`, `3306`, `6379`).
- **External Staging Access (Optional):** Expose `http://127.0.0.1:8080` strictly over an authenticated Tailscale ACL / SSH local port-forward (`ssh -L 8080:127.0.0.1:8080 <staging-host>`) rather than opening public firewall ports.

---

## 5. Database & Redis Plans

### C. Database Provisioning, Backup, Restore & Migration `0040`
1. **Compatible Engine:** MySQL `8.0` (`db-staging`) and/or isolated TiDB Cloud Serverless staging branch (`minVersion: TLSv1.2`, `rejectUnauthorized: true`, `DB_SSL=true`).
2. **Pre-Migration Backup:**
   ```bash
   bash DEPLOYMENT_PACKAGE/SCRIPTS/backup-staging-db.sh
   ```
   *(Loads `.env.staging`, enforces `DB_DATABASE=kucet_cms_staging`, writes `0600` `.sql` + `.sha256` into `/var/kucet-staging-db-backup`, and passes root credentials via stdin `mktemp` `--defaults-extra-file` without exposing secrets in process arguments.)*
3. **Migration Execution (`0040`):**
   - For MySQL container on port `3307`: `env -u DATABASE_URL MIGRATE_TARGET=staging MIGRATE_HOST=127.0.0.1 DB_PORT=3307 npm run db:migrate:staging`
   - For isolated TiDB staging cluster: `env -u DATABASE_URL MIGRATE_TARGET=staging ALLOW_STAGING_TIDB=true npm run db:migrate:staging`
4. **Restore Drill:** Stop `app-staging`, restore dump (`mysql ... kucet_cms_staging < backup.sql`), re-verify row counts.
5. **Data Isolation Rule:** Seed only synthetic/anonymized records; **never** export or copy production student PII into staging.

### D. Dedicated Staging Redis Plan
- `redis-staging` (`redis:7-alpine`, AOF enabled, isolated volume `staging-redis-data`).
- `REDIS_URL=redis://redis-staging:6379` tested inside `kucet-cms-staging-app` with `ioredis` Lua atomic counters (`src/lib/rate-limit.js`).
- Validate: (a) allow/block under load, (b) `docker stop kucet-cms-staging-redis` -> verify MySQL `rate_limits` Tier 2 failover, (c) `RATE_LIMIT_MULTI_INSTANCE=true` with both stopped -> verify fail-closed `DISTRIBUTED_STORE_UNAVAILABLE`.

---

## 6. Storage Isolation Plan

- Dedicated host tree `/var/www/kucet-staging-storage` owned by `1001:1001` (`775` upload subtrees, `755` `kucet/institution`).
- Zero mount overlap with `/var/www/kucet-storage`.
- Verify `/api/assets/view/...` and `/api/student/requests/image/[request_id]` using synthetic uploaded dummy PNG files across student, cross-branch HOD, same-branch HOD, faculty, admission, finance, and inactive user accounts.

---

## 7. Provisioning & Subsequent Staging Verification Commands

Run **only** on an authorized staging host after populating real staging secrets into `.env.staging`:

```bash
# 1. Initialize .env.staging safely (replace all placeholder secrets)
cp .env.staging.example .env.staging && chmod 600 .env.staging

# 2. Validate isolation guardrails (dry-run, then confirm directory creation)
bash DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh --dry-run
bash DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh --confirm

# 3. Boot isolated staging database & Redis first
docker compose -p kucet_cms_staging -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml --env-file .env.staging up -d db-staging redis-staging

# 4. Run Drizzle migrations (including 0040_proxy_attendance_review.sql) after pre-migration backup
bash DEPLOYMENT_PACKAGE/SCRIPTS/backup-staging-db.sh
env -u DATABASE_URL MIGRATE_TARGET=staging MIGRATE_HOST=127.0.0.1 DB_PORT=3307 npm run db:migrate:staging

# 5. Build and start full staging stack
docker compose -p kucet_cms_staging -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml --env-file .env.staging up -d --build

# 6. Execute staging health check, live TiDB/DB concurrency & Playwright E2E
bash DEPLOYMENT_PACKAGE/SCRIPTS/staging-health-check.sh
npx vitest run tests/unit/bonafide/bonafide-concurrency.test.js
PLAYWRIGHT_BASE_URL=http://127.0.0.1:8080 npx playwright test
```

---

## 8. Resource Estimates & Outstanding Owner Decisions

- **Estimated Host Footprint (co-located or dedicated staging VM):** `2 vCPU`, `4 GB RAM` (peak during `docker compose build`), `15 GB` disk (`/var/www/kucet-staging-storage`, Docker images, and staging backups).
- **Owner Decisions Needed:**
  1. Confirm hosting target (isolated staging VM vs loopback staging on VPS) -> **Resolved:** Self-hosted HP Pro Tower with isolated Docker MySQL 8.0 (`kucet_cms_staging`), dedicated Redis 7 (`redis-staging`), `/var/www/kucet-staging-storage`, and `/var/kucet-staging-db-backup`.
  2. Supply staging `.env.staging` secrets and decide whether to include an isolated TiDB Cloud Serverless staging branch (`ALLOW_STAGING_TIDB=true`) for actual TiDB Raft/MVCC concurrency verification.
  3. Provide dedicated staging Cloudinary folder/cloud credentials (or use `STORAGE_PROVIDER=local` exclusively in staging).

---

## 9. HP Pro Tower — MySQL Staging Readiness

### Readiness Summary by Classification

| Area | Classification | Evidence / Reason |
|---|---|---|
| HP Pro Tower SSH / Host Inspection | **BLOCKED** | `tailscale status` reported both workstation (`omarchy`) and HP host (`kucet-dev-hp-pro-tower-280-g9-pci-desktop-pc`) `offline`; `ssh -o ConnectTimeout=6 -o BatchMode=yes kucet-dev-hp-pro-tower-280-g9-pci-desktop-pc ...` timed out (`exit 255`). |
| HP Host CPU / RAM / Disk / Live Ports / Existing Containers | **NOT TESTED** | Unverified until Tailscale / SSH tunnel to HP Pro Tower is online. |
| Compose Stack (`DEPLOYMENT_PACKAGE/docker-compose.staging.yml`) | **VERIFIED** | `STAGING_ENV_FILE="$PWD/.env.staging.example" docker compose -p kucet_cms_staging -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml --env-file .env.staging.example config` resolved cleanly (`kucet_cms_staging`, `kucet_cms_staging_net`, `kucet_cms_staging_db_data`, `kucet_cms_staging_redis_data`, `127.0.0.1` ports `3100`/`3307`/`4100`/`6380`/`8080`). |
| Realtime Health Endpoint (`socket-server.js` <-> Compose/Scripts) | **VERIFIED** | `DEPLOYMENT_PACKAGE/CONFIGS/socket-server.js` serves `/health` on port `4000`, matching Compose healthcheck (`http://127.0.0.1:4000/health`) and `staging-health-check.sh` (`http://127.0.0.1:4100/health`). |
| Migration Target Isolation (`src/db/migrate-config.js`) | **VERIFIED** | Tested offline in isolated temp dir with `.env.staging`: `loadMigrationEnv({ migrateTarget: 'staging' })` + `resolveMigrationConfig` + `assertMigrationTarget` resolved `kucet_cms_staging` on `127.0.0.1:3307`, never `college_db` or `kucet_cms`. |
| Staging Storage & Symlink Guardrails (`setup-staging.sh`) | **VERIFIED** | Syntax OK (`bash -n`); `--dry-run`, non-`kucet_cms_staging` refusal (`exit 2`), and symlink refusal (`-L` / `readlink -f`, `exit 2`) verified without modifying host directories. |
| Staging Backup Automation (`backup-staging-db.sh`) | **VERIFIED** | Syntax OK (`bash -n`); `--dry-run`, `kucet_cms` refusal (`exit 2`), `/var/kucet-db-backup` refusal (`exit 2`), and symlink refusal (`exit 2`) verified; passes credentials via `stdin` `mktemp` `--defaults-extra-file` (`0600`). |
| Live Staging Provisioning, Migration `0040`, Redis Failover, Playwright E2E | **NOT TESTED** | Intentionally deferred; no live containers, directories, backups, or databases created on HP Pro Tower or locally. |

### Remaining Prerequisites Before Live Provisioning on HP Pro Tower

1. Bring Tailscale online on both workstation and HP Pro Tower (`kucet-dev-hp-pro-tower-280-g9-pci-desktop-pc`) and collect read-only host baseline (`uname -a`, `lscpu`, `free -h`, `df -h`, `docker ps`, `ss -tlnp`).
2. Confirm HP Pro Tower does not already bind `127.0.0.1:8080`, `3100`, `4100`, `3307`, or `6380`, and confirm zero path conflicts for `/var/www/kucet-staging-storage` and `/var/kucet-staging-db-backup`.
3. Provision `.env.staging` on the HP Pro Tower (`chmod 600`) with freshly generated staging-only credentials (`openssl rand -hex 32` for secrets and `openssl rand -base64 24` for DB passwords).

### Exact Authorized Provisioning Sequence (Run Only After HP Host Inspection & Authorization)

```bash
# Step 1: Prepare isolated .env.staging (replace all placeholders on HP host)
cp .env.staging.example .env.staging && chmod 600 .env.staging

# Step 2: Validate and initialize isolated staging directories (UID 1001, zero production overlap)
bash DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh --dry-run
bash DEPLOYMENT_PACKAGE/SCRIPTS/setup-staging.sh --confirm

# Step 3: Start only isolated staging MySQL 8.0 and Redis 7 containers first
docker compose -p kucet_cms_staging -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml --env-file .env.staging up -d db-staging redis-staging

# Step 4: Take pre-migration baseline backup & apply Drizzle migrations (including 0040)
bash DEPLOYMENT_PACKAGE/SCRIPTS/backup-staging-db.sh
env -u DATABASE_URL MIGRATE_TARGET=staging MIGRATE_HOST=127.0.0.1 DB_PORT=3307 npm run db:migrate:staging

# Step 5: Build & boot full staging stack and run isolated health check
docker compose -p kucet_cms_staging -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml --env-file .env.staging up -d --build
bash DEPLOYMENT_PACKAGE/SCRIPTS/staging-health-check.sh
```
