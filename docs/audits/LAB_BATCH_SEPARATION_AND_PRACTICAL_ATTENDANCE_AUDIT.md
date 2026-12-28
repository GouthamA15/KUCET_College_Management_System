# KUCET CMS — Lab Batch Separation, Practical Timetable & Batch-Wise Attendance Technical Audit

**Audit Date:** 2026-12-17  
**Repository:** `GouthamA15/KUCET_College_Management_System` (`/run/media/admino/New Volume/User/Desktop/CMS`)  
**Target Branch:** `testvanilla`  
**Local HEAD SHA:** `58ad2f8410e527e12f5357b6570f7d587a086fee`  
**`origin/testvanilla` SHA:** `58ad2f8410e527e12f5357b6570f7d587a086fee`  
**Testing Database Verified:** `college_db` on TiDB Serverless (`<tidb-testing-cluster-host>:4000`, `8.0.11-TiDB-v8.5.3-serverless`)  
**Production Accessed:** **NO** (production `kucet_cms` and `/var/www/kucet-cms` were not accessed)  
**Audit Mode:** Strictly Read-Only Investigation (no repository code edits, no DB mutations, no migrations executed)

---

## 1. Executive Findings

**Lab-wise batch separation and batch-wise attendance IS partially implemented in the codebase (introduced primarily in commit `66980ad5`), but it is currently BROKEN end-to-end across multiple layers and has ZERO configured batch allocation/timetable records in the testing database (`college_db`).**

Specifically, the reported failure ("batch separation and batch-wise attendance for practical subjects are not working correctly") is caused by a combination of **12 verified code/design defects** and **missing institutional data configuration**:

1. **P0 — `FacultyAttendanceContext.js` omits `batch_number` on live status updates, bulk attendance, offline drafts/sync, and status caching**:
   - `handleSaveAttendance()` sends `batch_number: selectedBatch`, **but** `cycleStudentStatus()` (`src/context/FacultyAttendanceContext.js:401-410`) and `confirmBulkAttendance()` (`src/context/FacultyAttendanceContext.js:484-494`) **omit `batch_number`**, causing every individual click and every "All P / All A" bulk action to save as `batch_number = 0` (Whole Class)!
   - `fetchAttendanceStatus()` uses `cacheKey = ${dateToUse}-${sessionToUse}` (missing `selectedBatch`) and calls `/api/staff/faculty/attendance/status` **without** `batch`, mixing cached/fetched statuses across Whole Class, Batch 1, and Batch 2.
   - `handleSaveAttendance` also omits `selectedBatch` from its `useCallback` dependency array (`src/context/FacultyAttendanceContext.js:709`, flagged by ESLint `react-hooks/exhaustive-deps`), risking stale closure reads of `selectedBatch`.
2. **P0 — `GET /api/staff/faculty/attendance/status` & `DELETE /api/staff/faculty/attendance` are completely batch-blind**:
   - `GET /api/staff/faculty/attendance/status` (`src/app/api/staff/faculty/attendance/status/route.js:93-143`) reads `student_attendance` for `(assignment_id, date, session)` without joining `attendance_sessions` or filtering by `batch_number`, and queries `topic_covered` and `verified_ids` without `batch_number` (and using raw `assignment_id` instead of `targetAssignmentId`).
   - `DELETE /api/staff/faculty/attendance` (`src/app/api/staff/faculty/attendance/route.js:386-419`) deletes **all** `student_attendance` rows for `(assignment_id, date, session)` and resets `submitted_at = null` on **all** batch sessions for that slot!
3. **P0 — `MobileAttendanceSheet.js` has NO batch selector UI**:
   - `MobileSubjectIdentityPanel` (`src/components/staff/faculty/MobileAttendanceSheet.js:21-39`) does not expose `selectedBatch` / `setSelectedBatch`, making it impossible for faculty on mobile viewports (`< 768px`) to select Batch 1 or Batch 2 at all.
4. **P0 — `GET /api/staff/faculty/attendance/export/csv` & `GET /api/staff/faculty/attendance/export/pdf` corrupt batch-wise registers**:
   - Neither export endpoint queries or groups by `batch_number` (`export/csv/route.js:105-268`, `export/pdf/route.js:140-338`).
   - Both merge Batch 1 and Batch 2 sessions that occur on the same `(date, session)` into a single column, and both iterate over the **entire class cohort** marking `attendanceByStudentAndSession.get(cellKey) || 'ABSENT'` — falsely marking Batch 2 students `ABSENT` for Batch 1 sessions (and vice versa) and inflating `totalConducted`!
5. **P0 — `POST /api/student/attendance/verify` fails OPEN when a student has no batch allocation record**:
   - In `src/app/api/student/attendance/verify/route.js:100-118`, the guard checks `if (allocation.length > 0 && allocation[0].batch_number !== session.batch_number)`. If `allocation.length === 0` (student not assigned to any batch, or allocation is DRAFT/missing), verification **succeeds** instead of failing closed. It also omits `eq(labBatchAllocations.status, 'PUBLISHED')`, fails to populate `student_attendance.session_id`, and `attendance/session/route.js` uses raw `assignment_id` instead of canonical `targetAssignmentId`.
6. **P1 — Server does not enforce batch roster membership on `POST /api/staff/faculty/attendance` or reject missing batch configuration cleanly**:
   - `POST /api/staff/faculty/attendance` (`src/app/api/staff/faculty/attendance/route.js`) accepts any positive integer `student_id` in `attendance_data` without verifying that the student belongs to the session's `batch_number` (or cohort), and leaves `attendance_sessions.allocation_id` `NULL` even when `batch_number > 0`.
   - When `batch=1` or `batch=2` is requested on `GET /api/staff/faculty/students` for a subject with no `PUBLISHED` `lab_batch_allocations`, the SQL returns `[]` with HTTP `200` and no warning/metadata distinguishing "no published batch allocation configured" from an empty roster.
7. **P1 — `PUBLISHED` status / version filters missing in student attendance calculation and active-session queries**:
   - `getStudentSubjectAttendance` (`src/services/academic/AttendanceService.js:50-62`), `student/academic-info/route.js:140-149`, `student/attendance/active-sessions/route.js:87-95`, and `UnifiedAttendanceRepository.getStreakCalculationDataset` (`src/services/attendance/UnifiedAttendanceRepository.js:206-217`) query `lab_batch_allocations` **without** `status = 'PUBLISHED'`. Draft or archived allocations can leak into batch resolution.
   - `student/timetable/route.js:110-117` checks `lba.status = 'PUBLISHED'` and `lba.subject_code`, but omits `academic_year`, `branch`, and `semester` in its first `EXISTS` clause.
8. **P1 — `full-history/route.js` and `AttendanceHistoryViewer.js` collapse concurrent batch sessions & omit `batch_number`**:
   - `GET /api/staff/faculty/attendance/full-history` (`src/app/api/staff/faculty/attendance/full-history/route.js:96-153`) groups `student_attendance` by `${record.date}__${record.session}` and does **not** return `batch_number` or `session_id` in `submittedSessions` or `attendance`, causing Batch 1 and Batch 2 on the same `(date, session)` to collapse and preventing `AttendanceHistoryViewer.js:471` from passing `&batch=` to `session/pdf`.
9. **P1 — `ReuseAttendanceModal`, `FollowPreviousButton`, `bulk-sync`, `updateLectureTopic`, and `DELETE /session` drop batch isolation**:
   - `ReuseAttendanceModal.js` omits `destination_batch` and `batch` query params; `bulk-sync/route.js` has no `batch_number` schema field; `idb-attendance.js` keys pending/draft records without `batch_number`; `AttendanceService.updateLectureTopic` ignores `batch_number`; `DELETE /api/staff/faculty/attendance/session` deletes `is_active` across all batches (`session/route.js:256-261`).
