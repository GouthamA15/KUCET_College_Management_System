# KUCET CMS — Phase II: Comprehensive Project Reconnaissance & Architectural Audit Report

**Document Version:** 1.0.0  
**Date:** November 28, 2026  
**Auditor / Roles:** Senior Software Architect, Application Security Engineer, DevSecOps Engineer, Database Engineer & QA Lead  
**Repository:** `https://github.com/GouthamA15/KUCET_College_Management_System`  
**Current Branch:** `testvanilla` (`HEAD -> testvanilla, origin/testvanilla` @ commit `4bf6fc09`)  
**Main Branch:** `main` (`origin/main` @ commit `c4777792`)

---

## 1. Executive Summary & Verification of Clean Baseline

The recent student-data exposure incident remediation (Phase I) successfully rewrote Git history via `git-filter-repo` (purging `src/lib/data/reconciled-students-2026.json` and 9 other historical sensitive files, and sanitizing 15 test files across history). Furthermore, the two closed legacy Copilot branches (`copilot/fix-build-and-verify-job` and `copilot/fix-failing-github-actions-job`) were deleted from GitHub `origin`, ensuring that zero references to the pre-rewrite contaminated history remain.

A thorough local Git inspection confirms:
- **Working Tree:** Clean (`working tree clean`, zero uncommitted changes).
- **Tracked Files:** All 10 contaminated paths are completely absent from the working tree and from commit history.
- **Security Scanners:** `node scripts/security/scan-student-data.mjs --all` passes with 0 violations across 1,420 files. `gitleaks git --redact=100 --no-banner --config .gitleaks.toml .` reports 0 leaks across all 1,690 commits.
- **Drizzle Migrations:** `npm run db:check` passes with all 40 migrations matching `_journal.json` across 91 schema tables.

---

## 2. Current Architecture & Technology Ecosystem

- **Framework:** Next.js 16.4.5 (App Router, Turbopack, React 19 Compiler, Standalone output).
- **Language / Runtime:** Node.js 20 ESM, JavaScript / TypeScript.
- **Styling:** Tailwind CSS 4.
- **Database Layer:** TiDB Cloud / MySQL 8.0 with Drizzle ORM (`0.45.1`), `mysql2`, connection pooling with SSL/TLS encryption.
- **Cache & Real-time:** Redis (Upstash REST & `ioredis`), Socket.IO standalone server (`kucet-cms-realtime` on port 4000), optional Supabase Realtime fallback.
- **Storage Strategy:** Strategy pattern via `StorageProvider` interface supporting Local disk (`/var/www/kucet-storage`), Cloudinary CDN, and S3/R2 with asset authorization gateways (`/api/assets/view/*`).
- **Security & Logging:** Structured JSON logging via Pino (`@/lib/logger`), jose JWTs, bcrypt password hashing, AES-256-CBC field encryption (`@/lib/encryption`).

---

## 3. Comprehensive Analysis of the 10 Target Issues

### Issue 1: Asset Authorization — Enforce Resource Ownership & Role-Based Access
- **Target File:** `src/lib/asset-auth.js` (`canUserAccessAsset`)
- **Current Behavior:** Lines 167–177 permit any user with role `scholarship`, `admission`, `faculty`, `staff`, `is_hod`, or `staffId` to access all operational media (all student profile photos, signatures, admission drafts, payment proofs, bug reports, and staff signatures) across the entire institution, except `internships/` and `backups/`.
- **Root Cause:** Overly permissive blanket `return true;` for all staff roles without checking departmental boundary, role category, or resource ownership.
- **Proposed Correction:**
  - Categorize asset paths (`students/pfp/`, `students/signatures/`, `staff/pfp/`, `staff/signatures/`, `certificates/payments/`, `admission_drafts/`, `bug_reports/`, `internships/`, `institution/`).
  - Strict ownership for students: can only access their own profile picture, signature, submitted admission draft, submitted certificate payment screenshot, or their own internship document.
  - Role-scoped staff access:
    - `admission` clerks can access admission drafts, student profile pictures, and admission-related documents.
    - `scholarship` / `finance` clerks can access payment screenshots and fee receipts, but not arbitrary staff signatures or unrelated student documents.
    - `faculty` / `hod` can access student profile photos in their assigned department/classes for attendance and ID verification, but cannot access payment proofs or student private signatures unless authorized.
    - Path traversal guards: enforce strict regex normalization against URL-encoded `%2e%2e`, double slashes, and null bytes; fail closed for unrecognized paths.

