# KUCET CMS — Lab Batch Separation & Practical Attendance Regression Test Report

**Date:** 2026-12-17  
**Branch:** `testvanilla`  
**Baseline Commit:** `58ad2f8410e527e12f5357b6570f7d587a086fee`  
**Testing Scope:** Unit / Route Integration Suites (Vitest), Live TiDB Serverless Integration (`college_db`), ESLint, Security Scan, Drizzle Schema Audit, Next.js Build  

---

## 1. New Regression Test Suites Added

1. `tests/unit/academic/lab-batch-immutability-lifecycle.test.js` (**4 tests, stateful Drizzle + transaction simulator**)
   - **Assigned-Faculty Ownership (`403` vs `200`)**: Verifies unassigned faculty (`502`) and unassigned HOD (`999`) are rejected (`403 FORBIDDEN_ALLOCATION_OWNER`) on `POST /api/staff/hod/lab-batches`, while assigned practical faculty (`501`) succeeds.
   - **Draft Lifecycle & Idempotent Publish**: Verifies saving a draft keeps `status = 'DRAFT'`, editing before publish updates in place (`version = 1`), `PUT PUBLISH` transitions to `PUBLISHED`, and repeated `PUBLISH` returns `alreadyPublished: true` with strictly `1` `PUBLISHED` row.
   - **Active-Period Immutability (`409 ALLOCATION_LOCKED_FOR_PERIOD`)**: Verifies Batch 1 ↔ Batch 2 single moves, bulk swap attempts, range overwrites, and `PUT` publish against active scope all fail with HTTP `409` while preserving original `lab_batch_students` membership.
   - **Semester Boundary (`hasSemesterEnded` with `mysql2` `Date`) & Oversight**: Verifies replacement allocation into Sem 2 is blocked (`409 PRIOR_SEMESTER_STILL_ACTIVE`) while Sem 1 `end_date` is active, succeeds once Sem 1 `end_date` (as `new Date(2026, 11, 31)`) passes `Clock.now()`, keeps Sem 1 (`Batch 1`) and Sem 2 (`Batch 2`) isolated independently, and preserves HOD read-only `GET` oversight (`meta.is_read_only_oversight = true`, `can_manage_allocation = false`).

2. `tests/unit/api/staff/lab-batch-attendance-e2e-routes.test.js` (**10 route & service integration tests**)
   - **Fail-Closed Unconfigured Batching**: `GET /students` returns `meta.batch_configured = false`; `POST /attendance` and `POST /session` reject unconfigured Batch 1/2 requests (`409 BATCH_ALLOCATION_REQUIRED`).
   - **POST /attendance Membership & Provenance**: Rejects Batch 2 student (`403 BATCH_MEMBERSHIP_MISMATCH`) inside Batch 1 session; persists `batch_number = 1` and `allocation_id = 88` on valid Batch 1 submission.
   - **Status & Delete Isolation**: `GET /status` isolates by `batch` & `session_id`; `DELETE /attendance` rejects omitted `?batch=` (`400 BATCH_PARAM_REQUIRED`) and isolates deletion to Batch 2 only; `DELETE /session` scopes GPS session closure to canonical assignment + `batch=2`.
   - **Student GPS/PIN Verify Fail-Closed**: Rejects unallocated student (`allocation = []` -> `403 BATCH_NOT_ALLOCATED`), rejects Batch 1 student in Batch 2 session (`403 BATCH_MISMATCH`), and persists `session_id` on valid verification.
   - **Full History & CSV Export**: Keeps concurrent `(date, session)` Batch 1 & Batch 2 sessions distinct and renders `'-'` for ineligible batch cells with `100%` attendance.
   - **PDF Export**: Verifies `FullAttendanceExportPDF` receives `totalConducted: 1`, `totalPresent: 1`, `percentage: 100` for both Batch 1 and Batch 2 students without ineligible cross-batch penalties.
   - **Reuse Session Data**: Blocks Batch 1 -> Batch 2 cross-batch reuse (`400`), fails closed for unconfigured Batch 1 target (`409`), and filters destination roster strictly to Batch 1.
   - **Bulk-Sync Revalidation**: Rejects stale-period `allocation_id` without converting records to `batch_number = 0`.
   - **Streaks & IDB Draft Helpers**: Verifies SSR-safe IDB batch calls and batch-eligible streak counting.
   - **AttendanceCalculationService**: Verifies cohort attendance percentage combines eligible lab sessions cleanly (`83.3%` for 5/6 eligible sessions).

3. `tests/unit/api/timetable/lab-batch-supervision-and-visibility.test.js` (**5 tests**)
   - **Concurrent Same-Faculty Supervision**: Allows the same `faculty_id` and same `room_no` (`LAB-A`) to schedule Batch 1 & Batch 2 concurrently for the same `(ECE, Sem 1, 2026-27, ESC103L)`.
   - **Unrelated Conflict Preservation**: Rejects (`400 Faculty Conflict`) assigning the same faculty to another subject/class in the same period.
   - **Room Conflict Preservation**: Rejects (`400 Room Conflict`) booking the same room for a different subject in the same period.
   - **Separate Faculty Allowance**: Permits distinct faculty across Batch 1 & Batch 2.
   - **Student Timetable Compiled SQL Scope**: Verifies via Drizzle `MySqlDialect` that `GET /api/student/timetable` scopes `EXISTS (lab_batch_students JOIN lab_batch_allocations)` with `academic_year`, `branch`, `semester`, `subject_code`, and `status = 'PUBLISHED'`.