10. **P1 — Subject classification (`isLabSubject`) ignores `syllabus_subjects.subject_type` in UI/routes**:
    - `FacultyAttendanceContext.js:37-41`, `SlotEditorModal.js:115-121`, `lab-allocations/page.js:73-77`, and `reuse/*/route.js` infer lab status via string heuristics (`endsWith('L')`, `includes('lab')`, `includes('practical')`) rather than canonical `syllabus_subjects.subject_type === 'lab'`, missing lab subjects like `PW3111EC` ("Mini-project", `subject_type='lab'`).
    - Meanwhile, `session/pdf/route.js:91` and `export/pdf/route.js:93` read `assignment.canonical_subject_type` without ever selecting that column in their SQL query!
11. **P1 — `faculty_subject_assignments` is not linked to `batch_number`, and `branch_timetable` / `lab_batch_allocations` hardcode exactly 2 batches (`1 | 2`)**:
    - Multiple faculty teaching Batch 1 vs Batch 2 of the same lab cannot be scoped to their assigned batch in `GET /api/staff/faculty/students` or `POST /api/staff/faculty/attendance`.
    - `lab_batch_allocations` schema has fixed columns `batch_1_name` and `batch_2_name`, and Zod schemas in `entries/route.js` and `attendance/route.js` hardcode `max(2)`.
12. **P0/P1 — Confirmed Practical/Lab Batch Immutability Rule is violated (`LB-017`, `LB-018`)**:
    - **Settled Institutional Rule:** A student assigned to Batch 1 (or Batch 2) for a specific practical/lab subject must remain in that batch until that subject's academic year/academic period ends (subject-specific rule; different subjects remain independent; new academic periods create a new allocation/version while preserving history).
    - **Violation 1 (`LB-017`):** `LabBatchAllocationService.saveAllocation()` / `publishAllocation()`, `POST /api/staff/hod/lab-batches`, and `/staff/faculty/lab-allocations` (`→ B2`, `← B1`, `Split 50/50`, `Calculate & Apply Ranges`, `Publish Allocation`) permit mid-period republishing over an already-`PUBLISHED` allocation for an active academic period without blocking Batch 1 ↔ Batch 2 transfers. Worse, `saveAllocation()` has a live `DRAFT` + `autoPublish` bug where saving as `DRAFT` skips archiving the prior `PUBLISHED` row, leaving **two concurrent `PUBLISHED` allocations** if re-published later.
    - **Violation 2 (`LB-018`):** `UnifiedAttendanceRepository.js` and `StreakService.js` fall back to `studentBatchBySubject.get(subject_code)` across cohorts/academic periods when cohort keys do not match, bleeding a newer or different period's batch assignment into prior periods' analytics.
13. **P2 — Testing database (`college_db`) currently has 0 batch configurations and 0 batch-scoped sessions**:
    - `lab_batch_allocations`: 0 rows; `lab_batch_students`: 0 rows; `branch_timetable` with `batch_number > 0`: 0 rows; `attendance_sessions` with `batch_number > 0`: 0 rows; ECE PPS Lab (`ESC103L`) has 0 `faculty_subject_assignments` rows.

---

## 2. Git Baseline (Phase 1)

| Item | Observed Value |
|---|---|
| Repository Path | `/run/media/admino/New Volume/User/Desktop/CMS` |
| Current Branch | `testvanilla` |
| Local HEAD SHA | `58ad2f8410e527e12f5357b6570f7d587a086fee` |
| `origin/testvanilla` SHA | `58ad2f8410e527e12f5357b6570f7d587a086fee` (in sync, 0 ahead / 0 behind) |
| Working Tree Clean? | Yes (`nothing to commit, working tree clean`) |
| Uncommitted / Untracked Files | None |
| `main` Branch SHA | `d16426c9` (not touched, not merged) |

### Relevant Historical Commits

| Commit | Date | Summary & Impact |
|---|---|---|
| `66980ad5` | 2026-11-03 | `feat(academic): implement lab-wise student batch management, scheduling engine & dispute isolation` — Added migration `0031_lab_batch_management.sql`, `LabBatchAllocationService.js`, `/api/staff/hod/lab-batches/*`, `/staff/faculty/lab-allocations`, `batch_number` in `branch_timetable` & `attendance_sessions`, batch UI in `SlotEditorModal.js`, `UniversalTimetable.js`, `FacultyAttendanceContext.js`, `AttendanceSheet.js`, `AttendanceService.js`, and 4 unit test files. |
| `1465366c` | 2026-11-03 | `Reuse Previous Session Attendance` — Added `reuse/eligible-sessions` and `reuse/session-data` routes and `ReuseAttendanceModal.js`. |
| `c5735f52` | — | `feat(attendance): safe non-destructive archival, unified history, and streak snapshots` — Added `UnifiedAttendanceRepository.js`, logical archival columns, `archive_attendance_sessions.batch_number`. |
| `ced84127` | — | `fix(lateral-entry): enforce 10-char YY567BBSSL roll format and isolate cohort/admission queries` — Created `src/lib/cohort-sql.js` enforcing 10-char `YY567TBBSS` and `YY567BBSSL` formats. |
| `d3a699bf` | 2026-12-14 | `fix(prod-audit): harden timetable auth, event errors, PWA recovery and MySQL healthchecks` — Hardened `student/timetable/route.js` identity resolution. |
| `58ad2f84` | Current | `docs(audit): add regular and lateral-entry lifecycle & database integrity audit reports`. |

---

## 3. Existing Implementation Architecture (Phase 2)

### End-to-End Execution Flow (Current vs Broken Points)

```text
[1. Syllabus & Subject Assignment]
  syllabus_subjects (subject_type = 'theory' | 'lab')
        │
        ▼
  faculty_subject_assignments (NO batch_number column; 1 row per faculty+subject+branch+sem+year)
        │  [Canonical ID = MIN(id) by created_at for (subject_code, branch, sem, year)]
        │
        ├──▶ [2. Lab Batch Allocation (HOD/Coordinator)]
        │       UI: /staff/faculty/lab-allocations (src/app/staff/faculty/lab-allocations/page.js)
        │       API: POST /api/staff/hod/lab-batches, POST /api/staff/hod/lab-batches/preview
        │       Service: LabBatchAllocationService (src/services/academic/LabBatchAllocationService.js)
        │       DB: lab_batch_allocations (batch_1_name, batch_2_name, status: DRAFT|PUBLISHED|ARCHIVED, version)
        │           lab_batch_students (allocation_id, student_id, batch_number: 1|2)
        │
        ├──▶ [3. Practical Timetable (HOD/Coordinator)]
        │       UI: /staff/faculty/time-table/[instanceId] + SlotEditorModal.js + UniversalTimetable.js
        │       API: POST /api/staff/hod/timetable-instances/[id]/entries (batch_number: 0|1|2)
        │       DB: branch_timetable (uq_timetable_slot_batch on branch,sem,day,period,year,batch_number)
        │           timetable_slot_faculty (co-instructors)
        │       ⚠️ GAP: Not linked to faculty_subject_assignments or lab_batch_allocations; hardcoded max batch 2
        │
        └──▶ [4. Faculty Attendance Taking]
                Desktop UI: AttendanceSheet.js (has Whole Class / Batch 1 / Batch 2 toggle)
                Mobile UI:  MobileAttendanceSheet.js ❌ NO batch toggle at all
                Context:    FacultyAttendanceContext.js
                  ├─ fetchBaseStudents() -> GET /api/staff/faculty/students?assignment_id=X&batch=B (OK when B=1|2)
                  ├─ startSession()      -> POST /api/staff/faculty/attendance/session (uses raw assignment_id ❌)
                  ├─ fetchAttendanceStatus() -> GET /api/staff/faculty/attendance/status ❌ NO batch param + cacheKey missing batch
                  ├─ cycleStudentStatus()    -> POST /api/staff/faculty/attendance ❌ NO batch_number (saves as 0!)
                  ├─ confirmBulkAttendance() -> POST /api/staff/faculty/attendance ❌ NO batch_number (saves as 0!)
                  ├─ handleSaveAttendance()  -> POST /api/staff/faculty/attendance (sends batch_number, ⚠️ stale closure)
                  ├─ offline queue/bulk-sync -> ❌ NO batch_number in idb-attendance.js or bulk-sync/route.js
                  └─ handleDeleteAttendance()  -> DELETE /api/staff/faculty/attendance ❌ deletes ALL batches!
                        │
                        ├──▶ [5. Student Self-Verification (GPS + PIN)]
                        │       Active sessions: GET /api/student/attendance/active-sessions ❌ missing PUBLISHED check
                        │       Verify: POST /api/student/attendance/verify
                        │         ❌ Allows verification if allocation.length === 0!
                        │         ❌ Missing PUBLISHED check on lab_batch_allocations
                        │         ❌ Does not write student_attendance.session_id
                        │
                        └──▶ [6. History, Student View, Exports & Analytics]
                                ├─ full-history/route.js + AttendanceHistoryViewer.js ❌ collapses batches, drops batch_number
                                ├─ export/csv & export/pdf ❌ merges batches + marks other batch ABSENT!
                                ├─ student/academic-info/route.js & AcademicService/AttendanceService ❌ missing PUBLISHED check
                                └─ student/timetable/route.js ❌ missing year/branch/sem filter in first EXISTS subquery
```

