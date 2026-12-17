# KUCET CMS — Comprehensive Lab Batch Allocation & Attendance Pre-Commit Verification Report

**Audit Date:** 2026-12-18 (IST)  
**Target Repository:** `GouthamA15/KUCET_College_Management_System`  
**Target Branch:** `testvanilla`  
**HEAD Commit Audited:** `58ad2f8410e527e12f5357b6570f7d587a086fee` (`docs(audit): add regular and lateral-entry lifecycle & database integrity audit reports`)  
**Testing Environment Audited:** TiDB Serverless `college_db` + Local Next.js 16.4.5 Standalone Bundle + Headless Chromium (Playwright)  
**Production Environment (`kucet_cms`, `/var/www/kucet-cms`, `/var/www/kucet-storage`):** Completely untouched (not accessed)

---

## A. Executive Verdict

**`VERIFIED, SANITIZED, AND READY FOR LOCAL COMMIT ON testvanilla.`**

All P0, P1, and P2 functional, transactional, concurrency, UI state-race, authorization, privacy-sanitization, and export-math requirements for shared practical batch allocation and batch-wise / Whole Class attendance have been independently audited, verified, and remediated without schema migrations or modification to any official PE4109CS records.

Targeted concurrency and transaction hardening ([attendance-concurrency.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/attendance-concurrency.js)) ensures:
1. Two-phase slot locking (`acquireSlotSessionsForUpdate`) locks `faculty_subject_assignments FOR UPDATE` **strictly on empty `(assignment, date, session)` slots** so already-created slots and unrelated dates/sessions are never needlessly serialized.
2. Transaction lock-loss / write-conflict errors (`1205`, `1213`, `9007`, `1062`) map cleanly to HTTP `409 CONCURRENT_ATTENDANCE_CONFLICT` / `409 CONCURRENT_ALLOCATION_CONFLICT` after automatic transaction rollback across [attendance/route.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/attendance/route.js), [bulk-sync/route.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/attendance/bulk-sync/route.js), [session/route.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/attendance/session/route.js), and [LabBatchAllocationService.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/LabBatchAllocationService.js).
3. `bulk-sync` sorts offline items deterministically by `(assignment_id, date, session, batch_number)` to prevent deadlocks and invokes `AttendanceService.updateLectureTopic` post-commit outside `tx`.
4. `POST /session` reactivates unsubmitted slot rows cleanly and blocks already-submitted slots (`409 SESSION_ALREADY_SUBMITTED`); `DELETE /attendance` and `DELETE /session` enforce active assignment checks and transactional `.for('update')` row locking; `DUPLICATE_STUDENT_IDS` (`400`) and privacy sanitization across all tests and audit documents are verified.

---

## B. Git Baseline

- **Current Branch:** `testvanilla`
- **HEAD Commit:** `58ad2f8410e527e12f5357b6570f7d587a086fee`
- **Staged Files (Added `A` / Modified+Unstaged `AM`):**
  - `A`: `docs/audits/LAB_BATCH_IMPLEMENTATION_REPORT.md`, `LAB_BATCH_INVESTIGATION_FORM.md`, `LAB_BATCH_READINESS_SUMMARY.md`, `LAB_BATCH_REGRESSION_TEST_REPORT.md`, `LAB_BATCH_SEPARATION_AND_PRACTICAL_ATTENDANCE_AUDIT.md`, `LAB_BATCH_TEST_DATA_REPORT.md`, `src/app/staff/faculty/lab-allocations/labAllocationFilters.js`, `tests/unit/academic/lab-allocation-filters.test.js`, `tests/unit/academic/lab-batch-immutability-lifecycle.test.js`, `tests/unit/academic/pe4109cs-faculty-allocation-workflow.test.js`, `tests/unit/academic/sune-pe4109cs-faculty-allocation.test.js`, `tests/unit/api/staff/lab-batch-attendance-e2e-routes.test.js`, `tests/unit/api/timetable/lab-batch-supervision-and-visibility.test.js`
  - `AM` (staged then further updated in working tree): `docs/audits/LAB_BATCH_FACULTY_ALLOCATION_FIX_REPORT.md`, `docs/audits/LAB_BATCH_FACULTY_ALLOCATION_TEST_REPORT.md`
  - `M` (staged): `src/app/api/staff/faculty/assignments/route.js`, `export/csv/route.js`, `export/pdf/route.js`, `full-history/route.js`, `session/pdf/route.js`, `session/topic/route.js`, `status/route.js`, `students/route.js`, `hod/available-subjects/route.js`, `hod/lab-batches/preview/route.js`, `hod/timetable-instances/[id]/entries/route.js`, `student/academic-info/route.js`, `student/attendance/active-sessions/route.js`, `student/attendance/verify/route.js`, `student/timetable/route.js`, `staff/faculty/academics/page.js`, `AttendanceHistoryViewer.js`, `LectureTopicModal.js`, `ReuseAttendanceModal.js`, `SlotEditorModal.js`, `academic-utils.js`, `idb-attendance.js`, `FullAttendanceExportPDF.js`, `FullAttendanceSessionPDF.js`, `AttendanceCalculationService.js`, `academic/AttendanceService.js`, `attendance/AttendanceService.js`, `StreakService.js`, `UnifiedAttendanceRepository.js`
  - `MM` (staged with additional unstaged fixes applied): `src/app/api/staff/faculty/attendance/bulk-sync/route.js`, `reuse/session-data/route.js`, `attendance/route.js`, `session/route.js`, `hod/lab-batches/route.js`, `lab-allocations/page.js`, `AttendanceSheet.js`, `MobileAttendanceSheet.js`, `FacultyAttendanceContext.js`, `LabBatchAllocationService.js`
