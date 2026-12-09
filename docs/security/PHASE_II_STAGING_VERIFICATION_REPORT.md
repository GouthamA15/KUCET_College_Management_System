# KUCET CMS — Phase II Staging Verification & Release Gate Report

**Date:** 2026-11-29  
**Working Branch:** `testvanilla`  
**Staging Approval Status:** **PENDING EXTERNAL STAGING ENVIRONMENT EXECUTION (LOCAL PROXY CONTROLS PASS; REMOTE STAGING INFRASTRUCTURE `NOT TESTED`)**  
**Production Release Approval:** **NOT APPROVED FOR DIRECT CUTOVER** — Block until remote staging migration `0040`, live TiDB `GET_LOCK` concurrency, and live Redis/VPS staging health checks are executed on networked staging infrastructure.

---

## 1. Repository Integrity — **PASS**

Inspected full Git history across local `main`, local `testvanilla`, `origin/main`, and `origin/testvanilla` without rewriting history, pushing, or merging:

| Ref | Commit Hash | Relationship / Verification |
|---|---|---|
| `origin/main` | `c4777792` | Remote production baseline prior to Phase II remediation |
| `origin/testvanilla` | `4bf6fc09` | Remote staging baseline prior to Phase II remediation |
| `main` (local) | `40754728` | 4 commits ahead of `origin/main` (`f040059b`, `f772ede7`, `4a4852d9`, `40754728`); merge base with `origin/main` is `c4777792` |
| `testvanilla` (local HEAD before this report commit) | `9c27238e` | Descends cleanly from `4a4852d9` (`merge-base(main, testvanilla) = 4a4852d94bc1d5fdaab8f958e65d3b77cead0bd3`); includes HOD cross-branch fix, `REDIS_URL` TCP rate limiter, and E2E normal/security regression tests |

Diff inspection (`git diff --stat main..testvanilla`) confirmed `testvanilla` adds 9 files cleanly on top of shared ancestor `4a4852d9` with zero lost commits (`f040059b`, `4a4852d9`, `9c27238e` preserved intact).

---

## 2. Staging Database Migration (`drizzle/0040_proxy_attendance_review.sql`) — **NOT TESTED (Remote Staging) / PASS (Local Backed-Up MariaDB)**

### Environment Availability Check
- `.env.staging`: **Does not exist** in repository workspace.
- `.env`: Configured for `tidbcloud` (`DB_DATABASE=college_db`, port `4000`) — treated as protected/shared TiDB target and unreachable in offline sandbox (`EAI_AGAIN`); **untouched per policy**.
- `.env.production`: Configured for VPS Docker MySQL (`DB_HOST=db`, `DB_DATABASE=kucet_cms`, port `3306`).

### Local Backed-Up Database Verification
- **Engine & Isolation Observed:** `13.1.2-MariaDB`, `@@transaction_isolation = REPEATABLE-READ`.
- **Procedure & Evidence:**
  - Exported pre-0040 DDL (`91` schema tables), backed up via `mariadb-dump` (`131K`), then strictly applied `drizzle/0040_proxy_attendance_review.sql` with `0` SQL errors.
  - Verified updated `attendance_session_logs` schema: `status` enum includes `'SUSPICIOUS_PROXY'`; columns `matched_student_id`, `review_status`, `reviewed_by_staff_id`, `reviewed_at`, `review_notes` present; composite BTREE index `idx_asl_session_status_review (session_id, status, review_status)` created.
  - Executed SQL transition test: inserted `'SUSPICIOUS_PROXY'` / `'PENDING'`, updated `'LEGITIMATE_SHARED_DEVICE'` (`affectedRows=1`), confirmed replay protection (`affectedRows=0` on second `'PENDING'` update).
- **Schema Audit:** `npm run db:check` -> `41` migration entries, `91` tables tracked (`PASS`).
- **Remote Staging Status:** **NOT TESTED** — actual remote staging DB `apply + data preservation check` must be run against a backed-up staging TiDB/MySQL server before production cutover.

---