### Complete Component & Route Inventory

| Layer | File Path | Symbol / Handler | Reads | Writes | Batch-Aware? | Filters by Batch? | Subject-Specific? |
|---|---|---|---|---|---|---|---|
| Schema | `src/db/schema/operations.js` | `labBatchAllocations`, `labBatchStudents`, `labBatchAllocationAuditLogs`, `branchTimetable`, `timetableSlotFaculty` | — | — | Yes (1..2) | — | Yes (`subject_code`) |
| Schema | `src/db/schema/attendance.js` | `attendanceSessions`, `studentAttendance` | — | — | Partial (`attendanceSessions.batch_number`, `allocation_id`; `studentAttendance` has no `batch_number`) | — | Via `assignment_id` |
| Migration | `drizzle/0031_lab_batch_management.sql` | Migration 0031 | — | DDL | Yes | — | Yes |
| Service | `src/services/academic/LabBatchAllocationService.js` | `extractSerial`, `getCohortStudents`, `parseRangeToStudentIds`, `previewBatchAllocation`, `saveAllocation`, `publishAllocation`, `getAllocation`, `getStudentBatch`, `listCohortAllocations` | `students`, `lab_batch_*`, `syllabus_subjects` | `lab_batch_allocations`, `lab_batch_students`, `lab_batch_allocation_audit_logs` | Yes | Yes | Yes |
| Service | `src/services/academic/AttendanceService.js` | `getStudentSubjectAttendance` | `lab_batch_*`, `attendance_sessions`, `student_attendance`, `archive_*` | None | Partial (❌ missing `status='PUBLISHED'`) | Yes | Yes |
| Service | `src/services/attendance/AttendanceService.js` | `updateLectureTopic`, `getLectureTopicsForAssignment`, `validateAttendanceDate`, `reconcileSessionCounters` | `attendance_sessions`, `student_attendance` | `attendance_sessions` | **No** (`updateLectureTopic` ignores `batch_number`) | No | Via `assignment_id` |
| Service | `src/services/attendance/UnifiedAttendanceRepository.js` | `getStreakCalculationDataset`, `getStudentSubjectHistory`, `getStudentAttendanceTimeline` | `lab_batch_*`, `attendance_sessions`, `student_attendance`, `archive_*` | None | Partial (❌ missing `status='PUBLISHED'`) | Yes (in StreakService) | Yes |
| Service | `src/services/attendance/StreakService.js` | `calculateStudentStreak` | Via `UnifiedAttendanceRepository` | `student_streak_*` | Yes | Yes | Yes |
| Service | `src/services/academic/AttendanceCalculationService.js` | `calculateCohortAttendance` | `faculty_subject_assignments`, `attendance_sessions`, `student_attendance` | None | **No** (counts all sessions on `assignment_id` across batches!) | No | No |
| Service | `src/services/academic/FacultyService.js` | `getBranchTimetable`, `getFacultyLoad` | `branch_timetable`, `staff_accounts`, `syllabus_subjects` | None | Partial (`getBranchTimetable` selects `batch_number`) | No | — |
| Service | `src/services/archive/ArchiveRestoreService.js` | `restoreSemesterArchive` | `archive_*` | `attendance_sessions`, `student_attendance` | Yes (`batch_number`) | — | Yes |
| API (HOD) | `src/app/api/staff/hod/lab-batches/route.js` | `GET`, `POST`, `PUT` | `lab_batch_*` | `lab_batch_*` | Yes | Yes | Yes |
| API (HOD) | `src/app/api/staff/hod/lab-batches/preview/route.js` | `POST` | `students` | None | Yes | Yes | Preview only |
| API (HOD) | `src/app/api/staff/hod/timetable-instances/[id]/entries/route.js` | `POST`, `DELETE` | `timetable_instances`, `branch_timetable`, `staff_accounts` | `branch_timetable`, `timetable_slot_faculty` | Yes (0..2) | — | Yes |
| API (HOD) | `src/app/api/staff/hod/timetable/route.js` | `GET`, `POST`, `DELETE` | `branch_timetable`, `syllabus_subjects` | `branch_timetable` | **No** (legacy endpoint lacks `batch_number`) | No | — |
| API (HOD) | `src/app/api/staff/hod/attendance-analytics/route.js` | `GET` | `students`, `student_attendance`, `faculty_subject_assignments` | None | **No** | No | No |
| API (Faculty) | `src/app/api/staff/faculty/students/route.js` | `GET` | `faculty_subject_assignments`, `students`, `lab_batch_*` | None | Yes (when `batch=1|2` passed) | Yes (SQL `EXISTS` on `PUBLISHED`) | Yes |
| API (Faculty) | `src/app/api/staff/faculty/my-timetable/route.js` | `GET` | `branch_timetable`, `timetable_instances`, `timetable_slot_faculty` | None | Yes | — | — |
| API (Faculty) | `src/app/api/staff/faculty/attendance/session/route.js` | `GET`, `POST`, `DELETE` | `attendance_sessions`, `faculty_subject_assignments` | `attendance_sessions` | Partial (❌ `DELETE` ignores batch; ❌ uses raw `assignment_id`) | Partial | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/route.js` | `POST`, `DELETE` | `faculty_subject_assignments`, `attendance_sessions`, `student_attendance` | `attendance_sessions`, `student_attendance` | Partial (`POST` writes `batch_number` but doesn't validate roster or set `allocation_id`; ❌ `DELETE` ignores batch) | **No** | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/status/route.js` | `GET` | `student_attendance`, `attendance_sessions`, `attendance_session_logs` | None | **No** | **No** | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/bulk-sync/route.js` | `POST` | `faculty_subject_assignments`, `attendance_sessions` | `attendance_sessions`, `student_attendance` | **No** | **No** | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/full-history/route.js` | `GET` | `student_attendance`, `attendance_sessions`, `academic_calendar` | None | **No** | **No** | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/session/pdf/route.js` | `GET` | `attendance_sessions`, `student_attendance`, `students` | None | Yes (when `batch` passed) | Yes (via `session_id`) | Yes |
| API (Faculty) | `src/app/api/staff/faculty/attendance/export/csv/route.js` | `GET` | `student_attendance`, `attendance_sessions`, `students` | None | **No** | **No** | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/export/pdf/route.js` | `GET` | `student_attendance`, `attendance_sessions`, `students` | None | **No** | **No** | Via `assignment_id` |
| API (Faculty) | `src/app/api/staff/faculty/attendance/reuse/eligible-sessions/route.js` | `GET` | `attendance_sessions`, `faculty_subject_assignments` | None | Yes | Yes | Cohort-wide |
| API (Faculty) | `src/app/api/staff/faculty/attendance/reuse/session-data/route.js` | `GET` | `attendance_sessions`, `student_attendance`, `students` | None | Partial (checks batch mismatch, ❌ roster fallback ignores destination batch) | **No** (returns whole-cohort `missing_students`) | Cohort-wide |
| API (Faculty) | `src/app/api/staff/faculty/attendance/disputes/route.js` & `[id]/route.js` | `GET`, `PUT` | `student_attendance_disputes`, `attendance_sessions` | `student_attendance_disputes`, `student_attendance` | Partial (`GET` subquery lacks `batch_number` match via `session_id`) | Via `session_id` | Yes |
| API (Student) | `src/app/api/student/attendance/active-sessions/route.js` | `GET` | `attendance_sessions`, `lab_batch_*` | None | Partial (❌ missing `status='PUBLISHED'`) | Yes | Yes |
| API (Student) | `src/app/api/student/attendance/verify/route.js` | `POST` | `attendance_sessions`, `lab_batch_*`, `student_attendance` | `attendance_session_logs`, `student_attendance` | **Broken** (❌ allows `allocation.length===0`; ❌ missing `PUBLISHED`; ❌ no `session_id`) | **Fails Open** | Yes |
| API (Student) | `src/app/api/student/timetable/route.js` | `GET` | `branch_timetable`, `timetable_instances`, `lab_batch_*` | None | Partial (❌ first `EXISTS` omits year/branch/sem) | Yes | Yes |
| API (Student) | `src/app/api/student/academic-info/route.js` | `GET` | `syllabus_structure`, `attendance_sessions`, `lab_batch_*` | None | Partial (❌ missing `status='PUBLISHED'`) | Yes | Yes |
| UI (Faculty/HOD) | `src/app/staff/faculty/lab-allocations/page.js` | `LabBatchAllocationsPage` | `/api/staff/hod/lab-batches*` | `/api/staff/hod/lab-batches` | Yes (1..2) | — | Yes |
| UI (Faculty/HOD) | `src/components/timetable/SlotEditorModal.js`, `UniversalTimetable.js` | `SlotEditorModal`, `UniversalTimetable` | `entries` | `/entries` | Yes (0..2) | — | Yes |
| UI (Faculty) | `src/context/FacultyAttendanceContext.js`, `AttendanceSheet.js`, `MobileAttendanceSheet.js` | `FacultyAttendanceProvider`, `AttendanceSheet`, `MobileAttendanceSheet` | `/students`, `/status`, `/session` | `/attendance`, `/session` | **Broken** (`cycleStudentStatus`, `confirmBulkAttendance`, `status`, `cacheKey`, `MobileAttendanceSheet`, `ReuseAttendanceModal`) | Partial | Yes |
| UI (Faculty) | `src/components/staff/faculty/AttendanceHistoryViewer.js` | `AttendanceHistoryViewer` | `/full-history` | `/topic` | **Broken** (`full-history` drops `batch_number`) | No | Via `assignment_id` |

