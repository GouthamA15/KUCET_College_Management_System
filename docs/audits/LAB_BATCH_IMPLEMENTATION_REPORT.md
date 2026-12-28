# KUCET CMS — Lab Batch Separation, Practical Timetable & Batch-Wise Attendance Implementation Report

**Date:** 2026-12-17  
**Repository:** `GouthamA15/KUCET_College_Management_System` (`/run/media/admino/New Volume/User/Desktop/CMS`)  
**Branch:** `testvanilla`  
**Audit Baseline Commit:** `58ad2f8410e527e12f5357b6570f7d587a086fee`  
**Testing Database Verified:** `college_db` (`8.0.11-TiDB-v8.5.3-serverless`)  
**Production Accessed:** **NO** (`kucet_cms`, `/var/www/kucet-cms`, and `/var/www/kucet-storage` untouched)  
**Database Migrations Executed:** **NONE** (100% zero-migration code implementation)

---

## 1. Executive Summary

This implementation completes practical/laboratory batch separation (`Batch 1` and `Batch 2`, preserving `Whole Class = 0`), enforces all confirmed institutional policies on `testvanilla`, and remediates all verified P0, P1, and P2 defects (`LB-001` through `LB-014`, `LB-016`, `LB-017`, `LB-018`) without introducing any unapproved database migrations or third-batch complexity (`LB-015` excluded per Policy 3.1).

During live integration verification against `college_db`, an additional production-only bug was uncovered in `hasSemesterEnded()` (`src/lib/academic-utils.js`): `mysql2` returns `DATE` columns as JavaScript `Date` objects rather than ISO strings, causing `String(rows[0].end_date).slice(0, 10)` to produce weekday prefixes (`"Mon Dec 31"`) that compared lexicographically greater than `"2026-12-17"`. This was fixed using `formatDate(rawEnd)` for `Date` instances and verified live against TiDB Serverless `college_db`. A second bug discovered during test verification (`DELETE /api/staff/faculty/attendance` referencing undefined `batch_number` inside duplicate dead code in `src/app/api/staff/faculty/attendance/route.js`) and a template bug in `FullAttendanceExportPDF.js` (`st` outside row scope on summary totals) were also resolved and verified.

---

## 2. Confirmed Institutional Policies Implemented

| Policy | Institutional Rule | Enforcement Mechanism Implemented |
|---|---|---|
| **3.1** | Strictly 2 batches (`1`, `2`) + Whole Class (`0`) | Preserved `batch_1_name`, `batch_2_name`, and `batch_number` (`0 \| 1 \| 2`) across schemas, Zod validators, UI, and services. No Batch 3+ added (`LB-015` skipped by policy). |
| **3.2** | Assigned faculty configures & publishes batches | `LabBatchAllocationService.isFacultyAssignedToPractical` enforces `faculty_subject_assignments` ownership on `saveAllocation`, `publishAllocation`, `POST /api/staff/hod/lab-batches`, and `PUT /api/staff/hod/lab-batches` (`403 FORBIDDEN_ALLOCATION_OWNER`). HOD/Principal/First-Year Coordinator/Admin retain read-only oversight (`GET`). |
| **3.3** | Active-period immutability once `PUBLISHED` | `db.transaction` + `.for('update')` row locking rejects mid-period Batch 1 ↔ Batch 2 edits, moves, splits, overwrites, or republishes with `HTTP 409 ALLOCATION_LOCKED_FOR_PERIOD`. Zero admin/super-admin override exists; stale `DRAFT` auto-publish bug eliminated; `publishAllocation` is idempotent on the active published row. |
| **3.4** | Fresh allocation only after semester ends | `hasSemesterEnded({ academicYear, semester })` checks `semesters.end_date < Clock.now()` and `archive_operations_log`, blocking premature next-term replacement (`409 PRIOR_SEMESTER_STILL_ACTIVE`) while permitting fresh new-period allocations once ended and keeping historical allocations/attendance intact. |
| **3.5** | Concurrent supervision by same faculty | `POST /api/staff/hod/timetable-instances/[id]/entries` permits the same `faculty_id` and `room_no` to supervise Batch 1 and Batch 2 of the exact same `(branch, semester, academic_year, subject_code)` in the same period, while preserving unrelated subject/class/Whole-Class/co-instructor (`timetable_slot_faculty`) conflict checks. |
| **3.6** | Co-teaching access with strict batch membership validation | Faculty teaching the same lab access Batch 1 & Batch 2 via canonical `targetAssignmentId`, while `POST /attendance`, `bulk-sync`, and `student/attendance/verify` reject cross-batch or unallocated students (`403` / `409`). |
| **3.7** | Fail-closed when unconfigured | `GET /students` returns `meta.batch_configured = false`; `POST /attendance`, `POST /session`, `reuse/session-data`, `bulk-sync`, and `student/verify` fail closed (`409 BATCH_ALLOCATION_REQUIRED` / `403 BATCH_NOT_ALLOCATED`); Desktop & Mobile attendance sheets display configuration banners linking to `/staff/faculty/lab-allocations`. |