---

## 2. Targeted & Related Vitest Regression Run

Executed against final repository code (`task-786`):

```bash
npx vitest run \
  tests/unit/academic/lab-batch-allocation.test.js \
  tests/unit/academic/lab-batch-immutability-lifecycle.test.js \
  tests/unit/academic/kucet-roll-number-batch-audit.test.js \
  tests/unit/academic/student-batch-attendance-visibility.test.js \
  tests/unit/academic/subject-classification-evaluation.test.js \
  tests/unit/api/staff/lab-batch-attendance-e2e-routes.test.js \
  tests/unit/api/timetable/lab-batch-supervision-and-visibility.test.js \
  tests/unit/api/staff/timetable-section-free.test.js \
  tests/unit/api/student/timetable.test.js \
  tests/unit/api/staff/faculty-attendance-session.test.js \
  tests/unit/api/staff/faculty-attendance-session-pdf.test.js \
  tests/unit/api/staff/faculty-attendance-status-and-permissions.test.js \
  tests/unit/api/staff/faculty-attendance-offline-persistence.test.js \
  tests/unit/api/staff/faculty-attendance-topic.test.js \
  tests/unit/api/staff/faculty-attendance-reuse-api.test.js \
  tests/unit/api/staff/faculty-attendance-workflow-recovery.test.js \
  tests/unit/api/staff/attendance-history-mapping.test.js \
  tests/unit/api/staff/attendance-history-idor.test.js \
  tests/unit/api/staff/faculty-attendance-full-export.test.js \
  tests/unit/services/AttendanceService.test.js \
  tests/unit/workflows/academic-calendar-attendance.test.js \
  tests/unit/pdf/attendance-history-portrait-pdf.test.js \
  tests/unit/pdf/universal-a4-pdf-audit.test.js \
  tests/unit/pdf/full-attendance-export-pdf-render.test.js
```

| Suite Category | Result | Scope / Counts |
|---|---|---|
| **Targeted 24-file Lab Batch, Timetable, Attendance & PDF Suite** | **PASSED** | **24 / 24 files passed; 205 / 205 tests passed; 0 skipped; 0 failed** (`60.58s`) |
| **Live TiDB Integration Verification (`college_db`)** | **PASSED** | **6 / 6 live checks passed** (cohort Regular+Lateral, ownership 403, concurrent publish `FOR UPDATE` race, active-period 409 lock + real `Date` semester rollover, live `AttendanceCalculationService` & `UnifiedAttendanceRepository` streak dataset, and TiDB `ER_DUP_ENTRY` unique constraints; all synthetic test data cleaned back to baseline) |
| **Repository ESLint (`npm run lint`)** | **PASSED** | Exit code `0`: **0 errors, 220 warnings** (0 errors and 0 warnings across all edited lab-batch UI, context, API, service, PDF, and new test files; 2 pre-existing unused import warnings remain on `faculty/students/route.js`) |
| **Security Scan (`npm run security:scan`)** | **PASSED** | Re-verified after final edit (`Mode=all \| Files scanned=1499 \| Violations=0`) |
| **Schema & Migration Audit (`npm run db:check`)** | **PASSED** | `drizzle-kit check` passed; **42** migration entries matched; **101** schema tables tracked |
| **Next.js Production Build (`npm run build`)** | **PASSED** | Re-verified after final edit (`Compiled successfully`, all 338 routes compiled, `standalone` postbuild succeeded) |

---

## 3. Earlier Full-Suite Note & Unrun Browser E2E Status

- **Full 250-File `npm test` Run (Pre-final-fix baseline check)**: Ran earlier (`242 passed / 8 failed` out of 250 files, `2560 passed / 27 failed`). Five of those failed suites (`attendance-history-portrait-pdf`, `full-attendance-export-pdf-render`, `universal-a4-pdf-audit`, `attendance-history-mapping`, `faculty-attendance-full-export`) caught real regressions in `FullAttendanceExportPDF.js:437` and `.leftJoin(attendanceSessions)` mock compatibility, which were immediately fixed and re-verified **all passing (`24/24` files, `205/205` tests)** in `task-786`. The remaining **3** failures in the full offline sandbox run (`storage-live-verification.test.js`, `bonafide-concurrency.test.js`, `attendance-export-production-integration.test.js`) require live network/Cloudinary/TiDB DNS access blocked inside the sandbox (`getaddrinfo EAI_AGAIN`).
- **Playwright Browser E2E (`npx playwright test`)**: **NOT RUN** — `playwright.config.js` targets `http://localhost:3000` (`webServer: npm run dev`) against browser auth flows; API/service/component/DB paths were instead verified directly via Vitest route handlers, ESLint, Next.js production build, and live TiDB `college_db` execution.