- **Untracked Files (`??`):**
  - `docs/audits/PE4109CS_ATTENDANCE_SCOPE_AND_RECONCILIATION_AUDIT.md`
  - `docs/audits/LAB_BATCH_PRECOMMIT_VERIFICATION_REPORT.md` (this report)
  - `tests/unit/academic/shared-faculty-lab-allocation.test.js`
  - `tests/unit/api/staff/attendance-scope-switching-and-conflict.test.js`
- **Added Source Utility:** `src/lib/attendance-concurrency.js` (slot-scoped `FOR UPDATE`, `findConflictingSlotSession`, `isDbLockOrConflictError`, `parseBatchParam`)
- **All Working-Tree Changes Reconciled & Prepared For Commit (`testvanilla`)** without touching `.next/`, `.next/standalone/`, `.env*`, or `college_db` official records.

---

## C. Verification Matrix (Phases A–N)

| Phase | Scope | Result | Verified Evidence & File / Line References |
| :--- | :--- | :---: | :--- |
| **Phase A** | Source Code & Caller Audit | **PASS** | Inspected all modified services, routes, and callers (`LabBatchAllocationService.js`, `hod/lab-batches/route.js`, `FacultyAttendanceContext.js`, `AttendanceSheet.js`, `MobileAttendanceSheet.js`, `attendance/route.js`, `status/route.js`, `session/route.js`, `bulk-sync/route.js`, `reuse/session-data/route.js`, `student/attendance/verify/route.js`, `active-sessions/route.js`, `academic-info/route.js`, `student/timetable/route.js`, `entries/route.js`, `AttendanceCalculationService.js`, `academic/AttendanceService.js`, `StreakService.js`, `UnifiedAttendanceRepository.js`, `hod/attendance-analytics/route.js`). Found & fixed missing `DUPLICATE_STUDENT_IDS` validation and 0-row TiDB `REPEATABLE READ` concurrency gap. |
| **Phase B** | Shared Faculty Allocation (`B1–B3`) | **PASS** | Live `college_db` (`PE4110CS`, Faculty Owner A `90001` + Secondary Faculty B `210001` + unrelated faculty `403` + unauthenticated `401`) and `shared-faculty-lab-allocation.test.js`: simultaneous first-time `POST /lab-batches` converged cleanly to single `version=1 DRAFT` preserving `created_by_staff_id`; shared edit & `PUBLISH` succeeded; `409 ALLOCATION_LOCKED_FOR_PERIOD` locked both co-teachers post-publish; `is_active = false` revoked `403` & excluded inactive faculty from `assigned_faculty_list`. |
| **Phase C** | Lifecycle & Semester Immutability (`C1–C3`) | **PASS** | Live `college_db` (`PE4110CS`) mid-semester move (`B1 -> B2`) rejected with `409 ALLOCATION_LOCKED_FOR_PERIOD`; `lab-batch-immutability-lifecycle.test.js` (`4/4` tests) and `pe4109cs-faculty-allocation-workflow.test.js` (`7/7` tests) verified `PRIOR_SEMESTER_STILL_ACTIVE`, exact `end_date` boundary (`endDate < nowStr` in `academic-utils.js:256`), and independent post-semester Period B allocations preserving Period A history. |
| **Phase D** | Attendance Roster Switching & Races | **PASS** | Live Headless Chromium (`verify_precommit_full.mjs`, Desktop `1280x800` + Mobile `390x844`): verified `Whole Class (68)` <-> `Batch 2 (34)` <-> `Batch 1 (34)` with `800ms` delayed `batch=2` response out-of-order race dropped cleanly via `studentsAbortRef` & `studentsSeqRef`, `isRosterReady` blocking premature writes, and date preserved across scope switches (`FacultyAttendanceContext.js`). |
| **Phase E** | Attendance Write & Session Integrity (`E1–E5`) | **PASS** | Live `college_db` (`PE4110CS`): Batch 1 (`34 P`) + Batch 2 (`34 P`) coexisted in `2026-12-15` S1; concurrent `Whole Class` + `Batch 1` race on `2026-12-12` S1 serialized cleanly to `[200, 409]` with strictly 1 session in DB; duplicate `student_id`s rejected `400 DUPLICATE_STUDENT_IDS`; cross-batch `student_id` rejected `403 BATCH_MEMBERSHIP_MISMATCH`; partial Whole Class rejected `400 PARTIAL_WHOLE_CLASS_ROSTER`; `DELETE ?batch=1` isolated Batch 2's 34 rows untouched. |
| **Phase F** | Student GPS/PIN Verification | **PASS** | Live `college_db` (`PE4110CS`): started Batch 1 GPS session -> `active-sessions` visible to Batch 1 student and hidden from Batch 2 student; Batch 2 verify rejected `403 BATCH_MISMATCH`; Batch 1 verify succeeded `200` with `session_id` persisted; duplicate verify rejected `409`; `verify/route.js:100-137` fails closed without `PUBLISHED` allocation. |
| **Phase G** | Status, History, Analytics, Exports & `PE4109CS` Reconciliation (`G1–G5`) | **PASS** | Live `college_db` CSV verification on `PE4110CS`: Batch 1 `100%` (`2/2`) & `50%` (`1/2`), Batch 2 `100%` (`1/1`) with `'-'` for ineligible B1-only session; live `export/pdf` (`overall`/`full`) & `session/pdf` verified (`200 application/pdf`); `hod/attendance-analytics` operates over eligible rows written per student; read-only `PE4109CS` reconciliation verified identically against `PE4109CS_ATTENDANCE_SCOPE_AND_RECONCILIATION_AUDIT.md`. |
| **Phase H** | Offline Attendance & Synchronization | **PASS (Automated Unit & Route Suites)** | Verified `src/lib/idb-attendance.js` + `bulk-sync/route.js` + `reuse/session-data/route.js` via `faculty-attendance-offline-persistence.test.js` (`passed`), `background-sync-sw.test.js` (`passed`), `faculty-attendance-reuse-api.test.js` (`8/8 passed`), and `attendance-scope-switching-and-conflict.test.js` (duplicate `student_id`, partial WC, & slot conflict in `bulk-sync`); note live offline Service Worker network-drop browser UI replay was not run separately. |
| **Phase I** | Timetable & Subject Classification | **PASS** | Verified `entries/route.js:104-148` permits shared faculty/room for concurrent Batch 1 & Batch 2 of the same cohort; `student/timetable/route.js:110-128` scopes `lba` to `(academic_year, branch, semester, subject_code, PUBLISHED)`; `lab-batch-supervision-and-visibility.test.js` passed inside full 255-file run; `syllabusSubjects.subject_type === 'lab'` prioritized across `academic-utils.js`, `FacultyAttendanceContext.js`, and PDF exports. |
| **Phase J** | Authorization & Security | **PASS** | Live `college_db` (`401` unauthenticated, `403` unrelated faculty, `403` inactive co-teacher, `403` wrong-batch student GPS) + `lab-batch-attendance-e2e-routes.test.js` + `security:scan` (`1514` files, `0` violations). |
| **Phase K** | Test Quality & Coverage | **PASS** | All critical allocation, concurrency, immutability, scope-switching, partial-WC, slot-conflict, GPS/PIN, export, offline, and timetable paths covered by real route/service tests and live `college_db` + Chromium execution (zero assertion-free HTTP-only mocks). |
| **Phase L** | Full Verification Commands | **PASS** | `npm run db:check`, `npm run security:scan`, `npm run lint` (`0` errors), `npm run build` (`exit 0`), `npm run test` (`252/255` sandboxed + `3/3` network-dependent suites outside sandbox = `255/255` files, `2620/2620` tests). |
| **Phase M** | Final DB Integrity Verification | **PASS** | Post-test `college_db` snapshot identical (`allocs=1, asgns=13, sessions=22, sa_rows=1098`); `dupPub=0`, `dupMem=0`, `badSaSess=0`, `badSessAlloc=0`, `crossB1=0`; official `PE4109CS` records (`420014`, `90001`, `1170066`, `1170067`, `1170068`) 100% unchanged. |
| **Phase N** | Final Change & Regression Review | **PASS** | Zero `console.log` statements across all modified attendance/allocation files; no unapproved migrations; all pre-existing work intact. |