---

## 4. Database & Migration Audit (Phase 3, Read-Only)

Inspection performed against confirmed testing database `college_db` (`8.0.11-TiDB-v8.5.3-serverless`):

### Schema & Index Findings
- `lab_batch_allocations`: PK `id`, `UNIQUE KEY uq_lab_allocation_version (academic_year, branch, semester, subject_code, version)`, `KEY idx_lba_cohort (branch, semester, academic_year)`, `KEY idx_lba_active (academic_year, branch, semester, subject_code, status)`. Has fixed `batch_1_name` and `batch_2_name` columns.
- `lab_batch_students`: PK `id`, `UNIQUE KEY uq_allocation_student (allocation_id, student_id)`, FK `fk_lbs_allocation -> lab_batch_allocations(id) ON DELETE CASCADE`, FK `fk_lbs_student -> students(id) ON DELETE CASCADE`. Prevents a student from appearing in multiple batches within the **same** allocation version.
  - **Gap 1 (Single Active `PUBLISHED` Constraint):** There is no DB-level unique constraint preventing two `PUBLISHED` rows for the same `(academic_year, branch, semester, subject_code)`. Additionally, `LabBatchAllocationService.saveAllocation()` only archives prior `PUBLISHED` rows inside `if (existingPublished && !saveAsDraft && targetVersion === existingPublished.version + 1)`, which leaves **two concurrent `PUBLISHED` rows** if an existing `DRAFT` is auto-published when a `PUBLISHED` row exists.
  - **Gap 2 (Academic Period Identification):** `lab_batch_allocations` identifies period by integer `academic_year` + integer `semester` (`1..8`), with **no FK to `semesters.id`** (`semesters` tracks `academic_year`, odd/even `semester` `1 | 2`, `start_date`, `end_date`). Existing `isSemesterActive(academic_year, semNum)` maps `semNum` via `((semNum - 1) % 2) + 1`, but returns `false` if no `semesters` row exists for that term — meaning `semesters` table absence alone cannot be treated as "period ended", and `semesters` row presence + `isAcademicYearLocked()` / period dates must be checked carefully.
  - **Gap 3 (Session Allocation Provenance):** `attendance_sessions.allocation_id` exists in schema (nullable FK `-> lab_batch_allocations.id ON DELETE SET NULL`), **but `POST /api/staff/faculty/attendance` never populates `allocation_id`**, and `POST /api/student/attendance/verify` creates `student_attendance` rows without referencing `session_id` (`student_attendance.session_id` stays `NULL` in self-verify). Thus historical period/version provenance is incomplete at write time.
- `branch_timetable`: `batch_number tinyint NOT NULL DEFAULT '0'`, `UNIQUE KEY uq_timetable_slot_batch (branch, semester, day_of_week, period_number, academic_year, batch_number)`. Allows Batch 1 and Batch 2 to share `(day_of_week, period_number)` or occupy separate slots.
- `attendance_sessions`: `batch_number tinyint NOT NULL DEFAULT '0'`, `allocation_id int DEFAULT NULL`, `UNIQUE KEY uq_assignment_session_slot_batch (assignment_id, attendance_date, session_number, batch_number)`. Allows Batch 1 and Batch 2 to have separate `attendance_sessions` on the same `(assignment_id, date, session_number)`.
- `student_attendance`: `session_id int DEFAULT NULL`, `UNIQUE KEY uq_student_attendance (student_id, assignment_id, date, session)`, `UNIQUE KEY uq_session_student (session_id, student_id)`, FK `fk_sa_session -> attendance_sessions(id) ON DELETE CASCADE`.
  - **Gap:** If a student were ever legitimately moved between Batch 1 and Batch 2 and both batches ran in the same `session_number` on the same `date` (e.g., an anomalous double-mark), `uq_student_attendance (student_id, assignment_id, date, session)` has no `batch_number`, though normally a student only attends one batch per `(date, session)`. More importantly, `student/attendance/verify/route.js` inserts into `student_attendance` **without** `session_id`, relying on `uq_student_attendance` instead of `uq_session_student`.