### Issue 2: Public Student Verification Endpoint — Information Disclosure Minimization
- **Target File:** `src/app/api/public/student/[rollno]/route.js`
- **Current Behavior:** Returns unauthenticated callers the student's full name, father's name, branch name, academic year, admission year, and masked mobile number. Response sets `Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800`.
- **Root Cause:** Developed as an open directory lookup rather than a zero-trust credential verification check.
- **Proposed Correction:**
  - Strip father's name and masked mobile number completely from the public unauthenticated payload.
  - Return minimal status payload: `{ verified: true, roll_no: cleanRoll, branch: branchCode, academic_status: 'ACTIVE', institution: 'Kakatiya University College of Engineering & Technology' }`.
  - Replace public caching headers with strict `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` and `Pragma: no-cache` to prevent proxy/CDN caching of student records.
  - Add rate limiting (10 requests per minute per IP via `checkRateLimit`) with uniform generic 404 error responses to mitigate enumeration.

### Issue 3: Rate Limiter — Eliminate Unsafe Fail-Open Behavior
- **Target File:** `src/lib/rate-limit.js` (`checkRateLimit`)
- **Current Behavior:** In line 100, when Redis fails and the MySQL fallback throws an error, it returns `{ success: true, remaining: 1 }`, effectively allowing unlimited requests during infrastructure degradation.
- **Root Cause:** Naive "fail-open" default implemented to prevent locking out users during local DB connection issues.
- **Proposed Correction:**
  - Implement a bounded local in-memory sliding-window/token-bucket fallback (LRU map with 5,000 maximum keys and strict TTL expiration).
  - If Redis fails, fall back to MySQL; if MySQL fails, use the bounded in-memory limiter.
  - If all limiters fail or for critical security endpoints (login, OTP, public verification), support a fail-closed option: `{ success: false, remaining: 0, error: 'SERVICE_UNAVAILABLE' }`.
  - Prevent unbounded memory growth and memory leak vulnerabilities.

### Issue 4: Authorization — Remove Stale JWT Role Privileges
- **Target File:** `src/lib/api-utils.js` (`wrapHandler` / `resolveAuthUser`)
- **Current Behavior:** In lines 399–401 and 445–466, if the database query to check active HOD assignment or coordinator assignment fails or throws an exception, the handler catches `_e` and falls back to `payload.is_first_year_coordinator` or `payload.is_internship_coordinator` from the JWT token claims.
- **Root Cause:** Silent catch block (`catch (_e) { if (!payload.is_first_year_coordinator) return null; }`) that trusts stale JWT claims when DB query fails.
- **Proposed Correction:**
  - Make database verification authoritative: if the database actively returns no active assignment for the staff account, immediately revoke elevated role privileges on the payload (`is_hod = false`, `is_first_year_coordinator = false`, `is_internship_coordinator = false`) and deny authorization.
  - If the database throws a connectivity error, fail closed (return HTTP 503 Service Unavailable or reject request) rather than trusting stale JWT claims.
  - Ensure inactive or suspended staff accounts (`account_status !== 'ACTIVE'`) are immediately denied access.