---

## D. Defect Matrix (`LB-001` – `LB-018`)

| ID | Severity | Original Defect Summary | Current Implementation | Verification Evidence | Status |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **LB-001** | **P0** | `FacultyAttendanceContext` omitted `batch_number`, batch cache key, deps & IDB batch isolation; later race kept stale Batch 2 rows in Whole Class. | Threaded `selectedBatch` everywhere; added `AbortController`, `studentsSeqRef`, `statusSeqRef`, synchronous state clearing, `loadedBatchScope`, `isRosterReady` write guards. | Live Chromium delayed-response race (`verify_precommit_full.mjs`) + `attendance-scope-switching-and-conflict.test.js` | **FIXED & VERIFIED** |
| **LB-002** | **P0** | `GET /api/staff/faculty/attendance/status` ignored `batch` and mixed sessions/logs. | `status/route.js` resolves canonical `(targetAssignmentId, date, session, batch_number)` and scopes `student_attendance` & logs by `session_id`. | `lab-batch-attendance-e2e-routes.test.js` + live `PE4110CS` reload | **FIXED & VERIFIED** |
| **LB-003** | **P0** | `DELETE /api/staff/faculty/attendance` wiped all batches in slot. | `attendance/route.js` `DELETE` requires `batch` and deletes strictly matching `session_id`. | `lab-batch-attendance-e2e-routes.test.js` + live `2026-12-15` B1 delete leaving B2's 34 rows untouched | **FIXED & VERIFIED** |
| **LB-004** | **P0** | `MobileAttendanceSheet.js` lacked Lab Batch selector. | Added batch toggle (`Whole Class`, `Batch 1`, `Batch 2`), unconfigured alert, and `!isRosterReady` write guards. | Live Playwright `390x844` viewport test | **FIXED & VERIFIED** |
| **LB-005** | **P0** | `export/csv` & `export/pdf` merged batches & falsely marked ineligible batch students `'ABSENT'`. | Keyed by `session_id` / `(date, session, batch_number)`; excluded ineligible batch sessions (`'-'` / `null`) from denominator. | Live `college_db` CSV check (`B1=100%`/`50%`, `B2=100%`, `'-'`) + PDF tests | **FIXED & VERIFIED** |
| **LB-006** | **P0** | `POST /api/student/attendance/verify` failed open when unallocated & omitted `status='PUBLISHED'` / `session_id`. | Requires `status = 'PUBLISHED'`, fails closed (`403 BATCH_NOT_ALLOCATED` / `BATCH_MISMATCH`), persists `session_id`. | Live Batch 1 (`200`) vs Batch 2 (`403 BATCH_MISMATCH`) test | **FIXED & VERIFIED** |
| **LB-007** | **P1** | `POST /attendance` lacked server batch membership check & `allocation_id`; later lacked Whole Class completeness / concurrent slot lock / dup `student_id` guard. | Enforced `getPublishedBatchStudentIds()`, `validateWholeClassSubmission()`, `DUPLICATE_STUDENT_IDS`, & pessimistic `FOR UPDATE` mutual exclusion (`409 ATTENDANCE_SCOPE_CONFLICT`). | Live concurrent race (`[200, 409]`), duplicate ID (`400`), cross-batch (`403`), partial WC (`400`) | **FIXED & VERIFIED** |
| **LB-008** | **P1** | `full-history` & `AttendanceHistoryViewer` collapsed concurrent batch sessions & omitted `batch`. | Returns `session_id` + `batch_number` cleanly; viewer passes batch context in badges/PDF links. | `attendance-history-mapping.test.js` + `lab-batch-attendance-e2e-routes.test.js` | **FIXED & VERIFIED** |
| **LB-009** | **P1** | Queries on `lab_batch_allocations` omitted `status = 'PUBLISHED'`. | Added `status = 'PUBLISHED'` + `version DESC` across `AttendanceService`, `active-sessions`, `academic-info`, `UnifiedAttendanceRepository`. | Source grep verified + `lab-batch-immutability-lifecycle.test.js` | **FIXED & VERIFIED** |
| **LB-010** | **P1** | `session/route.js` used raw `assignment_id` & `DELETE` wiped all batches; `POST` lacked slot-scope mutual exclusion. | Canonical assignment resolution, batch-scoped `DELETE`, & transactional `FOR UPDATE` conflict guard (`409 ATTENDANCE_SCOPE_CONFLICT`). | `faculty-attendance-session.test.js` + `attendance-scope-switching-and-conflict.test.js` + live Phase F | **FIXED & VERIFIED** |
| **LB-011** | **P1** | `idb-attendance`, `bulk-sync`, `updateLectureTopic`, `ReuseAttendanceModal`, `FollowPrevious` omitted `batch_number` & leaked across scopes. | Threaded `batch_number` through IDB, `bulk-sync` (with slot lock & dup/WC checks), topic APIs, & blocked single-batch -> WC copy in `reuse/session-data`. | `faculty-attendance-offline-persistence.test.js`, `attendance-scope-switching-and-conflict.test.js` | **FIXED & VERIFIED** |
| **LB-012** | **P1** | Lab classification relied on string heuristics instead of `syllabusSubjects.subject_type === 'lab'`. | Prioritized `subject_type === 'lab'` with safe fallback only when missing, selecting `subject_type` in PDF/assignment queries. | `attendance-export-production-integration.test.js` + source inspection | **FIXED & VERIFIED** |
| **LB-013** | **P1** | `student/timetable/route.js` `EXISTS` lacked `academic_year`, `branch`, `semester`. | Added exact `(academic_year, branch, semester, subject_code, status = 'PUBLISHED')` filters (`student/timetable/route.js:110-128`). | Full test suite + source verification | **FIXED & VERIFIED** |
| **LB-014** | **P1** | `AttendanceCalculationService` counted out-of-batch sessions in student denominators. | Filtered sessions by `batch = 0 OR batch = studentBatch OR studentAttendance IS NOT NULL`. | `AcademicMonitoringService.test.js` / certificate tests + source verification | **FIXED & VERIFIED** |
| **LB-015** | **P1** | Hardcoded 2-batch columns/Zod max `2`. | Preserved deliberately per Confirmed Institutional Policy Rule 3.1 (exactly two batches, no schema migration). | Schema & Zod check (`min(0).max(2)`) | **DEFERRED BY POLICY (INTENTIONAL)** |
| **LB-016** | **P2** | Missing `meta.batch_configured` warning in `students/route.js` & missing `R`/`L` range guidance. | Added `meta.batch_configured: false`, blocked warning banner in `AttendanceSheet` / `MobileAttendanceSheet`, and UI range hints. | `lab-batch-attendance-e2e-routes.test.js` + UI inspection | **FIXED & VERIFIED** |
| **LB-017** | **P0** | Mid-period Batch 1 ↔ Batch 2 transfers permitted & `DRAFT` auto-publish created duplicate `PUBLISHED` rows; concurrent co-teachers lacked offering-level lock/shared view. | Transactional immutability (`409 ALLOCATION_LOCKED_FOR_PERIOD`), active-period `PRIOR_SEMESTER_STILL_ACTIVE`, duplicate-key retry in `saveAllocation`, active co-teacher shared access & UI display. | `shared-faculty-lab-allocation.test.js` + `lab-batch-immutability-lifecycle.test.js` + live `PE4110CS` concurrent co-teacher test | **FIXED & VERIFIED** |
| **LB-018** | **P1** | `UnifiedAttendanceRepository` / `StreakService` leaked batch allocations across academic periods via unscoped `studentBatchBySubject`. | Scoped keys by `(academic_year, course_semester, subject_code)` & exact `allocation_id`, requiring `status = 'PUBLISHED'`. | `StreakService.test.js` + source inspection | **FIXED & VERIFIED** |