### Observed Testing DB Aggregate Data (`college_db`)
- Batch tables present: `lab_batch_allocations`, `lab_batch_students`, `lab_batch_allocation_audit_logs` (3 tables).
- `lab_batch_allocations` count: **0**
- `lab_batch_students` count: **0**
- `lab_batch_allocation_audit_logs` count: **0**
- `timetable_slot_faculty` count: **0**
- `branch_timetable` rows: **9** total — all **9** have `batch_number = 0` (0 lab-batch timetable slots).
- `attendance_sessions` rows: **13** total — all **13** have `batch_number = 0` and `allocation_id = NULL` (including 2 sessions for `PCS-702DSL` Data Science Tools Lab, CSD Sem 7, recorded as whole-class `batch_number = 0`).
- `student_attendance` rows: **758** total — 0 rows with `session_id IS NULL`, 0 missing FK sessions.
- `faculty_subject_assignments` rows: **13** total — **0** rows for ECE PPS Lab (`ESC103L`, which exists in `syllabus_structure` / `syllabus_subjects` for ECE Sem 2 as `subject_type = 'lab'`).
- Active students in `students`: **1,285** total (**1,275** Regular `YY567TBBSS`, **10** Lateral `YY567BBSSL`).

---

## 5. Batch Model & Roll-Number Analysis (Phase 4)

The existing codebase implements a **Hybrid Model**:
- **Persisted Source of Truth = Explicit Student Membership (`lab_batch_students` linked to `lab_batch_allocations`)**:
  - Every `lab_batch_allocations` record is scoped to `(academic_year, branch, semester, subject_code, version)`.
  - Students are explicitly stored by `student_id` + `batch_number` (`1` or `2`).
  - Therefore, non-contiguous roll numbers, variable batch sizes (e.g., 25 vs 30), subject-specific batch boundaries, and Regular + Lateral students are supported at the **persistence** layer without roll-number arithmetic at attendance time.
- **Configuration Helper = Optional Range Parser (`LabBatchAllocationService.parseRangeToStudentIds`)**:
  - Used only during preview in `/staff/faculty/lab-allocations` to pre-populate `batch1StudentIds` / `batch2StudentIds` before saving explicit rows.
  - Supports `R1-R30`, `L1-L10`, `1-30`, single serials, and exact roll numbers.
  - **Important Behavioral Pitfall**: Entering unprefixed `1-30` matches BOTH Regular serial `01-30` (`YY567T1501`) AND Lateral serial `01-30` (`YY5671501L`) because `extractSerial` extracts `serial` from the last two digits before `L` for lateral students! HODs must use `R1-R30` / `L1-L10` prefixes (or manual selection) to avoid mixing Regular and Lateral serial `01` into Batch 1 when Batch 2 is intended for Lateral students. The UI placeholder (`e.g. 1-30 or 01-30` / `e.g. 31-66`) does **not** warn users about `R`/`L` prefixing.

---

## 6. Practical Timetable & Faculty Assignment Analysis (Phase 5)

1. **Disconnection between `faculty_subject_assignments`, `branch_timetable`, and `lab_batch_allocations`**:
   - `faculty_subject_assignments` maps `(staff_account_id, subject_code, branch, course_semester, academic_year)` with **no** `batch_number`.
   - `branch_timetable` maps `(branch, semester, day_of_week, period_number, batch_number)` to `(subject_code, faculty_id, room_no)`.
   - `timetable_slot_faculty` supports co-instructors per slot, **but** `POST /api/staff/hod/timetable-instances/[id]/entries` only checks faculty conflicts against `branch_timetable.faculty_id` (`entries/route.js:90-119`), ignoring `timetable_slot_faculty` co-instructors.
2. **Same-faculty Batch 1 + Batch 2 concurrency**:
   - Conflict check in `entries/route.js:91-118` rejects assigning the **same** `faculty_id` to Batch 1 and Batch 2 during the same `(day_of_week, period_number)` (`existingSlotId` differs because `batch_number` differs). Different faculty must be assigned if Batch 1 and Batch 2 run simultaneously, or Batch 1 and Batch 2 must occupy different periods/days if taught by the same faculty.
3. **Whole-class vs batch replacement**:
   - `entries/route.js:153-168` automatically deletes `batch_number != 0` slots when saving `batch_number = 0`, and deletes `batch_number = 0` when saving `batch_number > 0`.
4. **Legacy `/api/staff/hod/timetable`**:
   - `src/app/api/staff/hod/timetable/route.js` does not handle `batch_number` at all (defaults to `0`).
5. **Faculty cannot be restricted to their assigned batch**:
   - Because `faculty_subject_assignments` has no batch scope and `GET /api/staff/faculty/students` / `POST /api/staff/faculty/attendance` do not cross-check `branch_timetable` batch ownership, any faculty assigned to a lab subject can view and submit attendance for Whole Class, Batch 1, or Batch 2.

---

## 7. Attendance Session Lifecycle & UI Audit (Phases 6 & 7)

### Trace of Failure Mechanisms During Practical Attendance

1. **Desktop Faculty Flow (`AttendanceSheet.js` + `FacultyAttendanceContext.js`)**:
   - Faculty opens `/staff/faculty/attendance/[assignmentId]/take/manual` (or `gps` / `qr`).
   - If `isLabSubject` matches string heuristic (NOT `subject_type === 'lab'`), `SubjectIdentityPanel` shows `Whole Class`, `Batch 1`, `Batch 2`.
   - Clicking `Batch 1`:
     - `fetchBaseStudents()` calls `GET /api/staff/faculty/students?assignment_id=X&base=1&batch=1`. If a `PUBLISHED` allocation exists, `baseStudents` contains only Batch 1 students. If **no** allocation exists, `baseStudents` is `[]` (no warning banner is shown!).
     - `fetchAttendanceStatus()` runs `GET /api/staff/faculty/attendance/status?assignment_id=X&date=...&session=...` (**missing `&batch=1`**) and caches under `${date}-${session}` (**missing `selectedBatch`**). If Batch 2 was already marked for that date/session, Batch 2 statuses & verified IDs bleed into cache/UI.
     - Clicking **All P** (`confirmBulkAttendance`) or tapping an individual student (`cycleStudentStatus`) calls `POST /api/staff/faculty/attendance` **without `batch_number`**! The API defaults `batch_number = 0` and creates/updates a **Whole Class** (`batch_number = 0`) session containing only Batch 1's students!
     - Clicking **Save Attendance** (`handleSaveAttendance`) sends `batch_number: selectedBatch`, **except** `selectedBatch` is missing from `handleSaveAttendance`'s `useCallback` dependency list (`line 709`) and `useEffect` at line 959 doesn't reset `reusedSessionInfo` on `selectedBatch` change.
     - Clicking **Delete Session** (`handleDeleteAttendance`) calls `DELETE /api/staff/faculty/attendance?...` **without `batch`**, wiping **both Batch 1 and Batch 2** records for that date/session!
2. **Mobile Faculty Flow (`MobileAttendanceSheet.js`)**:
   - `MobileSubjectIdentityPanel` has **no batch selector** (`Whole Class / Batch 1 / Batch 2`). `selectedBatch` stays stuck at `0`, so mobile faculty ALWAYS see and mark the entire class as `batch_number = 0`.
3. **GPS Self-Verification Flow (`session/route.js` + `active-sessions/route.js` + `verify/route.js`)**:
   - `POST /api/staff/faculty/attendance/session` creates the session on raw `assignment_id`, while `POST /api/staff/faculty/attendance` writes `submitted_at` on canonical `targetAssignmentId` — creating split session rows when multiple faculty co-teach a lab!
   - `POST /api/student/attendance/verify` fails **open** when `allocation.length === 0`, allowing any unallocated student (or student in a DRAFT allocation) to verify into a Batch 1 session. It also omits `session_id` when inserting into `student_attendance`.
4. **History & Export Flow (`full-history`, `AttendanceHistoryViewer`, `export/csv`, `export/pdf`)**:
   - `full-history` merges Batch 1 and Batch 2 on the same `(date, session)` and drops `batch_number`.
   - `export/csv` and `export/pdf` merge Batch 1 and Batch 2 columns and backfill missing cells with `'ABSENT'` across the **entire class cohort**, corrupting every batch student's attendance percentage in official PDF/CSV registers.

---

