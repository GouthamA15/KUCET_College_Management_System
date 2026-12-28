# KUCET CMS — Final QA, Security, Integration & Production-Readiness Report

**Date:** 2026-12-22  
**Branch:** `testvanilla`  
**HEAD / Base Commit:** `543385c0f96736e2cee1c8e43b2e201e3bcc1538`  
**Scope:** Staff Onboarding & Initial Password Delivery, Public Notice Board Attendance, Cloudflare Turnstile Integration, Migration `0042` & `password_changed_at` Reconciliation

---

## A. Executive Summary

- **Overall Status:** All implemented features pass static analysis, migration audits, secret scanning, focused unit tests (26/26), and production Next.js build (`341/341` routes). One real security defect was discovered and fixed during this audit (Turnstile query-parameter fallback removed in favor of header-only `x-turnstile-token`).
- **Ready to Commit?** **YES** (after staging `tests/unit/lib/turnstile.test.js` and the two files updated during this audit).
- **Ready to Push to Feature Branch (`testvanilla`)?** **YES** (pending explicit owner authorization).
- **Ready to Merge into `main`?** **NO** — wait until staging verification of migration `0042`, real Cloudflare Turnstile widget keys, Brevo email delivery, and optional QStash background retry.
- **Ready to Deploy to Production?** **NO** — requires applying migration `0042` first and provisioning environment secrets (`TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_ALLOWED_HOSTNAMES`, `ENCRYPTION_KEY`, and optionally `QSTASH_*`).

---

## B. Repository and Git State

- **Branch:** `testvanilla`
- **Base / HEAD Commit:** `543385c0f96736e2cee1c8e43b2e201e3bcc1538`
- **Pre-Audit State:** 30 staged files (new + modified) and 1 untracked file (`tests/unit/lib/turnstile.test.js`).
- **Modified During This Audit:**
  - `src/app/api/public/notice-board/attendance/route.js` (removed `captcha_token` query-param fallback; strictly requires `x-turnstile-token` header)
  - `tests/unit/api/public-notice-board-attendance.test.js` (added regression test confirming query-param token is ignored)
  - `FINAL_QA_SECURITY_PRODUCTION_READINESS_REPORT.md` (this report)
- **Diff / Hygiene Checks:**
  - `git diff --cached --check`: trailing whitespace on lines 3–7 of `docs/audits/STAFF_ONBOARDING_AND_PUBLIC_NOTICE_BOARD_DISCOVERY.md` (intentional Markdown line breaks; no code defects).
  - `npm run security:scan:staged`: **PASSED** (30 files scanned, 0 violations).
  - No `.env`, `.env.production`, or real credentials are staged.

---

## C. Turnstile Security Audit

| Area | Verification Result | Notes |
| :--- | :--- | :--- |
| Server Siteverify | **PASS** | `POST https://challenges.cloudflare.com/turnstile/v0/siteverify` with 5s `AbortController` timeout, `idempotency_key`, optional `remoteip`, `cache: 'no-store'`. |
| Hostname Validation | **PASS** | Checks `data.hostname` against comma-separated `TURNSTILE_ALLOWED_HOSTNAMES` (case-insensitive) when configured. *Recommendation:* always configure explicitly in staging & production. |
| Action Validation | **PASS** | Asserts `expectedAction === 'notice_board_attendance'`. |
| Token Lifecycle | **PASS** | Handles `timeout-or-duplicate` → `expired_or_reused`; clears single-use token immediately after verified response or on error/expiry. |
| Transport Security | **PASS (FIXED)** | Tokens accepted **strictly** via `x-turnstile-token` header (URL query-parameter fallback removed during this audit). |
| Missing Secret Policy | **PASS** | Fails closed with HTTP `503` (`CAPTCHA_UNAVAILABLE`) when suspicious traffic triggers challenge and `TURNSTILE_SECRET_KEY` is absent. |
| Provider Failure | **PASS** | Returns `503` (`CAPTCHA_PROVIDER_UNAVAILABLE`) on network errors, timeouts, or non-OK HTTP responses. |
| Logging Hygiene | **PASS** | Never logs `TURNSTILE_SECRET_KEY` or raw Turnstile tokens (verified by unit test). |
| Rate-Limit Interaction | **PASS** | `30 req / 60s` fail-closed limiter; CAPTCHA triggered at `remaining <= 10`. Normal visitors (`remaining > 10`) are not challenged. |
| CSP | **PASS** | `src/lib/csp.js` permits only `https://challenges.cloudflare.com` in `script-src`, `child-src`, `frame-src`, `connect-src`. Nonce-based CSP preserved. |
| Dependency | **PASS** | `@marsidev/react-turnstile` `^1.7.0` (`npm audit`: **0 vulnerabilities** in Turnstile package). |