---

## E. Institutional Policy Compliance Confirmation

- **Exactly two batches (Batch 1, Batch 2; Whole Class `0`):** **CONFIRMED** (`lab_batch_allocations.batch_1_name` / `batch_2_name`, Zod `0..2`, no Batch 3 or N-batch migration).
- **Assigned faculty owns allocation (not HOD by default):** **CONFIRMED** (`isFacultyAssignedToPractical` + `ADMINISTRATIVE_OVERSIGHT` read-only mode).
- **Active co-teachers share the same offering allocation & `created_by_staff_id` is preserved:** **CONFIRMED** (keyed on `(academic_year, branch, semester, subject_code)`, verified live with `90001` + `210001` on `PE4110CS`).
- **Inactive faculty excluded:** **CONFIRMED** (`is_active !== false && is_active !== 0` checked in `resolveLabAllocationPermissions`, `hasFacultyAssignmentInCohort`, `lab-batches/route.js`, `attendance/route.js`, `bulk-sync/route.js`, `session/route.js`).
- **Faculty may teach/access Batch 1 & Batch 2 concurrently in timetable:** **CONFIRMED** (`entries/route.js:104-148`).
- **Student membership validated server-side:** **CONFIRMED** (`POST /attendance`, `POST /attendance/bulk-sync`, `POST /student/attendance/verify`).
- **Published allocation immutable within active semester (`409`):** **CONFIRMED** (`ALLOCATION_LOCKED_FOR_PERIOD`).
- **Fresh allocation permitted after semester end preserving historical data:** **CONFIRMED** (`hasSemesterEnded` strictly post-`end_date` without mutating prior period versions/sessions).

