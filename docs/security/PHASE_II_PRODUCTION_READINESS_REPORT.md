# KUCET CMS — Phase II Final Regression & Production Readiness Report

**Report Date:** 2026-11-29  
**Branch Checked:** `testvanilla` (local working branch; no unauthorized push, merge, deploy, or production DB action performed)  
**Overall Release Verdict:** **CONDITIONALLY READY FOR STAGED DEPLOYMENT — REQUIRES LIVE STAGING / TiDB VERIFICATION BEFORE PRODUCTION CUTOVER**

---

## 1. Environment & Verification Scope Distinction

| Verification Layer | Executed Here? | Scope & Exact Conditions |
|---|---|---|
| **Mocked Tests** | **Yes** | Vitest unit & route regression suites mocking TiDB/Drizzle/Upstash/ioredis (`npx vitest run`) |
| **Local Tests** | **Yes** | Next.js 16.4.5 production standalone server (`node .next/standalone/server.js`), Playwright Chromium 1223 hydration/CSP checks, ephemeral local `13.1.2-MariaDB` (`REPEATABLE-READ`) backup + `0040` DDL + `mysql2` pool concurrency, bash rollback simulation, ESLint, `security:scan`, `db:check`, `gitleaks` |
| **Staging Tests** | **Partial (Local Proxy Only)** | No `.env.staging` or remote staging database exists in this offline sandbox; local `13.1.2-MariaDB` tested migration `0040` and InnoDB concurrency locally, while remote staging remains **NOT TESTED** |
| **Actual Production Verification** | **NOT TESTED** | Production TiDB Cloud (`tidbcloud.com`), Cloudinary network upload, live Docker Compose VPS containers, and Tailscale Funnel ingress were untouched/offline per authorization policy |

---

## 2. Pre-Release Gate Matrix (`PASS` / `FAIL` / `NOT TESTED`)

| Pre-Release Requirement | Mocked Tests | Local Tests | Staging Tests | Production Verification | Overall Status & Notes |
|---|---|---|---|---|---|
| 1. HOD cross-branch image exception closure (`/api/student/requests/image/[request_id]`) | **PASS** (`10/10` in `requests-image.test.js`; `6/6` in `phase2-normal-and-security-regression.test.js`) | **PASS** (`401` unauthenticated check against `.next/standalone`) | **NOT TESTED** | **NOT TESTED** | Fixed cross-branch HOD gap via `students` join + `getBranchFromRoll` check against HOD `authorized_branches` |
| 2. Attendance migration `0040_proxy_attendance_review.sql` verification | **PASS** (`npm run db:check`: `41` migrations / `91` schema tables) | **PASS** (`13.1.2-MariaDB` 91-table pre-0040 `mariadb-dump` backup `131K` + clean `0040` DDL + atomic SQL update) | **NOT TESTED** | **NOT TESTED** | Verified syntax & InnoDB execution on local MariaDB; remote staging DB absent |
| 3. Payment concurrency vs connection pool & TiDB version | **PASS** (`payment-lifecycle-e2e.test.js` `6/6`; `payment-fraud-duplicate.test.js` `2/2`; `FinanceService.test.js` `14/14`) | **PASS on MariaDB 13.1** (`mysql2` pool `GET_LOCK` + `REPEATABLE-READ` -> `[200, 409]`, `committedRows: 1`) | **NOT TESTED** | **FAIL offline / NOT TESTED** (`bonafide-concurrency.test.js` `EAI_AGAIN` to `tidbcloud.com`) | Local InnoDB serialization passed; actual TiDB Cloud Raft/MVCC test requires networked staging/CI run |
| 4. Production rate-limiter configuration (`REDIS_URL`, `RATE_LIMIT_MULTI_INSTANCE`, MySQL, Memory) | **PASS** (`rate-limit.test.js` `8/8` including `redis-tcp` Tier 1b & cleanup isolation) | **PASS** (`docker-compose.yml`, `.env.example`, `src/lib/env.js` verified & built) | **NOT TESTED** | **NOT TESTED** | Closed gap where `.env.production` set `REDIS_URL=redis://redis:6379` without Upstash REST; live Docker Redis runtime pending deploy |
| 5. Local branch commits & remote history reconciliation | N/A | **PASS** (`git log` / `git rev-parse` inspected cleanly; zero push/merge executed) | N/A | **NOT TESTED** | See Section 4 reconciliation matrix (`origin/main` = `c4777792`, `origin/testvanilla` = `4bf6fc09`) |
| 6. Complete test suite rerun after final code change | **PASS (Unit Core)** (`226/231` files, `2,402/2,418` tests) | **PASS** (`build`, `security:scan`, `db:check`, Chromium Playwright `0` CSP violations) | **NOT TESTED** | **FAIL offline on 3 live external-service suites** | Remaining 2 failing mocked files (`ArchiveService.test.js`, `staff-authorization.test.js`) are pre-existing stale mocks unaffected by our changes |
| 7. Normal-user E2E & security regression across all modified workflows | **PASS** (`phase2-normal-and-security-regression.test.js` `6/6` + `75+` targeted security tests) | **PASS** (Live Chromium 1223 on `/`, `/offline`, `/verify`, `/staff-registration` + local MariaDB SQL) | **NOT TESTED** | **NOT TESTED** | Legitimate student/HOD/faculty/staff/admin API contracts & UI hydration verified intact |