### Issue 5: Attendance Verification — Prevent Automatic False Absences
- **Target File:** `src/app/api/student/attendance/verify/route.js`
- **Current Behavior:** In lines 256–279, when a device hash match is detected between two students in the same session, a database transaction automatically marks **both** students as `ABSENT` in `student_attendance`.
- **Root Cause:** Conflating proxy suspicion telemetry with immediate punitive academic record mutation. Shared family devices, campus lab tablets, or browser fingerprint collisions result in irreversible false absences without faculty review.
- **Proposed Correction:**
  - Do NOT mutate existing attendance records to `ABSENT`.
  - Preserve the original student's valid attendance.
  - Reject the second attempting student's check-in with a flagged status: record an entry in `attendance_session_logs` with `status = 'SUSPICIOUS_PROXY'` or log the event in audit/audit-dispute workflows.
  - Emit the SSE alert to the faculty dashboard (`PROXY_ATTEMPTED`) so the faculty member in the classroom can review and make the final authoritative determination.

### Issue 6: Archive Service — Correct Distinct Student & Attendance Counts
- **Target File:** `src/services/archive/ArchiveService.js` (`getArchiveOverview`)
- **Current Behavior:**
  - Lines 35–38 calculate `archivedStudentsCount = Math.max(logicalCount, legacyCount)`.
  - Line 60 calculates `archivedAttendanceCount = logicalCount + legacyCount`.
- **Root Cause:**
  - `Math.max` assumes one set is a subset of the other, undercounting when logical and legacy tables hold disjoint archived students.
  - Adding attendance counts double-counts records that were duplicated between `student_attendance` (with `is_archived = true`) and `archive_student_attendance`.
- **Proposed Correction:**
  - For archived students: Compute distinct students across logical (`students.is_archived = true`) and legacy (`archive_students`) via SQL `UNION` on `roll_no`:
    `SELECT COUNT(DISTINCT roll_no) FROM (SELECT roll_no FROM students WHERE is_archived = 1 UNION SELECT roll_no FROM archive_students) AS u`.
  - For archived attendance: Deduplicate by unique attendance identity `(assignment_id, student_id, date, session)` across `student_attendance` and `archive_student_attendance`.

### Issue 7: Payment Fraud Detection — Fail Securely on Duplicate-Check Failures
- **Target File:** `src/services/finance/PaymentFraudService.js` (lines 379–403)
- **Current Behavior:** When querying UTR conflicts or screenshot hash conflicts in the database, errors are caught with `logger.warn({ dbErr }, '...')` and silently suppressed, allowing the fraud evaluation to proceed with `riskScore = 0` and potentially auto-approve fraudulent duplicate submissions.
- **Root Cause:** Silent error swallowing in security-critical duplicate checks.
- **Proposed Correction:**
  - If the database query for UTR or SHA-256 hash check fails, throw a controlled `FraudCheckDatabaseException` or return `{ error: 'DUPLICATE_CHECK_UNAVAILABLE', reviewRequired: true, riskScore: 100 }`.
  - For financial submissions, mark the payment as `PENDING_MANUAL_VERIFICATION` rather than auto-verifying, ensuring that payments cannot be approved when fraud detection systems are degraded.

### Issue 8: Content Security Policy & Time Machine Lockdown
- **Target Files:** `next.config.mjs` & `src/lib/clock.js`
- **Current Behavior:**
  - `next.config.mjs` sets CSP `script-src 'self' 'unsafe-eval' 'unsafe-inline' ...` and includes `localhost:4000` in `connect-src` even in production.
  - `src/lib/clock.js` enables time simulation if `ENABLE_TIME_MACHINE === 'true'` or `NEXT_PUBLIC_ENABLE_TIME_MACHINE === 'true'`, even in production environments.
- **Root Cause:** Development convenience overrides leaking into production headers and clock authority.
- **Proposed Correction:**
  - In `src/lib/clock.js`: In production (`process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_WORKING_ENV !== 'testing'`), unconditionally disable the time machine (`return false;`). Server wall-clock IST time is inviolable in production.
  - In `next.config.mjs`: Strict production CSP:
    - Remove `localhost:4000` and `ws://localhost:4000` from production `connect-src`.
    - Disallow `'unsafe-eval'` in production builds.
    - Keep required external CDN domains (`res.cloudinary.com`, Cloudflare web analytics, etc.) strictly allowlisted.