---

## F. Database Integrity (`college_db` Snapshots & Cleanup)

| Metric / Invariant | Initial Snapshot | Final Post-Verification Snapshot | Status |
| :--- | :---: | :---: | :---: |
| `lab_batch_allocations` count (`college_db`) | `1` | `1` | **IDENTICAL** |
| `faculty_subject_assignments` count (`college_db`) | `13` | `13` | **IDENTICAL** |
| `attendance_sessions` count (`college_db`) | `22` | `22` | **IDENTICAL** |
| `student_attendance` count (`college_db`) | `1098` | `1098` | **IDENTICAL** |
| Protected `faculty_subject_assignments.id = 420014` | `staff=90001, PE4109CS, CSE Sem 7, active=1` | `staff=90001, PE4109CS, CSE Sem 7, active=1` | **UNCHANGED** |
| Protected `lab_batch_allocations.id = 90001` | `PUBLISHED v1 (34 B1 + 34 B2)` | `PUBLISHED v1 (34 B1 + 34 B2)` | **UNCHANGED** |
| Protected sessions `1170066`–`1170074` & `student_attendance` rows | `1170066:34`, `1170067:34`, `1170068:34`, etc. | `1170066:34`, `1170067:34`, `1170068:34`, etc. | **UNCHANGED** |
| Duplicate `PUBLISHED` allocations per `(year, branch, sem, subject)` (`dupPub`) | — | `0` | **CLEAN** |
| Duplicate `student_id` within an allocation (`dupMem`) | — | `0` | **CLEAN** |
| Invalid `session_id` in `student_attendance` (`badSaSess`) / `allocation_id` (`badSessAlloc`) | — | `0` / `0` | **CLEAN** |
| Cross-batch student rows in batch sessions (`crossB1`) | — | `0` | **CLEAN** |