## 8. Security & Data-Integrity Findings (Phase 9)

| ID | Severity | Vulnerability / Integrity Gap | Location |
|---|---|---|---|
| SEC-LB-01 | **P0** | **Batch Verification Fail-Open**: Unallocated student (`allocation.length === 0`) or student in DRAFT allocation can verify GPS/PIN attendance for Batch 1/2. | `src/app/api/student/attendance/verify/route.js:100-118` |
| SEC-LB-02 | **P0** | **No Server-Side Roster Enforcement on Submission**: `POST /api/staff/faculty/attendance` accepts arbitrary `student_id`s from other batches/cohorts in `attendance_data` without checking `lab_batch_students` membership when `batch_number > 0`. | `src/app/api/staff/faculty/attendance/route.js:154-228` |
| SEC-LB-03 | **P0** | **Cross-Batch Destructive Delete**: `DELETE /api/staff/faculty/attendance` deletes `student_attendance` for all batches on `(assignment_id, date, session)` without `batch_number` or `session_id` scoping. | `src/app/api/staff/faculty/attendance/route.js:386-411` |
| SEC-LB-04 | **P1** | **Unpublished Allocation Leak**: `student/attendance/active-sessions`, `student/academic-info`, `AttendanceService.getStudentSubjectAttendance`, and `UnifiedAttendanceRepository` read `DRAFT`/`ARCHIVED` `lab_batch_allocations` because `status = 'PUBLISHED'` is missing. | Multiple routes/services |
| SEC-LB-05 | **P1** | **Cross-Subject Timetable Leak Risk**: `student/timetable/route.js` first `EXISTS` clause matches `lba.subject_code` without `academic_year`, `branch`, `semester`. | `src/app/api/student/timetable/route.js:110-117` |
| SEC-LB-06 | **P1** | **Missing Faculty-to-Batch Authorization**: Any faculty assigned to the subject can submit attendance for another faculty's batch or whole class. | `students/route.js`, `attendance/route.js`, `session/route.js` |
| OK | Info | **SQL Parameterization**: All inspected queries use Drizzle ORM parameterized bindings (`eq`, `and`, `inArray`, `sql` template tags). No raw string SQL interpolation found. | Verified across all inspected files |

---

## 9. Reproduced Defects & Test Matrix (Phase 8)

Synthetic reproduction tests were executed via Vitest in an isolated scratch harness (`/home/admino/.gemini/antigravity-cli/brain/498832c7-c2b0-447c-b3ca-ca338051ad74/scratch/repro_lab_batch.test.js` & `repro_routes.test.js`) against actual repository services and route handlers with synthetic data (no real student records or DB writes).

| Test | Scenario | Result | Observed Evidence / Root Cause |
|---|---|---|---|
| T01 | Whole-class practical | **PARTIAL / PASS (Backend)** | `students/route.js` returns cohort when `batch` omitted; `attendance/route.js` writes `batch_number=0`. Fails when subject is misclassified by heuristic (`PW3111EC`). |
| T02 | Subject A, Batch 1 | **FAIL** | `students/route.js` filters Batch 1, **but** `FacultyAttendanceContext` `cycleStudentStatus`/`confirmBulkAttendance` save `batch_number=0`; `status` returns all batches; `MobileAttendanceSheet` has no batch selector. |
| T03 | Subject A, Batch 2 | **FAIL** | Same as T02; plus `DELETE /attendance` wipes Batch 1 too, and `export/csv`/`pdf` mark Batch 2 absent on Batch 1 sessions. |
| T04 | Subject B different boundaries | **PASS (Allocation)** | `LabBatchAllocationService.previewBatchAllocation` & `saveAllocation` scope allocations per `subject_code` (verified in synthetic test: `R1-R30` vs `R1-R25`). |
| T05 | Same student different batches across 2 subjects | **PASS (Service) / PARTIAL** | `lab_batch_allocations` & `getStudentBatch` are keyed by `subject_code`; `student/timetable` lacks `year/branch/sem` in `EXISTS` subquery. |
| T06 | Non-contiguous roll numbers | **PASS (Allocation)** | Explicit `lab_batch_students` membership + `extractSerial` handles gaps (`01, 03, 25`) without array-index fallback. |
| T07 | Missing batch configuration | **FAIL** | `students/route.js` silently returns `[]` on `batch=1` with HTTP 200 and no warning; `student/attendance/verify` **fails open** (HTTP 200!) when `allocation.length === 0` (reproduced!). |
| T08 | Student moved to another batch | **FAIL (Policy Violation)** | Confirmed rule **prohibits** mid-period Batch 1 ↔ Batch 2 transfers, yet `saveAllocation`/`publishAllocation`/`lab-batches/route.js` & `/staff/faculty/lab-allocations` UI allow overwriting a `PUBLISHED` allocation mid-period AND can create duplicate `PUBLISHED` rows. Cross-period history also breaks because `POST /attendance` never stores `allocation_id`, `AttendanceService`/`academic-info`/`active-sessions` omit `status='PUBLISHED'`, and `UnifiedAttendanceRepository`/`StreakService` fall back cross-period (`studentBatchBySubject`). |
| T09 | Duplicate allocation | **PASS (Schema)** | `uq_allocation_student (allocation_id, student_id)` and `uq_lab_allocation_version` prevent duplicates within an allocation; `saveAllocation` uses `Set` + transaction. |
| T10 | Overlapping batch membership | **PASS** | `previewBatchAllocation` throws `matched in both Batch 1 and Batch 2`; `saveAllocation` throws `assigned to both Batch 1 and Batch 2` (reproduced!). |
| T11 | Faculty opens another subject's batch | **PARTIAL** | Unauthorized across *different* subjects (`403` in `students/route.js`); **FAILS** to isolate Batch 1 faculty from Batch 2 of the *same* subject (no faculty-batch mapping). |
| T12 | Attendance submitted twice | **PASS (Within Batch)** | `onDuplicateKeyUpdate` on `(student_id, assignment_id, date, session)` updates row cleanly without duplicates; `session` uniqueness uses `(assignment_id, attendance_date, session_number, batch_number)`. |
| T13 | Batch timetable changed | **PASS (Historical)** | `attendance_sessions` stores `attendance_date`, `session_number`, `batch_number` independently of `branch_timetable` rows. |
| T14 | Regular student | **PARTIAL** | `YY567TBBSS` supported in `cohort-sql.js` & `extractSerial`; attendance fails due to T02/T03/T17 code bugs. |
| T15 | Lateral-entry student | **PARTIAL (Pitfall)** | `YY567BBSSL` supported in `cohort-sql.js` & `extractSerial`; **pitfall**: unprefixed range `1-30` mixes Lateral `01L` with Regular `01` unless `L1-L10` / `R1-R30` prefix is used (reproduced!). |
| T16 | Two concurrent session requests | **PARTIAL / FAIL** | DB `uq_assignment_session_slot_batch` supports concurrent Batch 1 & Batch 2 at same `(date, session_number)`, **but** `status/route.js`, `full-history/route.js`, `export/csv`, `export/pdf`, `DELETE /attendance`, `DELETE /session`, `updateLectureTopic` collapse or collide on `(assignment_id, date, session)`! |
| T17 | Attendance reports and exports | **FAIL** | Reproduced: `export/csv` & `export/pdf` merge Batch 1 (`2026-11-03 S1`) and Batch 2 (`2026-11-04 S1`), reporting `2 Total, 1 Present, 1 Absent, 50%` for both Batch 1 and Batch 2 students who had 100% attendance! |
| T18 | Batch size differs from 30 | **PASS (Service)** | No hardcoded 30 in `LabBatchAllocationService` or `students/route.js`; arbitrary batch sizes (e.g., 25 vs 35) work. |

---

## 10. Confirmed Institutional Rule — Practical/Lab Batch Immutability

