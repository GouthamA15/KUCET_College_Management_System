# Session 210 — Master Forensic Codebase, Architecture, Workflow & Production Audit

**Date:** August 31, 2026  
**Status:** Complete / Hardened  
**Test Suite:** 59 test files / 462 unit tests passing (100%)  
**Production Host:** kucet-dev-HP-Pro-Tower-280-G9-PCI-Desktop-PC (Ubuntu 24.04.1 LTS, Docker Compose, Tailscale Funnel)

---

## 1. Executive Summary

A full-system audit was conducted across all 59 architectural dimensions of the KUCET College Management System (CMS), covering:
1. Live Production Server State & Container Topology
2. Database Engine Compatibility (TiDB Cloud vs. MySQL 8.0)
3. 19-Version Schema & Migration Synchronization (0000_ to 0018_)
4. Candidate Rejection & Zero Data-Loss Invariant
5. Realtime Standalone Socket.IO & Redis Resilience
6. Edge Proxy (src/proxy.js) Silent Refresh & Multi-Cookie Array Buffering
7. React Context State Lifecycle & Memory Teardown Guards

---

## 2. Verified Production Infrastructure Topology

* **Physical Server:** Intel Core i5-12500, 16GB RAM (40% load), 238GB free NVMe storage.
* **Ingress:** Public Tailscale Funnel HTTPS (*.tailf6b4a7.ts.net) reverse-proxied to Nginx port 80.
* **Active Containers (6 of 6 Healthy):**
  - kucet-cms-app: Next.js 16 App Router on :3000
  - kucet-cms-realtime: Standalone Node Socket.IO Server on :4000
  - kucet-cms-proxy: Nginx Reverse Proxy & Static Caching on :80
  - kucet-cms-db: MySQL 8.0 on :3306
  - kucet-cms-redis: Redis 7-Alpine on :6379
  - kucet-cms-monitor: Uptime Kuma monitoring on :3001
* **Automated Backups:** 30+ compressed SQL dumps (.sql.gz) with SHA-256 sidecars verified on host at /home/kucet-dev/backups/.

---

## 3. Inviolable System Invariants Verified

1. **Zero Data Loss on Rejection:** Draft rejections update status = 'REJECTED', persist rejection_reason, rejected_by_staff_id, and rejected_at, log immutable entries in admission_status_history, preserve uploaded assets in storage, and allow 1-click restoration via /api/staff/admission/drafts/[id]/restore.
2. **Deterministic Roll Numbers:** Generated roll numbers conform to Kakatiya University rules (YY567TBBSS / YY567BBSSL), locking candidate rows during generation to prevent collision race conditions.
3. **Realtime Independence:** If Socket.IO or Redis is unavailable, 100% of HTTP operations succeed normally with database-first transactional commits and client-side HTTP polling fallback.

---

## 4. Applied Code Hardening & Remediation