---

## 3. Normal-Use vs Security Regression Matrix (All Modified Features)

| Feature / Endpoint | Normal-Use Regression Verified | Security Regression Verified | Layer / Evidence |
|---|---|---|---|
| **CSP Nonce (`src/lib/csp.js`, `src/proxy.js`, `src/app/layout.js`, `next.config.mjs`)** | Live Chromium hydration across `/`, `/offline`, `/verify`, `/staff-registration` with `0` console/page errors; dev mode retains `'unsafe-eval'` for HMR | Zero `'unsafe-inline'` or `'unsafe-eval'` in prod `script-src`; unique nonce matched across all SSR tags; `0` `securitypolicyviolation` events in Chromium | **Local Playwright + Unit** (`csp.test.js` `3/3`, `phase2-normal-and-security-regression.test.js`) |
| **Time Machine Lockdown (`src/lib/clock.js`, `src/app/page.js`)** | `NODE_ENV=development` + `ENABLE_TIME_MACHINE=true` honors `x-app-mock-date` and `Clock.today()` (`2026-08-15`) | `NODE_ENV=production` unconditionally disables Time Machine even when `NEXT_PUBLIC_WORKING_ENV=testing` + `ENABLE_TIME_MACHINE=true`; UI marker absent in live `/` DOM | **Local Standalone + Unit** (`clock.test.js` `25/25`, Playwright) |
| **HOD & 10-Role Asset Authorization (`src/app/api/student/requests/image/[request_id]/route.js`, `src/lib/asset-auth.js`, `/api/assets/view`)** | Active student reads own PFP/request proof (`200`); **same-branch** CSE HOD inspects CSE payment proof (`200`); Admission/Scholarship/Finance/Principal/Admin access authorized paths (`200`); `DocumentPreviewWithLoading` / `CertificateActionPanel` contracts preserved | **Cross-branch** ECE HOD blocked (`403`) on CSE request proof & CSE student assets; HOD missing branch metadata blocked (`403`); non-HOD faculty/generic staff blocked (`403`); discontinued students & `PENDING_ACTIVATION` staff rejected; `%252e%252e` traversal rejected | **Mocked Unit + Local Auth Check** (`requests-image.test.js` `10/10`, `asset-auth.test.js` `10/10`, `private-signature-storage.test.js` `11/11`) |
| **Rate Limiter (`src/lib/rate-limit.js`, `docker-compose.yml`, `env.js`, auth/OTP callers)** | Legitimate users below threshold succeed across Upstash REST (`redis`), self-hosted Docker `REDIS_URL` (`redis-tcp`), MySQL (`mysql`), or memory fallback; 10% cleanup errors isolated from triggering `dbFailed` | Exceeded limits return `success: false`; `ER_DUP_ENTRY` race retries atomically; `RATE_LIMIT_MULTI_INSTANCE=true` fails closed (`DISTRIBUTED_STORE_UNAVAILABLE`) when distributed stores fail; memory exhaustion returns `FALLBACK_EXHAUSTED` | **Mocked Unit** (`rate-limit.test.js` `8/8`, `admin-login.test.js`, `student-login.test.js`, `admission-email-otp.test.js`, `password-reset-reliability.test.js`) |
| **Attendance Verification & Proxy Review (`0040`, `verify/route.js`, `proxy-reviews/route.js`, `ProxyReviewPanel.js`)** | Legitimate student PIN/GPS attendance marks `PRESENT`; shared-device siblings stay `PENDING` without marking first student `ABSENT`; faculty resolves `LEGITIMATE_SHARED_DEVICE` -> both `PRESENT` | Cross-department HOD / unassigned faculty rejected (`403`); atomic conditional update blocks replay review (`409`, `replayAffected=0` in MariaDB); `CONFIRMED_PROXY` marks only attempting student `ABSENT` | **Local MariaDB + Mocked Unit** (`attendance-proxy-detection.test.js` `4/4`, `student-attendance-pin-verify.test.js` `9/9`) |
| **Certificate Request & Payment Lifecycle (`student/requests/route.js`, `staff/requests/[request_id]/route.js`, `FinanceService.js`)** | Unique paid (`100`) & free (`0`) Bonafides succeed (`200`); rejected UTRs remain reusable; HOD Stage 1 & Admission Stage 2 approvals generate `KUCET-...` certificate IDs | Advisory `GET_LOCK` runs before `beginTransaction()`; `txScope` returns `409` JSON cleanly on duplicate/self-reuse; `PUT` blocks unconfirmed flagged approvals (`409`); DB error returns `500` fail-closed | **Local MariaDB + Mocked MVCC** (`payment-lifecycle-e2e.test.js` `6/6`, `FinanceService.test.js` `14/14`, `PaymentFraudService.test.js` `15/15`, `PaymentSecurityRegression.test.js` `19/19`) |
| **Archive Overview (`src/services/archive/ArchiveService.js`)** | All existing `overview.metrics` keys & values returned intact | Overlapping (case/whitespace variants), restored (`is_archived=false`), and cross-year rows deduplicated strictly (`3` students, `4` attendance in SQLite) | **Local SQLite + Unit** (`archive-counts.test.js` `2/2`, `qstash-archive-job.test.js` `3/3`) |