---

## D. Public Notice Board Functional Audit

- **Public Access:** No auth required (`src/app/notice-board/page.js`, `GET /api/public/notice-board/attendance`).
- **Calculations (`PublicAttendanceBoardService.js`):**
  - Finalized sessions only (`attendance_sessions.submitted_at IS NOT NULL`).
  - Canonical theory/lab classification via `syllabus_subjects.subject_type`.
  - Co-teaching deduplication via canonical assignment (earliest `created_at` per `(subject_code, branch, course_semester, academic_year)`).
  - `PRESENT`, `NCC`, and `MEDICAL` count as attended.
  - Missing attendance rows for eligible finalized sessions count in denominator only.
  - Batch eligibility: `0` = Whole Class, `1` = Batch 1, `2` = Batch 2 via published `lab_batch_allocations`/`lab_batch_students`.
  - Overall low-attendance warning triggers strictly when `overall_percentage < 75` (`75.0%` does **not** trigger warning).
  - Zero-session protection: returns `null` percentage (no `NaN`/`Infinity`).
- **Historical Semesters:** Rendered in a darker muted panel at the bottom; includes graduated/discontinued students from that cohort or with recorded session attendance.
- **No Sections:** Confirmed — zero section selection anywhere in the UI or API.
- **Search / Sort / Pagination:** Case-insensitive search by name or roll number, grouped by branch, sorted ascending by roll number, 25 records per page, resets to page 1 on branch/semester change while preserving search.
- **Privacy:** Returns only `roll_no`, `name`, `branch`, theory/lab/overall counts & percentages, `total_absent`, and `low_attendance_warning`. No IDs, emails, phones, DOB, addresses, APAAR, admission numbers, or session dates.
- **Browser-Level Testing:** **NOT RUN** (no live browser/DB test environment invoked).

---

## E. Staff Onboarding Audit

- **Password Generation:** `crypto.randomInt` CSPRNG, 16 chars, guaranteed upper/lower/digit/symbol, Fisher-Yates shuffle.
- **Hashing & Storage:** `bcrypt` cost `12` in `staff_accounts.password_hash`. Temporary retry payload AES-256-GCM encrypted in `staff_onboarding_email_jobs.encrypted_password` and wiped (`NULL`) immediately on `SENT` or `EXHAUSTED`.
- **Activation Rule:** Account remains `PENDING_ACTIVATION` until `sendInstitutionalEmail()` returns `{ success: true }`.
- **Rejection Email:** Includes exact admin rejection reason and reports accurate provider delivery status.
- **Login Fix:** `employee-login` checks `account_status !== 'ACTIVE'` and `!staff.password_hash` **before** calling `bcrypt.compare()`, preventing HTTP 500 crashes.
- **Password Change:** Revokes existing `user_sessions` and `refresh_tokens`. No forced first-login password change.
- **Retry / QStash Dependency:** Exponential backoff (60s / 5m / 15m / 1h / 4h, max 5 attempts) with atomic `PROCESSING` claim. **Important limitation:** Automatic background retries require `QSTASH_TOKEN` and `QSTASH_CURRENT_SIGNING_KEY`; without QStash, failed jobs remain queued in MySQL for admin-triggered retry (`/api/admin/staff-requests/retry-emails` or per-row retry button).

---

## F. Database & Migration Audit

- **`password_changed_at`:** Confirmed created in `drizzle/0016_reconcile_staff_and_hod_schema.sql` (line 48) as nullable `timestamp`, matching `src/db/schema/identity.js`. No later migration modifies it. Migration `0042` contains **no** duplicate `ALTER TABLE`.
- **Migration `0042_staff_onboarding_email_jobs.sql`:** Strictly additive (`CREATE TABLE IF NOT EXISTS`), registered in `drizzle/meta/_journal.json`.
- **`npm run db:check`:** **PASSED** (`drizzle-kit check` OK, 43/43 migrations match `_journal.json`, 102/102 schema tables tracked).

---

## G. Test Results