### Issue 9: Supabase Keep-Alive Workflow Safety
- **Target File:** `.github/workflows/supabase-keep-alive.yml`
- **Current Behavior:** Workflow fails with `curl: (3) URL rejected: No host part in the URL` when `secrets.SUPABASE_URL` is empty.
- **Root Cause:** The workflow runs on a daily cron without checking if the required repository secrets (`SUPABASE_URL`, `SUPABASE_ANON_KEY`) are configured.
- **Proposed Correction:**
  - Add a pre-check step in bash: if `SUPABASE_URL` or `SUPABASE_ANON_KEY` is missing/empty, log an informative notice and exit cleanly (`exit 0`), or skip execution safely.
  - Validate URL format before invoking `curl`, avoiding failed workflow noise while keeping the keep-alive capability functional when secrets are provided.

### Issue 10: Deployment Health Check & Automatic Rollback
- **Target File:** `.github/workflows/deploy.yml`
- **Current Behavior:** In lines 144–149, if the public Tailscale endpoint returns non-200, it only prints a warning (`echo "⚠️ Public Funnel returned HTTP $PUB_STATUS"`). Rollback is only triggered if `steps.deploy.outcome == 'failure'`. A deploy where `deploy.sh` exits 0 but the container crashes or fails health check remains live.
- **Root Cause:** Missing health gate check step that asserts HTTP 200 before concluding deployment success.
- **Proposed Correction:**
  - Make health check a required gate: poll `/api/health` with retry (up to 6 attempts over 60 seconds).
  - If health check fails to return HTTP 200, explicitly fail the step (`exit 1`).
  - Update rollback step condition to `if: failure() && (steps.deploy.outcome == 'failure' || steps.health_check.outcome == 'failure')`.
  - Include verification in rollback step: poll health check after rollback script completes to independently confirm the previous version is healthy.

---

## 4. Dependencies & Recommended Implementation Sequence

```mermaid
flowchart TD
    PhaseA["Phase A: Reconnaissance & Baseline Audit (Complete)"] --> PhaseB["Phase B: High-Risk Authorization (Issues 1, 2, 4)"]
    PhaseB --> PhaseC["Phase C: Critical Business Logic (Issues 3, 5, 7)"]
    PhaseC --> PhaseD["Phase D: Data Correctness (Issue 6)"]
    PhaseD --> PhaseE["Phase E: Production Hardening (Issue 8)"]
    PhaseE --> PhaseF["Phase F: Deployment Reliability (Issues 9, 10)"]
    PhaseF --> PhaseG["Phase G: Full Verification & Test Suite"]
```

1. **Step 1:** Author and commit `docs/security/PHASE_II_PROJECT_RECONNAISSANCE.md`.
2. **Step 2:** Remediate Issue 1 (`asset-auth.js`) and Issue 2 (`public/student/[rollno]/route.js`) with unit tests.
3. **Step 3:** Remediate Issue 3 (`rate-limit.js`) and Issue 4 (`api-utils.js`) with unit tests.
4. **Step 4:** Remediate Issue 5 (`attendance/verify/route.js`) and Issue 7 (`PaymentFraudService.js`) with unit tests.
5. **Step 5:** Remediate Issue 6 (`ArchiveService.js`), Issue 8 (`next.config.mjs` & `clock.js`) with unit tests.
6. **Step 6:** Remediate Issue 9 (`supabase-keep-alive.yml`) and Issue 10 (`deploy.yml`).
7. **Step 7:** Run full lint, migration check, unit test suite, and produce final documentation `docs/security/PHASE_II_SECURITY_REMEDIATION.md`.