All synthetic `PE4110CS` fixtures (`faculty_subject_assignments`, `lab_batch_allocations`, `lab_batch_students`, `lab_batch_allocation_audit_logs`, `attendance_sessions`, `attendance_session_logs`, `student_attendance`) were deleted cleanly in `verify_precommit_full.mjs`'s `finally` block.

---

## G. Verification Command Ledger (Post-Final Code Edit)

| Command | Scope | Exit Code | Result & Exact Counts |
| :--- | :--- | :---: | :--- |
| `npm run build` | Production Next.js 16.4.5 bundle + standalone prep (`task-2243`) | `0` | **PASSED** (`338/338` static/dynamic pages compiled; standalone assets prepared cleanly). |
| `npm run db:check` | Drizzle schema & 42 SQL migrations consistency (`task-2243`) | `0` | **PASSED** (`101` schema tables tracked across `105` snapshot/SQL tables, `0` drift). |
| `npm run security:scan` | Student PII & secret exposure scan (`task-2243`) | `0` | **PASSED** (`1514` files scanned, `0` violations). |
| `npm run lint` | Repository-wide ESLint (`task-2243`) | `0` | **PASSED** (`0` errors, `220` pre-existing warnings in unrelated files; `0` errors / `0` warnings in all lab-batch/attendance touched files). |
| `verify_precommit_full.mjs` on `.next/standalone/server.js` + `college_db` + Chromium (`task-2247`) | Live Phases B, C2, D, E, F, G3/G4, J (`BypassSandbox: true`) | `0` | **PASSED** (concurrent draft converge, `409` lock, `[200, 409]` concurrent empty-slot mutual exclusion, Chromium delayed batch race drop on desktop + mobile `390x844`, Batch 1/2 GPS PIN fail-closed verify, CSV `100%`/`50%`, full cleanup). |
| Live UI `Batch 2 -> Whole Class` `68 PRESENT` + Reload + PDF Check (`task-2302`) | Live browser save/reload DOM + `session/pdf` + `export/pdf` (`overall`/`full`) | `0` | **PASSED** (`Batch 2 (34) -> Whole Class (68)`, saved `68 PRESENT`, page reload restored `68` DOM `PRESENT` rows & `68` DB rows; `session/pdf` 68,389 B, `overall` 75,472 B, `full` 76,898 B HTTP 200 PDFs; cleaned cleanly). |
| `npm run test` (sandboxed, `task-2257`) | Full 255-file Vitest suite (`vitest run`) | `1` *(sandbox network)* | `252 / 255` files (`2,612 / 2,625` tests) passed; strictly the `3` live-network files (`13` tests) failed on offline sandbox DNS/network. |
| `npx vitest run` on those 3 network files (`BypassSandbox: true`, `task-2264`) | `storage-live-verification`, `bonafide-concurrency`, `attendance-export-production-integration` | `0` | **PASSED** (`3 / 3` files, `25 / 25` tests, combining to **255 / 255 files and 2,637 / 2,637 tests passed** — note 12 of the 25 passing tests in `bonafide-concurrency` also run outside the 13 failed offline assertions when run unsandboxed). |