| Subsystem | File Modified | Hardening Detail |
| :--- | :--- | :--- |
| **Deploy Pipeline** | DEPLOYMENT_PACKAGE/SCRIPTS/deploy.sh | Added post-pull chmod +x ""/*.sh so host cron backups never encounter permission issues. |
| **Realtime Gateway** | src/components/RealtimeListener.js | Dynamically detects admin, student, or staff role from active cookies during WebSocket token silent refresh. |
| **State Optimization** | src/context/ProfileActivityContext.js | Restricted useEffect dependencies strictly to [rollno], eliminating the 2x network refetch cascade. |
| **Query Safety** | src/app/api/staff/hod/syllabus/route.js | Replaced raw string interpolation sql.raw(groupIds.join(',')) with Drizzle's type-safe inArray(electiveGroupSubjects.group_id, groupIds). |
| **Navigation** | src/proxy.js | Directs unverified students directly to /student/settings/security (303), eliminating double-hop redirects. |
| **Memory Teardown** | src/context/AcademicsContext.js | Added explicit clearTimeout cleanup return to deferred cache hydration timer. |

---

## 5. Health Scorecard

* **Data Integrity:** 10.0 / 10.0
* **Security & RBAC:** 9.5 / 10.0
* **Availability & Ingress:** 9.5 / 10.0
* **Auth & Cookie Engine:** 9.5 / 10.0
* **Routing & Navigation:** 9.5 / 10.0
* **Realtime Architecture:** 9.5 / 10.0
* **Database & Migrations:** 9.5 / 10.0
* **Scalability & Query Performance:** 9.0 / 10.0
* **Overall Rating:** **9.5 / 10.0 (A+)**

---

## 6. Live Production Server Security, Application Log & Infrastructure Audit Addendum (December 14, 2026)

**Audit Timestamp:** `2026-12-14 00:23:46 IST` (`2026-12-13 18:53:46 UTC`)  
**Audit Mode:** Strictly Read-Only Live Inspection (zero modifications executed on production)  
**Target Host:** `kucet-dev-HP-Pro-Tower-280-G9-PCI-Desktop-PC` (Uptime: `26 days, 12:09`, Load: `0.68, 0.50, 0.42`)  
**Deployed Commit:** `eefc53670be4056a58a195e92dfb87bd4efacf7c` (`2026-12-10 01:20:42 +0530`, PR #138; dirty file: `M DEPLOYMENT_PACKAGE/SCRIPTS/nightly-cleanup.sh`)

### 6.1 Executive Summary

A read-only live audit of the KUCET production server, Docker stack, logs, environment permissions, database/Redis telemetry, and backup pipeline confirmed that core runtime services are currently online and responsive (`6/6` KUCET containers healthy with `0` restarts, external ingress healthy via both `https://kucet.tech` and Tailscale Funnel). However, **production readiness is NOT fully hardened** due to **1 Critical** and **4 High** active findings:

- **Critical:** Plaintext MySQL root credentials remain in `/home/kucet-dev/.bash_history`, and live `nightly-backup.sh` still passes `-p"$DB_PASS_VAL"` on the `docker exec ... mysqldump` command line.
- **High:** `/var/www/kucet-cms/.env.production` is mode `0664` (`-rw-rw-r--`) and all secrets are injected into `app`, `realtime`, and `db` containers; `GET /api/student/timetable` is actively crashing in production (`24` `[API_CRASH]` events since Dec 10) due to `user.id` (`undefined`) vs `user.student_id` JWT mismatch; `GET /api/events/config` silently returns HTTP `200` with `{ hasActiveEvents: false, activeCount: 0, configs: [] }` on Event DB failure; and nightly offsite backup sync (`offsite-backup.sh`) fails every night due to missing `/root/.config/rclone/rclone.conf`.

### 6.2 Phase 1 Snapshot — Live System & Service State

| Subsystem | Observed State (`2026-12-14 00:24 IST`) |
| :--- | :--- |
| **Compute & Memory** | 12th Gen Intel i5-12500 (12 threads, ~2.1% busy); RAM `7.4 GiB` (`2.6 GiB` used, `4.8 GiB` available); Swap `8.0 GiB` (`1.7 GiB` used, `6.3 GiB` free) |
| **Disk & Inodes** | `/dev/nvme0n1p2`: `58G / 468G` (`13%` used, `387G` free); Inodes `985,567 / 31,195,136` (`4%` used) |
| **KUCET Containers (6/6 Healthy)** | `kucet-cms-app` (Up 3d, `RestartCount=0`, `148.8 MiB`), `kucet-cms-realtime` (Up 3d, `RestartCount=0`, `23.89 MiB`), `kucet-cms-db` (Up 3w, `RestartCount=0`, `202.4 MiB`), `kucet-cms-redis` (Up 3w, `RestartCount=0`, `4.95 MiB`), `kucet-cms-proxy` (Up 3w, `RestartCount=0`, `20.9 MiB`), `kucet-cms-monitor` (Up 3w, `RestartCount=0`, `100.1 MiB`) |
| **Database (`mysql:8.0.46`)** | `kucet_cms` (94 tables, `7.17 MB`), `kucet_event` (9 tables, `0.44 MB`), `kucet_cms_test_0024` (76 tables, `4.47 MB`); `Threads_connected=11`, `Max_used_connections=13/151`, `latencyMs=2–4` |
| **Redis (`7.4.9`)** | `connected_clients=5`, `used_memory=1.19M`, `maxmemory=0B`, `rejected_connections=0`, `latencyMs=1–3` |
| **Realtime & Proxy** | `127.0.0.1:4000/health` HTTP `200` (`connectedSockets: 1`); `127.0.0.1:80/api/health` HTTP `200` (`0.011s`) |
| **External Ingress** | `https://kucet.tech/api/health` (Cloudflare Tunnel) HTTP `200`; `https://kucet-dev-hp-pro-tower-280-g9-pci-desktop-pc.tailf6b4a7.ts.net/` (Tailscale Funnel) HTTP `200` (`0.092s`) |

### 6.3 Consolidated Audit Findings Register

| ID | Category | Severity | Timestamp | Affected Service / File | Summary & Root Cause |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **KUCET-SEC-01** | Security | **Critical** | `2026-12-14 00:24 IST` (history pre-Dec 13; daily `02:00 IST`) | `kucet-cms-db`, `/home/kucet-dev/.bash_history`, `nightly-backup.sh` | Plaintext MySQL root `-p"[REDACTED]"` flags present on 12 lines of `.bash_history`; deployed `nightly-backup.sh:97` passes `-p"$DB_PASS_VAL"` on `docker exec ... mysqldump` CLI, exposing credentials in process args and `backup.log`. |
| **KUCET-SEC-02** | Security | **High** | `2026-12-14 00:24 IST` (`mtime 2026-10-28`) | `/var/www/kucet-cms/.env.production`, `docker-compose.yml` | `.env.production` has mode `0664` (`kucet-dev:users`, world-readable and group-writable); `env_file` injects all app/DB/API secrets into `app`, `realtime`, and `db` containers (`docker inspect` exposes `JWT_SECRET`, `ENCRYPTION_KEY`, `BREVO_API_KEY*`, `DB_ROOT_PASSWORD`, etc. across all three). |
| **KUCET-SEC-03** | Security | **Medium** | `2026-12-14 00:24 IST` | `ssh.service` (`/etc/ssh/sshd_config`) | `sshd` listens on `0.0.0.0:22` and `[::]:22` with `PasswordAuthentication` commented (defaults to `yes`) and empty `/etc/ssh/sshd_config.d/`. (`auth.log*` shows `0` failed passwords, `0` fail2ban bans; `192.168.0.1` connection-close probes on Dec 11). |
| **KUCET-SEC-04** | Security | **Low–Medium** | `2026-12-14 00:24 IST` | Host OS (`apt`), Production MySQL | `apt-check` reports `124` pending package updates (`0` standard security, `3` ESM); orphaned test schema `kucet_cms_test_0024` (`76` tables) resides on production MySQL. |
| **KUCET-APP-01** | Application | **High** | `2026-12-14 00:25 IST` (`eefc5367`) | `src/modules/events/services/EventConfigService.js`, `src/app/api/events/config/route.js` | `getAllEventConfigs()` catches DB errors and returns `[]`, causing `GET /api/events/config` to return HTTP `200` (`{ hasActiveEvents: false, activeCount: 0, configs: [] }`) during Event DB failures; `isEventEnabled()` and `hasAnyActiveEvents()` also swallow errors as `false`; `connection.js:51` still falls back to `127.0.0.1` if env vars are omitted. |
| **KUCET-APP-02** | Application | **High** | `2026-12-10` – `2026-12-13 16:53 UTC` | `src/app/api/student/timetable/route.js:49`, `src/lib/auth-utils.js:158` | `24` `[API_CRASH]` HTTP `500` errors in current `app` logs (`181` total 500s in Nginx logs, predominantly `/api/student/timetable`). Student JWT sets `student_id`, not `id`, causing `WHERE lbs.student_id = ${user.id}` to interpolate `undefined` into raw SQL and trigger a MySQL syntax error. |
| **KUCET-APP-03** | Application | **Low–Medium** | Post-Dec 10 (`time: 1796912649536`) | `src/lib/rate-limit.js`, `kucet-cms-redis` | 1 logged `[RATE_LIMIT_TCP_REDIS_FAILURE]` (`Stream isn't writeable and enableOfflineQueue options is false`); fell back gracefully to MySQL. |
| **KUCET-INF-01** | Infrastructure | **Medium** | Continuous (`26d` uptime) | `kucet-cms-db` (`docker-compose.yml:141`) | Unauthenticated `mysqladmin ping -h localhost` healthcheck every `10s` causes `227,105` `Aborted_connects` out of `227,390` total MySQL connections (`99.87%`), obscuring real auth/network aborts. |
| **KUCET-INF-02** | Infrastructure | **Low** | `2026-12-14 00:24 IST` | `/var/www/kucet-cms` | Uncommitted local modification (`M DEPLOYMENT_PACKAGE/SCRIPTS/nightly-cleanup.sh`, `76+ / 17-`) on production server will be overwritten on next `git reset --hard` deploy if not upstreamed. |
| **KUCET-AVL-01** | Availability | **Medium** | `2026-10-29` – `2026-11-17`; `2026-12-10 10:04:59–10:05:13 IST` | `deploy.sh`, `kucet-cms-app`, `kucet-cms-realtime`, `kucet-cms-proxy` | `deploy.sh` builds before swap, but `docker compose up -d --no-deps app realtime` stops single-instance containers during recreate/startup (~`4s` recreate + ~`10s` health warmup); Nginx logged `5` historical `502` errors (`Connection refused` / DNS `Server failure`) during prior swaps/restarts. |
| **KUCET-AVL-02** | Availability | **Medium** | `2026-12-14 00:25 IST` (`sw.js v8`) | `/var/www/kucet-cms/public/sw.js:159-175` | `doRestore()` calls `window.location.replace('/'); return;` before `window.location.reload()`, making `reload()` unreachable, and `checkNow()` unconditionally calls `window.location.replace('/')` even on `/api/health` failure. |
| **KUCET-SCL-01** | Scalability | **Medium** | `2026-12-14 00:24 IST` | `DEPLOYMENT_PACKAGE/docker-compose.yml` | All `6` KUCET containers run with `MemLimit=0`, `NanoCpus=0` (and Redis `maxmemory_human: 0B`) on a `7.4 GiB` host (`1.7 GiB` swap in use) shared with capped Minecraft containers (`576 MiB` total). Current KUCET footprint is `~501 MiB`, leaving headroom to enforce ~`4.12 GiB` combined limits (`db 1536m`, `app 1536m`, `monitor 384m`, `realtime 256m`, `redis 256m`, `proxy 256m`). |
| **KUCET-BKP-01** | Backups | **High** | Nightly `2026-11-29` – `2026-12-13 04:00 IST` | `offsite-backup.sh` (`/root/.config/rclone/rclone.conf`) | Offsite sync fails every night at `04:00 IST` (`Failed to create file system for "kucet-offsite:cms-backups": didn't find section in config file`), leaving zero offsite redundancy. |
| **KUCET-BKP-02** | Backups | **Medium** | `2026-12-14 00:25 IST` | `nightly-backup.sh`, `/var/kucet-db-backup`, `database_backup_logs` | Automated backups cover only `kucet_cms` (excluding `kucet_event`, 9 tables); `0` audited restore tests appear in `database_backup_logs` or `audit_logs`; `/var/kucet-db-backup` retains ~24 legacy `.sql.jpg` files (`~70 MB` of `83 MB`) untouched by `*.sql.gz` pruning. |

### 6.4 Historical Issues Verified Resolved & Unconfirmable Items

- **Resolved:** `EXPERIMENT_DB_HOST=db` is active in production (`kucet_event` initialized and serving live configs); `sw.js` excludes `/` and `/api/` and sets `redirect: 'follow'`; Docker healthcheck dial error (`only one connection allowed`) has zero occurrences; last 5 deployments (Nov–Dec 2026) succeeded in `77s–123s` with `23/23` `health-check.sh` checks passing.
- **Cannot Be Confirmed (Read-Only / Privilege Boundaries):** Exact UFW inbound rules (`sudo ufw status` requires password; `/etc/ufw/user*.rules` mode `0640 root:root`); `/home/deployer/.bash_history` and `/root/.bash_history` contents; root crontab definitions (`/var/spool/cron/crontabs/` unreadable); historical non-error SQL connections (`general_log=OFF`); and live browser offline-to-online SW recovery execution.

### 6.5 Evidence-Based Production Readiness Assessment

- **Current Verdict:** **CONDITIONALLY OPERATIONAL — REMEDIATION REQUIRED BEFORE FULL PRODUCTION SIGN-OFF.**
- Core runtime availability and local `kucet_cms` backup creation are healthy (`6/6` containers healthy, `0` restarts, external HTTP `200` across Cloudflare & Tailscale), **but** credential exposure (`KUCET-SEC-01`, `KUCET-SEC-02`), active student timetable 500 crashes (`KUCET-APP-02`), silent Event DB `200` masking (`KUCET-APP-01`), and broken offsite backup sync (`KUCET-BKP-01`) require explicit authorization and prioritized remediation.

### 6.6 Phase A: Local Code Remediation, Engineering Design Review & Verification (December 14, 2026)

> **Execution Boundary:** All remediations below were implemented and verified strictly in the local development workspace (`CMS/`). **Zero** production files, `.env.production` secrets, containers, firewall rules, SSH configs, or production database records were modified. Production verification remains pending post-deployment approval.

#### 6.6.1 Finding-by-Finding Remediation Matrix

| ID | Original Defect & Root Cause | Files Changed | Before → After Behavior | API / DB / Security Impact | Local Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **KUCET-APP-02** | `GET /api/student/timetable` interpolated `user.id` (`undefined`) into Drizzle `sql` because student JWTs sign `student_id` (`auth-utils.js:158`). | `src/app/api/student/timetable/route.js`, `src/lib/api-utils.js`, `tests/unit/api/student/timetable.test.js` | **Before:** `WHERE lbs.student_id = ` syntax crash (`500`). **After:** `getAuthUser` normalizes `payload.student_id -> payload.id` (positive safe int only, never sets `staffId` on student JWTs); `timetable` route rejects conflicting/malformed ID claims with `401`, validates positive safe ints, and rejects ambiguous/mismatched `roll_no` fallback rows (`401`/`403`). | **API:** Restores HTTP `200` on `/api/student/timetable`; prevents malformed SQL (`401`/`403` on invalid identity). **DB:** Eliminates SQL syntax errors. **Security:** Fail-closed identity resolution. | **Local Fixed & Tested** |
| **KUCET-APP-01** | `EventConfigService.getAllEventConfigs()` swallowed DB errors and returned `[]`, causing `GET /api/events/config` to return HTTP `200` empty state. | `src/modules/events/services/EventConfigService.js`, `src/app/api/events/config/route.js`, `src/modules/events/db/connection.js`, `src/hooks/useEventsStatus.js`, `AdminEventControl.js`, `TournamentLobby.js`, `ChessGameView.js`, `tests/unit/events/*.test.js` | **Before:** Event DB failure returned HTTP `200` `{ hasActiveEvents: false, activeCount: 0, configs: [] }`; UI set `503` error JSON into `config`. **After:** `getAllEventConfigs()` validates array shape, parses `rules_json` safely, and rethrows (`status: 503`, `EVENT_DB_*`); `GET /api/events/config` returns HTTP `503` `{ error, code, details: { degraded: true } }`; `useEventsStatus` exposes `degraded` without caching `503`; UI components gate `setConfig` on `res.ok`. | **API:** Monitoring/clients observe HTTP `503` + `degraded: true` on outages. **DB:** Zero schema change. **Security:** No SQL/credential/stack leakage. | **Local Fixed & Tested** |
| **KUCET-AVL-02** | `public/sw.js` (`v8`) `doRestore()` called `window.location.replace('/'); return;` before unreachable `reload()`, and `checkNow()` ran `replace('/')` even on `/api/health` failure. | `public/sw.js`, `src/app/offline/OfflineClient.js`, `tests/unit/pwa/service-worker-recovery.test.js`, `tests/unit/pwa/pwa-resilience.test.js`, `tests/sw-recovery.spec.js` | **Before:** `reload()` unreachable; offline retry clicks looped `replace('/')`; `activate` deleted all non-current caches indiscriminately; `OfflineClient` discarded sub-routes. **After:** `CACHE_VERSION = 'v9'`; `activate` deletes only `kucet-cms-*` stale caches; `doRestore()` guards concurrent restores, clears poll timer, and preserves original route via `reload()` (using `replace('/')` only from `/offline`); `checkNow()` updates `#status-text` without navigating when offline; `fallbackHtml` sets `Cache-Control: no-store`. `OfflineClient.js` adds `isRedirectingRef` and route preservation. | **API/DB:** None. **Security:** Prevents cached reconnect HTML (`no-store`) and preserves non-KUCET caches. | **Local Fixed & Tested (incl. Playwright Chromium)** |
| **KUCET-SEC-01** | Live `nightly-backup.sh` passed `-p"$DB_PASS_VAL"` on `docker exec ... mysqldump` CLI; staged `exec mysqldump` bypassed `EXIT` trap leaving `/tmp/.my.backup.*` inside container; `.bash_history` retains plaintext `-p` lines on prod. | `DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh` *(mixed WIP)*, `tests/unit/scripts/backup-scripts.test.js` *(mixed WIP)* | **Before:** CLI `-p"$DB_PASS_VAL"` arg on `mysqldump` (and `exec` skipped container trap). **After:** Streams escaped `[client]` credentials via `0600` `--defaults-extra-file` over stdin (`docker exec -i` without `exec`, passing DB name via `$1`) or `0600` temp file (host CLI), scrubbed on `EXIT`/`INT`/`TERM`. | **Security:** Eliminates CLI password exposure and container `/tmp` credential leaks. **Remaining:** Prod secret rotation, `.bash_history` scrub, and separating mixed WIP before commit. | **Local Script Fixed / Mixed WIP Protected** |
| **KUCET-BKP-02** | Automated backup covered only `kucet_cms`, omitting `kucet_event`; `offsite-backup.sh` pruning could delete sole remote copy; `verify-restore-drill.mjs` lacked case-insensitive/TiDB refusal guards. | `DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh` *(mixed)*, `offsite-backup.sh` *(mixed)*, `verify-restore-drill.mjs` *(mixed)*, `DOCUMENTATION/database/backup-strategy.md` *(mixed)*, `tests/unit/scripts/backup-scripts.test.js` *(mixed)* | **Before:** Only `kucet_cms` backed up/synced; retention ran mid-cycle. **After:** `nightly-backup.sh` dumps both `kucet_cms` and `kucet_event`, runs retention **only after** both succeed (`grep -c . || true`), preserves newest per prefix; `offsite-backup.sh` syncs/checks both and excludes newest remote copy per prefix during pruning; `verify-restore-drill.mjs` blocks `kucet_cms`, `kucet_event`, `experiment_college_db`, `db`, `tidbcloud.com`, and `prod*` targets. | **DB:** Non-destructive `--single-transaction` dumps; **Security:** Offsite remains dependent on configuring encrypted `rclone` (`KUCET-BKP-01`). | **Local Scripts Fixed / Mixed WIP Protected** |
| **KUCET-INF-01** | Unauthenticated `mysqladmin ping -h localhost` healthcheck caused `227,105` `Aborted_connects` (`99.87%`) and did not verify target DB usability. | `DEPLOYMENT_PACKAGE/docker-compose.yml`, `docker-compose.staging.yml`, `health-check.sh`, `staging-health-check.sh`, `nightly-cleanup.sh`, `tests/unit/scripts/mysql-healthcheck.test.js` | **Before:** Unauthenticated `mysqladmin ping -h localhost`. **After:** Uses `MYSQL_PWD="${MYSQL_PASSWORD:-$MYSQL_ROOT_PASSWORD}" mysql -h 127.0.0.1 -u "${MYSQL_USER:-root}" -D "${MYSQL_DATABASE:-...}" -NBe "SELECT 1"` inside container shell. | **DB:** Proves authenticated MySQL readiness + target DB availability with `0` `Aborted_connects` and zero CLI `-p` args. | **Local Fixed & Tested** |

#### 6.6.2 Engineering Design Reviews (Before Implementation Approval)

1. **Blue-Green Deployment (`deploy.sh` + `nginx.conf`):**
   - **Technical Design:** Maintain two app slots (`app-blue:3000`, `app-green:3002`) and two realtime slots (`realtime-blue:4000`, `realtime-green:4002`) behind a dynamically included Nginx upstream file (`/etc/nginx/conf.d/upstream.inc`, mounted rw or switched via `docker exec kucet-cms-proxy nginx -s reload`). `deploy.sh` detects the active color, builds and starts the inactive slot, polls its `/api/health` and `/health` endpoints to HTTP `200`, atomically swaps the Nginx upstream include + `nginx -s reload`, drains for `10s`, and stops the old slot.
   - **Expected Benefits:** Eliminates the `5–15s` HTTP `502` window during container recreation (`KUCET-AVL-01`) and enables instant sub-second rollback by flipping the upstream include back to the still-warm previous slot.
   - **Failure Scenarios & Rollback:** If the new slot fails readiness, traffic never switches and the inactive slot is torn down (`0s` impact). If post-switch smoke tests fail, re-point `upstream.inc` to the prior slot (kept warm for 60s or until verified) and `nginx -s reload`.
   - **Resource Calculations:** During the ~60s overlap window, two `app` containers (`~150–300 MiB` each idle/warmup) + two `realtime` (`~25 MiB` each) coexist temporarily (`~350–650 MiB` overlap). With `4.8 GiB` RAM available on the `7.4 GiB` host, overlap fits comfortably **provided** Docker builds (`next build` peak heap) finish **before** starting the standby slot.
   - **Compatibility Risks:** Next.js Server Actions / chunk hashes across overlapping slots if a client loads HTML from blue and fetches chunks from green (mitigated by `NEXT_BUILD_ID` or shared static cache / fast reload, and KUCET uses zero Server Actions). Socket.IO clients briefly reconnect once when old realtime drains (handled by Socket.IO client backoff + Redis PubSub). Migrations must remain backward-compatible (expand-and-contract) with `N-1` code during the swap window.
   - **Testing Strategy:** Continuous 200ms `curl` + WebSocket probe across a staging (`docker-compose.staging.yml`) blue-green switch asserting zero non-200 HTTP responses.

2. **Docker Resource Limits (`docker-compose.yml`):**
   - **Technical Design & Measured Resource Calculations:** Host has `7.44 GiB` (`7,621.7 MiB`) physical RAM, `8.0 GiB` swap (`1.7 GiB` currently used), 12 CPU threads (`i5-12500`), and co-located capped Minecraft services (`256 + 256 + 64 = 576 MiB` limit, `1.2` CPUs). Measured KUCET baseline totals `~501 MiB` (`db: 202.4 MiB`, `app: 148.8 MiB`, `monitor: 100.1 MiB`, `realtime: 23.89 MiB`, `proxy: 20.9 MiB`, `redis: 4.95 MiB`). Proposed Compose v2 `mem_limit` / `mem_reservation` / `cpus`:
     - `db`: `mem_limit: 1536m`, `mem_reservation: 512m`, `cpus: "2.0"` (MySQL `innodb_buffer_pool_size` is `128 MiB`; allows temporary sort/join buffers and `mysqldump` overhead without OOM).
     - `app`: `mem_limit: 1536m`, `mem_reservation: 384m`, `cpus: "3.0"` (with `NODE_OPTIONS=--max-old-space-size=1024` so V8 GC triggers cleanly before container cgroup OOM during bulk PDF/Excel exports).
     - `monitor`: `mem_limit: 384m`, `mem_reservation: 128m`, `cpus: "0.5"`.
     - `realtime`: `mem_limit: 256m`, `mem_reservation: 64m`, `cpus: "1.0"`.
     - `redis`: `mem_limit: 256m`, `mem_reservation: 64m`, `cpus: "0.5"`.
     - `proxy`: `mem_limit: 256m`, `mem_reservation: 64m`, `cpus: "1.0"` (Microcache `STATIC` max_size is `256m` on `/tmp` + worker buffers).
     - **Sum:** Hard cap `4,224 MiB` (`4.12 GiB`) + Minecraft `576 MiB` = `4.70 GiB` max out of `7.44 GiB` physical RAM, leaving `~2.74 GiB` for Ubuntu OS, Docker daemon, page cache, and `next build`.
   - **Failure Scenarios & Rollback:** Setting `app` limit too low without `NODE_OPTIONS` could cause `SIGKILL` (exit 137) during 50-card PDF export. Rollback is immediate by removing `mem_limit`/`cpus` keys and running `docker compose up -d`.
   - **Compatibility Risks & Testing:** Standard Docker Compose `v2` non-Swarm `mem_limit`/`cpus` keys must be used (not Swarm-only `deploy.resources` unless running Swarm). Test via `docker stats` and `50`-card bulk PDF export + concurrent Excel export in staging.

3. **Redis Eviction Policy (`kucet-cms-redis`):**
   - **Codebase Verification & Technical Design:** Code audit (`src/lib/rate-limit.js`, `src/lib/cache.js`, `DEPLOYMENT_PACKAGE/CONFIGS/socket-server.js`, `src/lib/providers/realtime/RedisRealtimeProvider.js`) proves self-hosted Docker Redis (`REDIS_URL=redis://redis:6379`) is used **only** for:
     1. Security-critical rate limiting (`@kucet/ratelimit:<key>` with `PEXPIRE` TTLs via Lua `INCR`/`PEXPIRE` in `rate-limit.js:178-179`).
     2. Stateless Socket.IO Pub/Sub channels (`kucet:realtime:events`, `attendance-sync`), which store zero keys in RAM.
     *(Note: `src/lib/cache.js` `cacheAside` uses `UPSTASH_REDIS_REST_URL`, not `REDIS_URL`.)*
     Live Redis currently uses `1.19 MiB` (`peak 1.21 MiB`) with `maxmemory 0B` (`noeviction` default).
   - **Policy Recommendation (`volatile-ttl` vs `noeviction`, NEVER `allkeys-lru`):**
     - `allkeys-lru` is **unsafe** because an attacker flooding unauthenticated endpoints could evict active login/OTP lockout keys before TTL expiry.
     - Recommended: `--maxmemory 128mb --maxmemory-policy noeviction` (or `volatile-ttl` if rate-limit exhaustion should shed oldest-expiring keys rather than falling back to MySQL). With `noeviction` + `128mb` (100x current `1.21 MiB` peak), normal operation never hits the ceiling; if memory ever fills, `rate-limit.js:188-191` automatically catches the Redis `OOM` error and falls back cleanly to MySQL `rate_limits` (`failClosed: true` preserved on auth/OTP routes!).
   - **Failure Scenarios, Rollback & Testing:** If `--appendonly yes` AOF rewrite spikes memory or disk, `128mb` Redis data inside a `256m` container leaves `128m` COW fork headroom. Rollback by reverting `command: redis-server --appendonly yes`. Test via `redis-cli CONFIG GET maxmemory maxmemory-policy` and rate-limiter fallback unit tests.

#### 6.6.3 Local Verification & Baseline Reconciliation Summary (Phase A)

- **Targeted Regression Suite:** `11/11` test files, `119/119` tests passing (`timetable.test.js` 18/18, `service-worker-recovery.test.js` 2/2, `pwa-resilience.test.js` 9/9, `backup-scripts.test.js` 8/8, `event-api-routes.test.js` 19/19, `event-config-and-workflow.test.js` 14/14, `rate-limit.test.js` 9/9, `DatabaseBackupService.test.js` 24/24, `HealthService.backups.test.js` 5/5, `faculty-attendance-full-export.test.js` 7/7, `mysql-healthcheck.test.js` 5/5).
- **Playwright Browser Verification:** `tests/sw-recovery.spec.js` (`1/1` passing in headless Chromium — validates `v9` SW registration, `v8 -> v9` cache migration preserving unrelated caches, offline fallback, non-looping `Retry Now` on `503`, and automatic reload back to `/student/timetable` on `200`).
- **Complete Unit Suite (`npm test`):** `238/240` files (`2,502/2,504` tests) passing. The **2** failing tests were independently verified on a clean `HEAD` (`eefc5367`) worktree as pre-existing baseline failures unrelated to Phase A:
  1. `tests/unit/navigation/navigation-and-proxy.test.js:113` (`30000ms` timeout when local `:3000` `next-server` is running and test #7 omits a `global.fetch` mock for `proxy.js` silent refresh).
  2. `tests/unit/api/staff/attendance-export-production-integration.test.js:64` (stale filename assertion expecting pre-`052a6916` `attendance_register_*.pdf` instead of `overall_attendance_*.pdf`; both `overall` and `full` formats remain intact in `export/pdf/route.js` and `AttendanceHistoryViewer.js`).
- **Linting, Security & Syntax:** `npm run lint` (`0` errors), targeted ESLint on all modified/added JS files (`0` errors, `0` warnings), `npm run security:scan` (passed), `bash -n` on all `5` modified shell scripts (passed), and `docker compose config --quiet` on both prod and staging Compose files (passed).
- **Git Commit Scope Protection:** Pre-existing staged WIP (`31` files in `git diff --cached`) and the `5` mixed `MM`/`AM` files (`nightly-backup.sh`, `offsite-backup.sh`, `verify-restore-drill.mjs`, `backup-scripts.test.js`, `backup-strategy.md`) were intentionally preserved untouched in the index/working tree and excluded from the pure Phase A commit until cleanly separated.

### 6.7 Phase B: Backup WIP Separation Analysis, Test Reconciliation & Final Verification (December 14, 2026)

1. **Mixed Backup WIP Separability (`Section 5` Analysis):**
   - Independently audited the `5` mixed (`MM`/`AM`) backup files alongside the `31` pre-existing staged WIP entries in `.git/index`.
   - `scripts/deployment/verify-restore-drill.mjs` and `tests/unit/scripts/backup-scripts.test.js` are **`AM` (absent from `HEAD`)** and depend on staged `DatabaseBackupService.js` / `restore-target.js` WIP; `nightly-backup.sh`, `offsite-backup.sh`, and `DOCUMENTATION/database/backup-strategy.md` modify and interleave directly with staged PR hunks in `.git/index`.
   - Per WIP-preservation invariants, all `5` mixed files + `DatabaseBackupService.js` remain **uncommitted** locally (with staged hunks intact) until merged with the backup PR.
2. **Additional Local Hardening Applied in Mixed WIP Working Tree:**
   - [`DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/DEPLOYMENT_PACKAGE/SCRIPTS/nightly-backup.sh): Fixed partial-failure `.backup-status.json` tracking so a `kucet_event` dump failure records `databases.event.status = "FAILED"` (instead of stale `"SKIPPED"`), added backslash JSON escaping in `safe_err`, and switched container matching to literal `grep -qxF`.
   - [`DEPLOYMENT_PACKAGE/SCRIPTS/offsite-backup.sh`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/DEPLOYMENT_PACKAGE/SCRIPTS/offsite-backup.sh): Replaced `wc -l || echo 0` with `pipefail`-safe `grep -c . || true`, added `db_*.sql.gz` + `.sha256` patterns to `rclone check --one-way`, and added unexpected-exit `cleanup()` status reporting.
   - [`scripts/deployment/verify-restore-drill.mjs`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/scripts/deployment/verify-restore-drill.mjs): Moved `DatabaseBackupService` to dynamic `import()` inside `runDrill()` *after* production refusal checks (avoiding `@/` ESM resolution errors before refusal runs under plain `node`), and expanded case-insensitive refusal rules for `DB_HOST` (`db`, `db.*`, `*prod*`), `MYSQL_URL`, `DB_URL`, and `TIDB_HOST`.
   - [`tests/unit/scripts/backup-scripts.test.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/scripts/backup-scripts.test.js): Expanded from `8` to `10` tests covering partial DB failure status JSON, real `sh -c` `umask 077` (`0600`) option-file cleanup + escaping, and `verify-restore-drill.mjs` synthetic refusal assertions.
3. **Baseline Failure Reconciliation & Clean Phase B Fixes (Committed):**
   - [`tests/unit/navigation/navigation-and-proxy.test.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/navigation/navigation-and-proxy.test.js): Scoped `global.fetch` `401` mock into test #7 (`line 113`) so unmocked silent-refresh calls do not hang `30000ms` against external `:3000` processes.
   - [`tests/unit/api/staff/attendance-export-production-integration.test.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/api/staff/attendance-export-production-integration.test.js): Updated legacy `attendance_register_*` filename assertion to match commit `052a6916` (`overall_attendance_*` default) and added explicit `format=full` (`full_attendance_*`) test coverage.
   - **CI `node:sqlite` & MySQL Health-Check Verification:** Confirmed [`tests/unit/archive-counts.test.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/archive-counts.test.js) (`lines 176–183`) guards `import('node:sqlite')` in `try/catch`, remaining compatible with `.github/workflows/ci.yml` Node `20.x`; confirmed `MYSQL_PWD` in `docker-compose*.yml` is scoped strictly to the container `CMD-SHELL` `mysql` child process (`SELECT 1`) without persisting in container environment config.
   - **Complete Verification (240/240):** Full `npm test` achieved **240/240** files (**2,507/2,507** tests) passing, alongside Playwright `tests/sw-recovery.spec.js` (`1/1`), `npm run lint` (`0` errors), `npm run security:scan` (`0` violations), `bash -n`, and `docker compose config --quiet`.