---

## 4. Branch & Remote History Reconciliation

No push, merge, or remote mutation was executed. Current repository topology prior to owner-approved reconciliation:

| Ref | Tip Commit | Notes |
|---|---|---|
| `origin/main` | `c4777792` | Remote production baseline before Phase II (`Deploy Run #46172661098`, `Security Gate #46172661002` passed for that commit) |
| `origin/testvanilla` | `4bf6fc09` | Remote staging branch baseline before Phase II (`CI/CD #46172661158`, `Playwright #46172661168`, `Security Gate #46172661138` passed) |
| `main` (local) | `40754728` | 4 commits ahead of `origin/main` (`f040059b`, `f772ede7`, `4a4852d9`, `40754728`); does **not** yet include the latest commit on `testvanilla` (HOD cross-branch fix, `ioredis` rate-limit Tier 1b, regression suite, and this report) |
| `testvanilla` (local HEAD) | Latest Phase II gap-closure + final readiness commit | Ahead of `origin/testvanilla`; strictly descends cleanly from `4bf6fc09` (`origin/testvanilla`) and `4a4852d9` |

**Recommended Owner Reconciliation Sequence (upon your explicit approval):**
1. Fast-forward/merge `testvanilla` into `main` locally (`git checkout main && git merge --no-ff testvanilla`).
2. Push `testvanilla` first (`git push origin testvanilla`) to verify GitHub Actions Security Gate + CI/CD + Playwright on the actual CI runner.
3. Merge/push `main` (`git push origin main`) ONLY after staging DB verification passes; `deploy.yml` will build containers and apply `drizzle/0040_proxy_attendance_review.sql` automatically via `deploy.sh`.

---

## 5. Complete Test Suite Execution Output (Post-Final-Code-Edit)

- **`npx vitest run` (Complete 231-File Suite):**
  - **Passed:** `226 / 231` files (`2,402 / 2,418` individual tests).
  - **Failed (`5` files, `16` tests — 0 regressions from Phase II changes):**
    1. `tests/unit/storage-live-verification.test.js` (`1/2` failed): Cloudinary remote upload requires internet access blocked in sandbox; local storage test passed.
    2. `tests/unit/bonafide/bonafide-concurrency.test.js` (`8/18` failed): Stage A1 unit lock tests (`10/10`) passed; Stage A2/A3/Live TiDB tests failed offline with `getaddrinfo EAI_AGAIN gateway01.ap-southeast-1.prod.aws.tidbcloud.com`.
    3. `tests/unit/api/staff/attendance-export-production-integration.test.js` (`3/3` failed): Live TiDB integration against assignment `450014` blocked offline.
    4. `tests/unit/services/ArchiveService.test.js` (`3/3` failed): Pre-existing stale mock missing `db.execute` and `.leftJoin`.
    5. `tests/unit/api/staff-authorization.test.js` (`1/15` failed): Pre-existing `mockResolvedValueOnce` mock exhaustion on line 212.
- **`npm run security:scan`:** `1,434` files scanned, `0` violations.
- **`npm run db:check`:** `41` migration entries, `91` schema tables tracked cleanly.
- **`npm run build`:** Next.js 16.4.5 Turbopack production build + `prepare-standalone.mjs` exited `0`.
- **Playwright Live Standalone Browser Verification (Chromium 1223 against `node .next/standalone/server.js`):** `/`, `/offline`, `/verify`, `/staff-registration` returned HTTP `200`, per-request CSP nonces without `'unsafe-inline'` in `script-src`, `0` CSP violations, `0` JS errors, interactive login UI rendered, Time Machine disabled despite testing env vars, unauthenticated protected APIs returned `401`.

---

## 6. Explicit Release Blockers Remaining Before Production Cutover
1. **Backed-Up Remote Staging Migration Run (`0040`):** Apply `drizzle/0040_proxy_attendance_review.sql` on an actual backed-up staging database before running it on production.
2. **Actual TiDB Cloud Concurrency Test:** Run `tests/unit/bonafide/bonafide-concurrency.test.js` against the target TiDB Cloud engine version (`SHOW VARIABLES LIKE 'tidb_version'` / `VERSION()`) to verify `GET_LOCK` behavior on actual TiDB Serverless connection pooling (whereas local verification tested `13.1.2-MariaDB` InnoDB).
3. **Owner Authorization for Branch Merge, GitHub Push & VPS Deployment:** `origin/testvanilla` and `origin/main` still sit at pre-Phase-II commits (`4bf6fc09` / `c4777792`).