> **Settled Institutional Rule (Confirmed by Owner):** A student assigned to **Batch 1** for a particular lab/practical subject must remain in **Batch 1** until that subject's academic year/academic period ends. The student must **not** be transferred to **Batch 2** during that active period. The same rule applies to **Batch 2**. This rule is **subject-specific**: a student's batch in one practical subject does not determine their batch in another practical subject, and a new academic period begins with a new allocation/version while preserving all prior allocations, sessions, records, percentages, and exports.

### Current Code vs Confirmed Immutability Rule
| Layer | Current Behavior | Immutability Gap | Required Enforcement |
| :--- | :--- | :--- | :--- |
| **Allocation Write API (`POST /api/staff/hod/lab-batches`, `LabBatchAllocationService`)** | `saveAllocation()` and `publishAllocation()` unconditionally let HOD/faculty create `version + 1` over a `PUBLISHED` allocation during an active semester and move any student between Batch 1 and Batch 2 (`LB-017`). `DRAFT` auto-publish path can also leave 2 concurrent `PUBLISHED` rows. | Mid-period Batch 1 ↔ Batch 2 mutation is allowed; UI (`lab-allocations/page.js`) exposes transfer arrows (`→ B2`, `← B1`) even on `PUBLISHED` allocations. | Once an allocation is `PUBLISHED` for an active `(academic_year, branch, semester, subject_code)` period, **reject mid-period batch reassignment** (`409 Conflict` / domain error) on `saveAllocation`, `publishAllocation`, `POST /hod/lab-batches`, and disable/lock transfer controls in UI. Allow `DRAFT` edits only **before** publication for that period, and keep separate `(academic_year, semester)` periods independent. |
| **DB Schema (`lab_batch_allocations`)** | Unique index is `(academic_year, branch, semester, subject_code, version)`; no unique constraint enforces at most one `PUBLISHED` allocation per `(academic_year, branch, semester, subject_code)`; no `semester_id` FK links directly to `semesters`. | Concurrent transactions or bugs (such as `DRAFT` auto-publish) can produce 2 `PUBLISHED` allocations for the same subject + period. | **Proposed Minimal Schema Safeguard (Awaiting Owner Approval):** Add a generated/maintained nullable column `published_scope_key` (populated ONLY when `status = 'PUBLISHED'`, `NULL` when `DRAFT`/`ARCHIVED`) with `UNIQUE INDEX uq_published_lab_allocation (published_scope_key)` on `lab_batch_allocations` — guaranteeing at the TiDB/MySQL engine level that only **one** `PUBLISHED` allocation can exist per `(academic_year, branch, semester, subject_code)`. Optionally add nullable `semester_id INT NULL REFERENCES semesters(id)` if DB-level period identity must bind to institutional `semesters` rows. |
| **Period Boundary Check** | `lab_batch_allocations` stores integer `academic_year` and `semester` (`1..8`), while `semesters` stores `(academic_year, semester 1|2, start_date, end_date)` and `isSemesterActive()` returns `false` when no `semesters` row exists. | Checking `isSemesterActive() === true` alone would fail open if `semesters` lacks a row for the current year, whereas institutional academic-year lock uses `isAcademicYearLocked()`. | Treat a `PUBLISHED` `(academic_year, branch, semester, subject_code)` allocation as immutable upon publication for that term unless superseded by a new period `(academic_year, semester)` (and enforce `isAcademicYearLocked()` protection), without inventing arbitrary dates. |
| **Attendance Recording & Verification** | `POST /attendance` omits `allocation_id`; `verify/route.js` omits `session_id` and fails open when `allocation.length === 0`; `bulk-sync` & `idb-attendance` lack `batch_number`. | Offline sync, bulk sync, direct API requests, or UI cache bugs could post Batch 1 students to Batch 2 or omit allocation provenance. | Resolve the active period's `PUBLISHED` `lab_batch_allocations.id`, verify membership server-side against `lab_batch_students`, reject mismatches (`403`/`400`), persist `allocation_id` on `attendance_sessions`, and persist `session_id` on `student_attendance`. |
| **History, Percentages & Exports** | `UnifiedAttendanceRepository` / `StreakService` have cross-cohort fallback `studentBatchBySubject.get(subject_code)` (`LB-018`); `AttendanceService`, `academic-info`, & `active-sessions` omit `status = 'PUBLISHED'`; `export/csv` & `export/pdf` omit `batch_number`. | New period allocations can bleed backward into prior period analytics/exports. | Remove cross-period `studentBatchBySubject` fallback (`LB-018`); key analytics by `(academic_year, branch, semester, subject_code)` or exact `session.allocation_id`; preserve immutable session/record links across periods. |
| **Exceptional Correction Workflow** | `lab_batch_allocation_audit_logs` supports `CREATED`, `UPDATED`, `PUBLISHED`, `ARCHIVED` actions, **with no correction/exception mechanism or approval workflow**. | An administrator/HOD needing an exceptional clerical fix would either be blocked or bypass rules. | **Do NOT implement an ordinary transfer feature.** Keep published period allocations locked by default; require explicit owner confirmation on who (if anyone, e.g., Super Admin only) may execute an audited correction workflow (`CORRECTION` audit log reason + immutable historical sessions retained). |

---

## 11. Minimal Phased Implementation Plan (Post-Approval Only)

> **Constraint:** No code changes or migrations have been made in this audit phase. Implementation proceeds only after owner review and confirmation of open policy/schema decisions below.

### Phase A — Zero-Migration Code Fixes (P0 / P1 Isolation + Server Immutability)
1. **Enforce Period Batch Immutability (`LabBatchAllocationService.js`, `hod/lab-batches/route.js`, `/staff/faculty/lab-allocations/page.js`)**:
   - Fix `saveAllocation()` `DRAFT` + `autoPublish` bug so concurrent `PUBLISHED` rows cannot be created.
   - Enforce server-side rejection (`409 Conflict`) when attempting to change a student's `batch_number` (`1` ↔ `2`) or republish/overwrite an existing `PUBLISHED` allocation for the same `(academic_year, branch, semester, subject_code)` during an active period.
   - Update `/staff/faculty/lab-allocations/page.js` to display a **"Published & Locked for Academic Period"** badge and disable `→ B2`, `← B1`, `Split 50/50`, `Calculate & Apply Ranges`, and `Publish` once `status === 'PUBLISHED'`.
   - Ensure distinct academic periods (`academic_year`, `semester`) create independent allocation records without altering prior period allocations or historical attendance.
2. **Fix Frontend Batch State Wiring & Mobile Parity (`FacultyAttendanceContext.js`, `AttendanceSheet.js`, `MobileAttendanceSheet.js`, `ReuseAttendanceModal.js`, `AttendanceHistoryViewer.js`, `src/lib/idb-attendance.js`)**:
   - Pass `selectedBatch` in `cycleStudentStatus`, `confirmBulkAttendance`, `status` polling, `cacheKey`, and `useEffect` dependencies (`LB-001`).
   - Add batch selector (`Whole Class / Batch 1 / Batch 2`) + unconfigured-batch warning + fail-closed UX to `MobileAttendanceSheet.js` (`LB-004`).
   - Propagate `batch_number` through `ReuseAttendanceModal`, `AttendanceHistoryViewer`, and IndexedDB offline records (`LB-008`, `LB-011`).