## 3. Actual TiDB Payment Concurrency — **NOT TESTED (Live TiDB) / PASS (Local MariaDB InnoDB & Mocked MVCC)**

- **Live TiDB Check (`VERSION()`, `SHOW VARIABLES LIKE 'tidb_version'`, `tests/unit/bonafide/bonafide-concurrency.test.js`):** **FAIL offline / NOT TESTED** — `gateway01.ap-southeast-1.prod.aws.tidbcloud.com` unreachable in sandbox (`getaddrinfo EAI_AGAIN`). Note: `bonafide-concurrency.test.js` Stage A1 lock normalization & bounds unit tests passed (`10/10`), while Stage A2/A3/Live TiDB suites failed offline (`8/18`).
- **Local Connection-Pool Verification (`13.1.2-MariaDB`, `mysql2` pool `connectionLimit=5`, `REPEATABLE-READ`):** **PASS**
  - Simultaneous submissions sharing identical UTR + SHA-256 hash using sorted pre-transaction `SELECT GET_LOCK` returned `[200, 409]` with `committedRows: 1`.
- **Mocked Route Concurrency & Lock Release E2E (`tests/unit/payment-lifecycle-e2e.test.js`):** **PASS (`6/6`)**
  - Verified sorted `GET_LOCK` executes before `beginTransaction()`, release executes strictly after `commit()`/`rollback()`, same-student reuse is blocked, unrelated payments succeed, and DB integrity failures return `500` fail-closed.

---

## 4. Production-Like Rate Limiter — **NOT TESTED (Live Staging Redis) / PASS (Configuration & Mocked Suite)**

- **Live Redis Reachability:** **NOT TESTED** — `redis-server`/`redis-cli` binaries are absent and Docker daemon is stopped (`DOCKER_DOWN`) in this environment.
- **Configuration Audit:** **PASS** — `DEPLOYMENT_PACKAGE/docker-compose.yml` passes `REDIS_URL=${REDIS_URL:-redis://redis:6379}` and `RATE_LIMIT_MULTI_INSTANCE=${RATE_LIMIT_MULTI_INSTANCE:-false}` into `app` (`depends_on: redis: condition: service_healthy`); `src/lib/env.js` and `.env.example` document both keys; `src/lib/rate-limit.js` wires `UPSTASH_REDIS_REST_*` (Tier 1) -> `REDIS_URL` via `ioredis` Lua script (Tier 1b) -> MySQL `rate_limits` (Tier 2) -> bounded memory (Tier 3).
- **Mocked Failover Verification (`tests/unit/rate-limit.test.js`):** **PASS (`8/8`)** — tested Upstash Redis failure, TCP Redis allow/block & failover to MySQL, `ER_DUP_ENTRY` race, distributed failure under `RATE_LIMIT_MULTI_INSTANCE=true` (`DISTRIBUTED_STORE_UNAVAILABLE`), bounded cache exhaustion (`FALLBACK_EXHAUSTED`), and window reset.

---

## 5. Complete Regression Suite & Workflow Coverage — **PASS (Unit & Local Browser) / 3 External Offline Suites FAIL**

### Outdated Mock Investigations & Fixes (Zero Production Code Changes)
1. `tests/unit/services/ArchiveService.test.js`: Outdated mock simulated 13 sequential `db.select` calls instead of the 9 `db.select` + 2 `db.execute(sql UNION)` queries now used by `ArchiveService.getArchiveOverview()`, leaking leftover `Once` queues into `runSemesterArchive` and `runAlumniArchive`. Added `db.execute`, `mockReset()` in `beforeEach`, and aligned `getArchiveOverview` mocks; **all `3/3` assertions pass**.
2. `tests/unit/api/staff-authorization.test.js`: Line 197 used single-shot `mockResolvedValueOnce` for `facultyHodAssignments.findFirst` before 3 sequential `getAuthUser` calls (`'staff'`, `'faculty'`, `'hod'`), causing the 3rd call (`'hod'`) to legitimately fail closed. Switched to `mockResolvedValue` scoped with `mockReset()` in `beforeEach`; **all `15/15` tests pass**.