---

## 3. Defect Remediation Ledger (`LB-001` – `LB-018`)

| Defect ID | Severity | Resolution Summary | Primary Modified Files |
|---|---|---|---|
| **LB-001** | **P0** | Fixed `cycleStudentStatus`, `confirmBulkAttendance`, `fetchAttendanceStatus`, `cacheKey` (`B{selectedBatch}`), `allocation_id`, and `useCallback`/`useEffect` `selectedBatch` dependencies. | `src/context/FacultyAttendanceContext.js`, `src/components/staff/faculty/AttendanceSheet.js` |
| **LB-002** | **P0** | Scoped `GET /api/staff/faculty/attendance/status` by `batch` (`batch_number`, `attendance_sessions.id`), returning batch-isolated `attendance`, `topic_covered`, and `verified_ids` using canonical `targetAssignmentId`. | `src/app/api/staff/faculty/attendance/status/route.js` |
| **LB-003** | **P0** | Required explicit `batch` param (`0\|1\|2`, `400 BATCH_PARAM_REQUIRED`) on `DELETE /api/staff/faculty/attendance` and scoped deletion + `submitted_at = null` reset to the target session ID/batch only. | `src/app/api/staff/faculty/attendance/route.js` |
| **LB-004** | **P0** | Added Desktop-parity Lab Batch selector (`Whole Class`, `Batch 1`, `Batch 2`), unconfigured-batch warning banner, sticky mobile save bar, and batch-scoped topic/reuse/offline widgets to mobile UI. | `src/components/staff/faculty/MobileAttendanceSheet.js` |
| **LB-005** | **P0** | Updated CSV/PDF exports to enrich attendance records from `sessionRows`, key columns by `sid_{session_id}` / `{date}__{session}__B{batch}`, render `'-'` / `null` for ineligible students, calculate per-student `totalConducted`, support `?batch=`, and resolved `st` summary-row `ReferenceError`. | `src/app/api/staff/faculty/attendance/export/csv/route.js`, `export/pdf/route.js`, `session/pdf/route.js`, `src/pdf/templates/FullAttendanceExportPDF.js`, `FullAttendanceSessionPDF.js` |
| **LB-006** | **P0** | Hardened `POST /api/student/attendance/verify` to fail closed (`403 BATCH_NOT_ALLOCATED`, `403 BATCH_MISMATCH`), require `PUBLISHED` allocation matching `session.allocation_id`, and persist `session_id`. | `src/app/api/student/attendance/verify/route.js` |
| **LB-007** | **P1** | Enforced server-side `PUBLISHED` `lab_batch_students` roster validation (`403 BATCH_MEMBERSHIP_MISMATCH`), `allocation_id` validation (`409 ALLOCATION_MISMATCH`), and `attendance_sessions.allocation_id` persistence on `POST /attendance`. | `src/app/api/staff/faculty/attendance/route.js` |
| **LB-008** | **P1** | Keyed `full-history` submitted sessions by `session_id` / `(date, session, batch_number)` without dropping `batch_number` and updated `AttendanceHistoryViewer` to display batch pills & pass `&batch=` to PDF exports. | `src/app/api/staff/faculty/attendance/full-history/route.js`, `src/components/staff/faculty/AttendanceHistoryViewer.js` |
| **LB-009** | **P1** | Added strict `status = 'PUBLISHED'` (+ `version DESC` / `allocation_id`) filters across `AttendanceService`, `active-sessions`, `student/academic-info`, `student/timetable`, and `UnifiedAttendanceRepository`. | `src/services/academic/AttendanceService.js`, `src/app/api/student/attendance/active-sessions/route.js`, `src/app/api/student/academic-info/route.js` |
| **LB-010** | **P1** | Resolved canonical `targetAssignmentId` across `GET`/`POST`/`DELETE /api/staff/faculty/attendance/session`, required `PUBLISHED` allocation on `POST` when `batch_number > 0`, and scoped `DELETE` by `batch_number`. | `src/app/api/staff/faculty/attendance/session/route.js` |
| **LB-011** | **P1** | Propagated `batch_number` / `destination_batch` and `allocation_id` through `ReuseAttendanceModal`, `reuse/session-data`, `LectureTopicModal`, `session/topic`, `AttendanceService.updateLectureTopic`, `idb-attendance`, and `bulk-sync` with transactional revalidation. | `src/components/staff/faculty/ReuseAttendanceModal.js`, `LectureTopicModal.js`, `src/app/api/staff/faculty/attendance/reuse/session-data/route.js`, `session/topic/route.js`, `bulk-sync/route.js`, `src/services/attendance/AttendanceService.js`, `src/lib/idb-attendance.js` |
| **LB-012** | **P1** | Updated UI & PDF subject classification (`FacultyAttendanceContext`, `academics/page.js`, `SlotEditorModal`, `reuse/session-data`, `session/pdf`, `export/pdf`) to prioritize canonical `syllabus_subjects.subject_type === 'lab'`. | `src/context/FacultyAttendanceContext.js`, `src/app/staff/faculty/academics/page.js`, `src/components/timetable/SlotEditorModal.js`, PDF routes |
| **LB-013** | **P1** | Scoped first `EXISTS` clause in `GET /api/student/timetable` by `academic_year`, `branch`, `semester`, `subject_code`, and `status = 'PUBLISHED'`. | `src/app/api/student/timetable/route.js` |
| **LB-014** | **P1** | Updated `AttendanceCalculationService.calculateCohortAttendance` to count only `batch_number = 0`, matching `PUBLISHED` / session-allocation batch, or explicitly marked session rows in student denominators. | `src/services/academic/AttendanceCalculationService.js` |
| **LB-015** | *Excluded* | **Intentionally Not Implemented per Institutional Policy 3.1** — System explicitly mandates strictly 2 batches (`1`, `2`) + Whole Class (`0`). | Architecture invariant (Policy 3.1) |
| **LB-016** | **P2** | Returned `meta.batch_configured` / batch metadata from `/students`, added deep-link actions from `academics/page.js` and attendance warning banners to `/staff/faculty/lab-allocations`, and added explicit `R1-R30` / `L1-L10` Regular/Lateral roll guidance in the allocation UI. | `src/app/api/staff/faculty/students/route.js`, `src/app/staff/faculty/academics/page.js`, `src/app/staff/faculty/lab-allocations/page.js` |
| **LB-017** | **P0** | Enforced assigned-faculty ownership (`403`), period lock checks (`409 PERIOD_ARCHIVED_READONLY`), active `PUBLISHED` immutability (`409 ALLOCATION_LOCKED_FOR_PERIOD`) with `FOR UPDATE` transactional locking, active-prior-semester guard (`409 PRIOR_SEMESTER_STILL_ACTIVE`), `mysql2` `Date` parsing fix in `hasSemesterEnded()`, fixed `DRAFT` auto-publish & idempotent publish, and locked UI controls once `PUBLISHED`. | `src/lib/academic-utils.js`, `src/services/academic/LabBatchAllocationService.js`, `src/app/api/staff/hod/lab-batches/route.js`, `preview/route.js`, `src/app/staff/faculty/lab-allocations/page.js` |
| **LB-018** | **P1** | Added `studentBatchByAllocationId` exact session linkage and removed cross-period `studentBatchBySubject` fallback bleed across academic periods/terms. | `src/services/attendance/UnifiedAttendanceRepository.js`, `src/services/attendance/StreakService.js` |