3. **Fix Backend Session, Roster, Verify, History & Export Isolation**:
   - Enforce `status = 'PUBLISHED'` + exact cohort scoping `(academic_year, branch, semester, subject_code)` across all 4 `lab_batch_allocations` queries (`LB-009`) and remove cross-period `studentBatchBySubject` fallback in `UnifiedAttendanceRepository.js` / `StreakService.js` (`LB-018`).
   - Scope `status/route.js`, `POST/DELETE /attendance/route.js`, `session/route.js`, `bulk-sync/route.js`, and `updateLectureTopic` by `batch_number`; enforce server-side `lab_batch_students` roster membership check; populate `attendance_sessions.allocation_id` (`LB-002`, `LB-003`, `LB-007`, `LB-010`, `LB-011`).
   - Fix `POST /api/student/attendance/verify` fail-open bug (`LB-006`) and store `session_id` on self-verified `student_attendance` rows.
   - Add explicit `batch` parameter/filtering and batch header labeling to `full-history/route.js`, `export/csv/route.js`, and `export/pdf/route.js` (`LB-005`, `LB-008`).
   - Align `isLabSubject` (`academic-utils.js`, `FacultyAttendanceContext.js`) with `syllabus_subjects.subject_type` (`LB-012`), fix `student/timetable/route.js` `EXISTS` scoping (`LB-013`), and fix `AttendanceCalculationService.js` batch denominators (`LB-014`).

### Phase B — Minimal Schema Safeguards (Requires Explicit Owner Approval Before Generating Migration)
- **Option B1 (Recommended Minimal Immutability Guard — `lab_batch_allocations` only):** Add nullable generated/maintained column `published_scope_key VARCHAR(120)` populated via `CONCAT(academic_year, ':', branch, ':', semester, ':', subject_code)` **only when `status = 'PUBLISHED'`** (set `NULL` on `DRAFT`/`ARCHIVED`), backed by `UNIQUE INDEX uq_published_lab_allocation (published_scope_key)`, plus optional nullable `semester_id INT NULL REFERENCES semesters(id)`. Keeps all existing student/attendance rows untouched (`0` destructive changes).
- **Option B2 (Future Multi-Batch Generalization — Only if >2 Batches Required):** Add normalized `lab_batch_groups` table instead of `batch_1_name` / `batch_2_name` fixed columns (`LB-015`).

### Phase C — Required Regression Tests (Prior to Merge)
Add automated unit & integration regression tests proving:
1. Batch 1 membership cannot be changed to Batch 2 (via UI action, republish, bulk sync, or direct API) during an active academic period.
2. Batch 2 membership cannot be changed to Batch 1 during an active academic period.
3. Attendance submission (`POST /attendance`, `bulk-sync`, `student/verify`) is rejected for any student not in the session's batch roster.
4. A new academic period (`academic_year` or `semester`) can publish a different batch allocation without altering the previous period's `lab_batch_allocations` or `lab_batch_students`.
5. Historical attendance sessions, percentages, history endpoints, and CSV/PDF exports remain identical after a new period's allocation is published.
6. Unauthorized roles (non-HOD / unauthorized faculty / student) cannot bypass the batch allocation or immutability rules (`401`/`403`).

---

## 12. Fixed vs Unresolved Issues & Settled Rules vs Owner Decisions

### Fixed Issues
- **None in this audit.** Per Phase 11 & Phase 18 instructions, this deliverable completes the read-only investigation and failure reproduction first without altering repository code or database state.

### Unresolved Issues Inventory (Summary — Aligned to `LB-001`..`LB-018` in `LAB_BATCH_INVESTIGATION_FORM.md`)
- **P0 (`LB-001`..`LB-006`, `LB-017`)**: `FacultyAttendanceContext` missing `batch_number` in `cycleStudentStatus`/`confirmBulkAttendance`/`cacheKey`/`status`/deps (`LB-001`); `status/route.js` batch-blind (`LB-002`); `DELETE /attendance` wiping all batches (`LB-003`); `MobileAttendanceSheet` missing batch selector (`LB-004`); `export/csv` & `export/pdf` corrupting batch registers (`LB-005`); `student/attendance/verify` fail-open when `allocation.length === 0` (`LB-006`); mid-period Batch 1 ↔ Batch 2 transfers & `DRAFT` auto-publish duplicate `PUBLISHED` bug violating confirmed immutability rule (`LB-017`).
- **P1 (`LB-007`..`LB-015`, `LB-018`)**: `POST /attendance` missing roster membership check & `allocation_id` population (`LB-007`); `full-history` & `AttendanceHistoryViewer` dropping `batch_number` (`LB-008`); missing `status = 'PUBLISHED'` in 4 queries (`LB-009`); `session/route.js` raw `assignment_id` mismatch & `DELETE` wiping all batches (`LB-010`); `ReuseAttendanceModal`/`bulk-sync`/`idb-attendance`/`updateLectureTopic` missing batch isolation (`LB-011`); `isLabSubject` ignoring `syllabus_subjects.subject_type` (`LB-012`); `student/timetable` incomplete `EXISTS` scope (`LB-013`); `AttendanceCalculationService` & HOD analytics ignoring batch denominators (`LB-014`); `lab_batch_allocations` / timetable schemas capped at 2 batches (`LB-015`); cross-period `studentBatchBySubject` fallback bleed (`LB-018`).
- **P2 (`LB-016`)**: Missing `meta.batch_configured` warning when unconfigured & missing `R`/`L` range-prefix guidance in `/staff/faculty/lab-allocations` UI; testing DB (`college_db`) has zero configured lab batches or ECE PPS Lab assignments.

### Confirmed Institutional Rules (Settled — No Longer Open)
- **Active-Period Batch Immutability:** Confirmed settled by owner. A student assigned to Batch 1 (or Batch 2) for a practical/lab subject must stay in that batch until that subject's academic year/period ends. No ordinary mid-period transfers are permitted; new academic periods create independent versioned allocations while preserving history.

### Decisions Still Requiring User / Institutional Confirmation
1. **Minimal Schema Safeguard Approval (`published_scope_key` & `semester_id`):** Should Phase B add the minimal non-destructive `published_scope_key` unique guard on `lab_batch_allocations` (preventing concurrent duplicate `PUBLISHED` rows at DB level) and optional `semester_id` FK, or enforce solely in application transactions for now?
2. **Exceptional Correction Authorization Policy:** Under the confirmed immutability rule, should an already-`PUBLISHED` period allocation allow **zero** edits under all circumstances, or should only **Super Admin** (with mandatory audit reason and only if no attendance sessions exist yet) have an exceptional correction action?
3. **Late-Admitted / Transfer-In Student Policy (No Batch Yet):** If a new student enters a cohort after the period allocation is `PUBLISHED`, should assigning only that previously unallocated student (`batch = NULL` -> Batch 1 or 2) be permitted without transferring any already-assigned Batch 1/Batch 2 student?
4. **Number of Batches (`> 2` batches?)**: `lab_batch_allocations` currently has `batch_1_name` and `batch_2_name` columns, and Zod schemas cap `batch_number` at `2`. Should we keep `batch_number` (`1..2` for immediate fix) or generalize to `1..N` via schema migration (`LB-015`)?
5. **Same-Faculty Concurrent Batch Teaching & Faculty-to-Batch Lock:** Can one faculty member be scheduled in `branch_timetable` for both Batch 1 and Batch 2 in the *same* `(day_of_week, period_number)`, and should `faculty_subject_assignments` strictly block Faculty A from taking Batch 2's attendance when co-instructors split batches?
6. **Unconfigured Lab Subject Attendance & Testing DB Seeding:** Should Batch 1 / Batch 2 buttons be disabled (`403` fail-closed) until a `PUBLISHED` allocation exists, and should synthetic ECE `ESC103L` PPS Lab test batches be seeded in `college_db` *after* code fixes are approved?

---

## 13. Database Safety Statement

- **No production systems accessed:** Neither production database `kucet_cms` nor production VPS `/var/www/kucet-cms` was accessed at any point.
- **No database writes performed:** Only `SELECT` and `SHOW` queries were executed against testing database `college_db`. Zero `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `ALTER`, `DROP`, or migration commands were run.
- **No existing student records modified:** All 1,285 active student rows, 758 `student_attendance` rows, and 13 `attendance_sessions` rows remain completely untouched.
