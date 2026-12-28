# KUCET CMS — Lab Batch Testing Database (`college_db`) Seeding & Live Verification Report

**Date:** 2026-12-17  
**Target Database Confirmed:** `college_db` on TiDB Serverless (`<tidb-testing-cluster-host>`, `8.0.11-TiDB-v8.5.3-serverless`)  
**Safety Verification:** `SELECT DATABASE() AS db` asserted strictly equal to `'college_db'` before every operation  
**Production Accessed:** **NO** (`kucet_cms` never contacted)  
**Pre-existing Data Modified:** **ZERO** (all real student, staff, assignment, timetable, and attendance rows left completely untouched)

---

## 1. Baseline State Observed in `college_db`

| Table / Scope | Pre-Test Count | Post-Cleanup Count | Notes |
|---|---|---|---|
| `students` (total rows) | `1,285` | `1,285` | `0` real rows matching synthetic `17567T15%`, `1856715%`, or `89567%` patterns |
| `lab_batch_allocations` | `0` | `0` | No pre-existing batch allocations present in `college_db` |
| `lab_batch_students` | `0` | `0` | Verified cleaned cleanly via cascading/explicit ID cleanup |
| `attendance_sessions` | `13` | `13` | All 13 real baseline sessions preserved untouched |
| `semesters` | `1` (`2026-27` Sem `1`) | `1` | Active semester `2026-08-09` to `2027-02-10` preserved untouched |

---

## 2. Synthetic Test Dataset Created & Executed Against TiDB Serverless

An isolated synthetic academic year (`2018-19`, Semesters `3` and `4`, Branch `ECE`, Subject Codes `ESC103L` PPS Lab and `ECC301L` Analog Electronics Lab) was seeded cleanly into `college_db` using valid 10-character KUCET roll formats (`15` = ECE in `src/lib/rollNumber.js`, zero collisions with real data) and completely removed after verification:

1. **Synthetic Staff Accounts (`staff_accounts`, ACTIVE FACULTY)**:
   - `SYNTH-EMP-101` (`SYNTH Assigned Lab Faculty`): Assigned instructor for `ESC103L` (Sem 3 & Sem 4) and `ECC301L` (Sem 3).
   - `SYNTH-EMP-102` (`SYNTH CoInstructor Faculty`): Unassigned faculty to verify ownership `403` rejection.
   - `SYNTH-EMP-103` (`SYNTH ECE HOD Oversight`): Oversight role account to verify non-assigned HOD `403` rejection on mutations while retaining `GET` visibility.
2. **Synthetic Academic Periods (`semesters`, `2018-19`)**:
   - Semester `3`: initially `start_date = 2018-08-01`, `end_date = 2027-12-31` (active relative to server `Clock.now()`), later updated to `2018-12-31` (ended) to verify live `hasSemesterEnded()` rollover.
   - Semester `4`: `start_date = 2028-01-10`, `end_date = 2028-05-30`.
3. **Synthetic ECE Cohort (`students`, non-contiguous Regular + Lateral)**:
   - Regular (`YY567TBBSS`, `studyingYear = 2` -> `17`): `17567T1501`, `17567T1502`, `17567T1503`, `17567T1505` (roll `04` skipped to verify non-contiguous handling).
   - Lateral (`YY567BBSSL`, no `T`, `studyingYear = 2` -> `18`): `185671501L`, `185671502L`.
4. **Synthetic Subject-Specific Variable Batches (`lab_batch_allocations` + `lab_batch_students`)**:
   - `ESC103L` Sem 3 (`PUBLISHED` via concurrent `Promise.allSettled(publishAllocation)` race test): Batch 1 = `[17567T1501, 185671501L]` (size 2); Batch 2 = `[17567T1502, 17567T1503, 17567T1505, 185671502L]` (size 4).
   - `ECC301L` Sem 3 (`PUBLISHED`): flipped boundaries — Batch 1 = `[17567T1502, 185671502L]`, Batch 2 = `[17567T1501, 17567T1503, 17567T1505, 185671501L]`.
   - `ESC103L` Sem 4 (`PUBLISHED` after Sem 3 ended): swapped Batch 1/2 cleanly without affecting Sem 3 history.
5. **Synthetic Concurrent Timetable & Attendance Sessions (`timetable_instances`, `branch_timetable`, `attendance_sessions`, `student_attendance`)**:
   - `branch_timetable`: concurrent `MON` Period `1` rows for `ESC103L` Batch 1 and Batch 2 taught by `SYNTH-EMP-101` in `SYNTH-LAB-1` (`btRows.length = 2`).
   - `attendance_sessions` & `student_attendance`: concurrent `2018-10-10` Session `1` Batch 1 (`allocation_id` populated) + Batch 2 sessions with batch-isolated attendance rows.

---

## 3. Live TiDB Integration Verification Results (`college_db`)

| Check | Result | Observed Evidence |
|---|---|---|
| **DB Identity Guard** | **PASSED** | `VERIFIED_DATABASE: college_db` |
| **CHECK 1 — Cohort Discovery (Regular + Lateral, Non-Contiguous)** | **PASSED** | `LabBatchAllocationService.getCohortStudents` returned `{ total: 6, regular: 4, lateral: 2 }` for `2018-19 ECE Sem 3`. |
| **CHECK 2 — Server-Side Faculty Ownership** | **PASSED** | Unassigned co-instructor (`SYNTH-EMP-102`) & unassigned HOD (`SYNTH-EMP-103`) rejected with `403 FORBIDDEN_ALLOCATION_OWNER`. |
| **CHECK 3 — TiDB `FOR UPDATE` Race & Subject Independence** | **PASSED** | Concurrent `Promise.allSettled([publishAllocation, publishAllocation])` produced strictly `1` `PUBLISHED` row for `ESC103L`; `ECC301L` maintained independent batch memberships. |
| **CHECK 4 — Active Immutability & Real `Date` Rollover** | **PASSED** | Active Sem 3 Batch 1↔2 move blocked `409 ALLOCATION_LOCKED_FOR_PERIOD`; early Sem 4 blocked `409 PRIOR_SEMESTER_STILL_ACTIVE`. Caught and fixed real `mysql2` `Date` parsing bug in `hasSemesterEnded()`, after which updating Sem 3 `end_date = '2018-12-31'` unlocked Sem 4 (`Batch 2`) while Sem 3 stayed `Batch 1`. |
| **CHECK 5 — Batch-Scoped Attendance Calc & Streak Dataset** | **PASSED** | `AttendanceCalculationService.calculateCohortAttendance` for Batch 1 student `17567T1501` returned `totalRecordedSessions = 1` (excluded Batch 2 slot), `attendancePercentage = 100`. `UnifiedAttendanceRepository.getStreakCalculationDataset` resolved `escBatch = 1`, `eccBatch = 2`, and `studentBatchBySubject.size = 0` (`LB-018` eliminated). |
| **CHECK 6 — TiDB Engine Constraint Verification (`ER_DUP_ENTRY`)** | **PASSED** | Verified `ER_DUP_ENTRY (1062)` on duplicate `uq_lab_allocation_version`, duplicate `uq_assignment_session_slot_batch`, and cross-batch concurrent session row against `uq_student_attendance` (`17567T1501` blocked from holding attendance in both Batch 1 and Batch 2 on same date/session). |
| **Post-Test Cleanup Verification** | **PASSED** | All synthetic rows deleted in reverse FK order; `POST_CLEANUP_COUNTS` returned exact baseline `{ students: 1285, allocations: 0, sessions: 13 }`. |