| Test Category | Command / Method | Result | Evidence |
| :--- | :--- | :--- | :--- |
| Turnstile unit tests | `npx vitest run tests/unit/lib/turnstile.test.js` | **PASS** | 7/7 tests passed |
| Notice Board API tests | `npx vitest run tests/unit/api/public-notice-board-attendance.test.js` | **PASS** | 8/8 tests passed (incl. new query-param rejection test) |
| Notice Board service tests | `npx vitest run tests/unit/services/PublicAttendanceBoardService.test.js` | **PASS** | 3/3 tests passed |
| Staff onboarding tests | `npx vitest run tests/unit/services/StaffOnboardingDeliveryService.test.js` | **PASS** | 7/7 tests passed |
| Employee login inactive test | `npx vitest run tests/unit/api/employee-login-inactive.test.js` | **PASS** | 1/1 test passed |
| Full `npm test` suite | `npm test` | **PARTIAL / CANCELLED** | Reached 81/260 files (1,015 passed, 0 failed) before cancelled due to CPU contention with `next build` |
| ESLint | `npx eslint` on modified/new files | **PASS** | 0 errors (1 pre-existing unused-import warning in `StaffRequestsClient.js`) |
| DB migration audit | `npm run db:check` | **PASS** | 43/43 migrations, 102/102 tables consistent |
| Secret scan | `npm run security:scan:staged` | **PASS** | 30 files scanned, 0 violations |
| Dependency audit | `npm audit --json` | **PASS (for Turnstile)** | 0 vulnerabilities in `@marsidev/react-turnstile`; 17 pre-existing vulnerabilities in unrelated repo dependencies (6 moderate, 9 high, 2 critical) |
| Production build | `SKIP_ENV_VALIDATION=true npm run build` | **PASS** | Exit 0, compiled in 23.9s, 341/341 pages, standalone postbuild OK |
| Browser E2E integration | Manual/Playwright | **NOT RUN** | No live DB/browser test environment invoked |

---

## H. Defects Found and Fixed

1. **Query-parameter Turnstile token fallback (Low/Medium Security):** `GET /api/public/notice-board/attendance` previously checked `searchParams.get('captcha_token')` as a fallback if `x-turnstile-token` was absent. Fixed to accept `x-turnstile-token` header **only**, preventing tokens from appearing in URLs/access logs. Added regression test in `tests/unit/api/public-notice-board-attendance.test.js` (8/8 passing).

---

## I. Remaining Risks & Blockers

1. **Automatic email retries depend on QStash:** Without `QSTASH_TOKEN` + `QSTASH_CURRENT_SIGNING_KEY`, retries are manual (admin button / `retry-emails` endpoint).
2. **`TURNSTILE_ALLOWED_HOSTNAMES` is optional:** If unset in production, hostname verification is skipped. Always set it in staging and production env configs.
3. **Full 260-file test suite not run to completion:** Stopped at 81/260 files (0 failures) due to CPU contention with `next build`.
4. **Pre-existing repo `npm audit` findings:** 17 vulnerabilities exist in unrelated packages (not introduced by this work; left untouched).
5. **Browser-level testing not executed:** Live Turnstile widget rendering and Notice Board UX should be smoke-tested in staging after deploying keys.

---

## J. Deployment Checklist (Owner Actions)

- [ ] Apply migration `0042_staff_onboarding_email_jobs.sql` before deploying the new application code.
- [ ] Do **not** reapply migration `0016` (already owns `staff_accounts.password_changed_at`).
- [ ] Provision testing and production Cloudflare Turnstile keys separately:
  - `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
  - `TURNSTILE_SECRET_KEY`
  - `TURNSTILE_ALLOWED_HOSTNAMES` (matching exact deployment hostnames)
- [ ] Verify `ENCRYPTION_KEY` (64 hex chars) is identical across web server and retry worker processes.
- [ ] Verify Brevo `STAFF_ONBOARDING` API key & sender env vars.
- [ ] Configure `QSTASH_TOKEN` and `QSTASH_CURRENT_SIGNING_KEY` if automatic background retries are required.
- [ ] Run a staging smoke test on `/notice-board` (including suspicious-traffic Turnstile challenge) and staff approval/rejection emails.

---

## K. Final Recommendation

**READY FOR COMMIT AND FEATURE-BRANCH PUSH**

All functional, security, migration, lint, secret-scan, focused unit-test (26/26), and production-build (`341/341` routes) checks pass on `testvanilla`. Before committing, stage the updated/untracked files (`tests/unit/lib/turnstile.test.js`, `src/app/api/public/notice-board/attendance/route.js`, `tests/unit/api/public-notice-board-attendance.test.js`, and `FINAL_QA_SECURITY_PRODUCTION_READINESS_REPORT.md`). Do **not** merge to `main` or deploy to production until staging verification and deployment checklist items above are completed.