---

## 4. Schema Integrity & TiDB Assessment (Phase K)

Live `SHOW CREATE TABLE` inspection on TiDB Serverless (`college_db`) verified:

1. `lab_batch_allocations`: Enforces `UNIQUE KEY uq_lab_allocation_version (academic_year, branch, semester, subject_code, version)` plus `idx_lba_active (academic_year, branch, semester, subject_code, status)`. No schema migration was run; single-active-`PUBLISHED` uniqueness is enforced atomically via `db.transaction` + `SELECT ... FOR UPDATE` (`execLockable`). *(Optional future hardening if DB-level backup is later desired: a generated virtual column `published_scope_key` with `UNIQUE KEY` when `status = 'PUBLISHED'`, unnecessary under current transactional locks.)*
2. `lab_batch_students`: Enforces `UNIQUE KEY uq_allocation_student (allocation_id, student_id)` with cascading FKs to `lab_batch_allocations(id)` and `students(id)`.
3. `attendance_sessions`: Enforces `UNIQUE KEY uq_assignment_session_slot_batch (assignment_id, attendance_date, session_number, batch_number)` with `allocation_id` persisted on creation/submission.
4. `student_attendance`: Enforces `UNIQUE KEY uq_student_attendance (student_id, assignment_id, date, session)` and `UNIQUE KEY uq_session_student (session_id, student_id)` with `FK fk_sa_session -> attendance_sessions(id) ON DELETE CASCADE`, guaranteeing at DB level that a student cannot hold attendance in both Batch 1 and Batch 2 on the same `(assignment_id, date, session)`.
5. `branch_timetable`: Enforces `UNIQUE KEY uq_timetable_slot_batch (branch, semester, day_of_week, period_number, academic_year, batch_number)`.

---

## 5. Readiness Verdict

- **Code & Unit / Live DB Integration Readiness:** Verified ready for **Staging / QA** testing on `testvanilla` (24/24 targeted regression suites passing `205/205`, 0 ESLint errors, `security:scan` 0 violations across 1,499 files, `db:check` 101/101 schema tables passing, `next build` compiling cleanly, and 6/6 live TiDB `college_db` integration checks passing).
- **Remaining Pre-Production Gates:** Playwright browser E2E (`tests/attendance*.spec.js`) has not been executed against a live seeded browser session, and institutional faculty/batch allocations for live academic subjects must be configured and verified by assigned faculty in staging before production cutover.