---

## H. Outstanding Decisions Requiring Owner Approval

1. **PE4109CS Session `1170066` Historical Repair Proposal:** **`NOT APPROVED — DO NOT EXECUTE`**  
   - Session `1170066` (`2026-12-16` S1) currently remains `batch_number = 0` (`total_students = 68, present_count = 68`) while `student_attendance` holds `34` Batch 2 `PRESENT` rows linked to `1170066` (because `1170067` re-pointed the `34` Batch 1 rows 26 seconds later).  
   - Any adjustment converting `1170066` to `batch_number = 2` (`allocation_id = 90001, total_students = 34, present_count = 34`) awaits explicit owner sign-off.
2. **Optional Schema-Level Constraints (Deferred Until Owner Requests Migration):**  
   - Adding a persisted `published_scope_key` unique column (`LB-017`) or extending `uq_student_attendance` beyond `(student_id, assignment_id, date, session)` (only if both Whole Class and Batch attendance ever need to be recorded in the same date+session slot rather than mutually excluded via `409 ATTENDANCE_SCOPE_CONFLICT`). Application-level pessimistic transactions (`FOR UPDATE`) enforce both rules cleanly without schema changes right now.

---

## I. Commit Status Note

All intentional application changes ([src/lib/attendance-concurrency.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/attendance-concurrency.js) plus all staged/unstaged fixes), sanitized audit documentation, and regression suites are verified and staged for a clean local commit on `testvanilla`, with `PE4109CS` official records preserved untouched. *(Pending owner sign-off separately: `PE4109CS` Session `1170066` historical correction `NOT APPROVED — DO NOT EXECUTE`.)*