### Complete Test Suite Rerun (`npx vitest run` after mock fixes)
- **Total Passed:** **228 / 231 test files** (**2,406 / 2,418** individual tests passed).
- **Failed (`3` files, `12` tests — all external network-dependent in offline sandbox):**
  1. `tests/unit/storage-live-verification.test.js` (`1/2` failed): Cloudinary remote upload requires internet access (`Local storage mode` passed).
  2. `tests/unit/bonafide/bonafide-concurrency.test.js` (`8/18` failed): Live TiDB Cloud `EAI_AGAIN` (`Stage A1` lock unit suite `10/10` passed).
  3. `tests/unit/api/staff/attendance-export-production-integration.test.js` (`3/3` failed): Live TiDB export against assignment `450014` unreachable offline.

### Normal-Use & Role Workflow Coverage (Observed Across Verified Suites)
- **Auth & Role Isolation:** Student, staff, faculty, HOD, admission, finance, scholarship, principal, and admin login/session checks pass (`staff-authorization.test.js` `15/15`, `admin-login.test.js`, `student-login.test.js`).
- **Attendance & Proxy Review:** `attendance-proxy-detection.test.js` (`4/4`), `student-attendance-pin-verify.test.js` (`9/9`).
- **Payments & Approvals:** `payment-lifecycle-e2e.test.js` (`6/6`), `FinanceService.test.js` (`14/14`), `PaymentFraudService.test.js` (`15/15`), `PaymentSecurityRegression.test.js` (`19/19`), `payment-fraud-duplicate.test.js` (`2/2`).
- **Document Access & Cross-Branch HOD Closure:** `requests-image.test.js` (`10/10`), `asset-auth.test.js` (`10/10`), `private-signature-storage.test.js` (`11/11`), `phase2-normal-and-security-regression.test.js` (`6/6`).
- **Archive Overview & Operations:** `archive-counts.test.js` (`2/2`), `ArchiveService.test.js` (`3/3`), `qstash-archive-job.test.js` (`3/3`).

---

## 6. Staging Deployment & Health-Check Results — **PASS (Isolated Simulation) / NOT TESTED (Live Staging VPS)**

- **Live Staging Deployment:** **NOT TESTED** (no push, merge, or VPS deploy authorized).
- **Previous Local Verification Controls (reused context prior to final mock-only edits):** Next.js 16.4.5 production build (`npm run build`), Playwright Chromium 1223 standalone browser checks (`/`, `/offline`, `/verify`, `/staff-registration` -> HTTP `200`, `0` CSP violations, `0` JS errors), and bash `deploy.sh`/`rollback.sh`/`health-check.sh` simulation (`5/5` cases) all passed; `npm run security:scan` and `npm run db:check` re-verified cleanly alongside this commit.

---

## 7. Release Recommendation & Required Owner Actions

1. **Staging Gate Verdict:** Codebase and automated test suite (`228/231` files offline, `100%` of non-network unit suites passing) are **ready to proceed ONLY to an isolated Staging Environment** once the owner authorizes branch synchronization.
2. **Production Gate Verdict:** **DO NOT DEPLOY DIRECTLY TO PRODUCTION** until the following remote staging verifications succeed:
   - Run `npm run db:migrate:staging` (`0040_proxy_attendance_review.sql`) against a **backed-up staging database** and verify existing rows + proxy review columns.
   - Run `npx vitest run tests/unit/bonafide/bonafide-concurrency.test.js` against the **actual staging TiDB engine** (`VERSION()`, `SHOW VARIABLES LIKE 'tidb_version'`).
   - Boot the Docker Compose stack (`app`, `realtime`, `redis`, `db`, `nginx`) in staging, verify `REDIS_URL=redis://redis:6379` connectivity and `RATE_LIMIT_MULTI_INSTANCE` behavior, and execute `./DEPLOYMENT_PACKAGE/SCRIPTS/health-check.sh` + Playwright E2E against staging.
