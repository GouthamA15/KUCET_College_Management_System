# KUCET CMS — Lab Batch Separation & Practical Attendance Executive Readiness Summary

**Audit Date:** 2026-12-17  
**Branch / Commit:** `testvanilla` @ `58ad2f8410e527e12f5357b6570f7d587a086fee`  
**Testing DB Audited (Read-Only):** `college_db` (`8.0.11-TiDB-v8.5.3-serverless`)  
**Production Accessed:** **NO**

---

## Overall Readiness Verdict

**NOT READY for Staging or Production.**  
**LOCAL TESTING ONLY (Requires P0/P1 Code Remediation & Testing DB Batch Seeding First).**

---

## Subsystem Status Breakdown

| Capability Area | Status | Summary of Observed Behavior |
|---|---|---|
| **Overall Status** | **BROKEN (Partial Implementation)** | Core DB schema (`0031`), allocation UI/service, and timetable batch slots exist, **but** attendance marking, status lookup, deletion, mobile UI, GPS verification, history, and PDF/CSV exports drop or corrupt batch isolation. |
| **Whole-Class Practical (`batch_number = 0`)** | **PARTIAL / WORKS FOR STANDARD LAB NAMES** | Works when `batch = 0`, **except** subjects whose `subject_code`/`subject_name` do not match string heuristics (e.g. `PW3111EC`) are not recognized as labs because `FacultyAttendanceContext` ignores `syllabus_subjects.subject_type`. |
| **Batch 1 (`batch_number = 1`)** | **BROKEN** | Desktop roster fetches Batch 1 only when `PUBLISHED` allocation exists, **but** `cycleStudentStatus` & `confirmBulkAttendance` save `batch_number = 0`; `GET /status` returns Batch 2 records into Batch 1; `MobileAttendanceSheet` cannot select Batch 1; `POST /attendance` does not enforce Batch 1 roster membership; `verify` fails open for unallocated students. |
| **Batch 2 (`batch_number = 2`)** | **BROKEN** | Same failures as Batch 1; additionally, `DELETE /attendance` deletes both Batch 1 and Batch 2 on the same `(date, session)`, `DELETE /session` ends all batches' GPS sessions, and `export/csv` + `export/pdf` mark Batch 2 students `ABSENT` during Batch 1 sessions. |
| **Subject-Specific Allocation** | **WORKING (Allocation) / GAP (Timetable Query)** | `lab_batch_allocations` & `lab_batch_students` cleanly isolate membership per `subject_code`, supporting variable sizes (e.g. 25 vs 30), non-contiguous roll numbers, and Regular + Lateral students. **Pitfalls**: unprefixed `1-30` mixes Regular & Lateral serial `01`; `student/timetable/route.js` omits year/branch/sem in its first `EXISTS` clause; schema caps batches at 2. |
| **Faculty & Timetable Integration** | **PARTIAL** | `branch_timetable` (`uq_timetable_slot_batch`) supports separate or concurrent Batch 1 & Batch 2 slots. **Gaps**: `faculty_subject_assignments` is not batch-scoped; `entries/route.js` ignores `timetable_slot_faculty` in conflict checks and blocks same-faculty concurrent batches; `session/route.js` uses raw `assignment_id` instead of canonical `targetAssignmentId`. |
| **Attendance Correctness** | **BROKEN** | Live click/bulk saves overwrite `batch_number` to `0`, `export/csv` & `export/pdf` halve batch attendance percentages (reproduced: 100% -> 50%), and `AttendanceCalculationService` counts other-batch sessions in student denominators. |
| **Historical Preservation & Immutability** | **PARTIAL / POLICY GAP** | **Confirmed Rule (Settled):** Students in Batch 1 or Batch 2 must stay in their assigned batch until the subject's academic period ends (new periods create new allocations). **Violations (`LB-017`, `LB-018`)**: `saveAllocation`/`publishAllocation` & UI allow mid-period Batch 1 ↔ Batch 2 transfers and can leave 2 concurrent `PUBLISHED` rows; `POST /attendance` never populates `allocation_id`; `verify` omits `session_id`; 4 read paths omit `status = 'PUBLISHED'`; and `UnifiedAttendanceRepository`/`StreakService` fall back cross-period (`studentBatchBySubject`). |
| **Database Readiness** | **SCHEMA READY FOR 2 BATCHES; 0 TEST DATA; OPTIONAL GUARD** | Schema & migrations (`0031`, `0039`) are consistent (`npm run db:check` passed). Testing DB `college_db` currently has **0** `lab_batch_allocations`, **0** `lab_batch_students`, **0** batch timetable rows, and **0** ECE PPS Lab (`ESC103L`) assignments. Schema has no DB-level unique guard preventing two `PUBLISHED` rows per period (`published_scope_key` proposed optionally), no `semester_id` FK, and cannot store >2 batches without migration (`LB-015`). |

---

## Exact Test & Verification Results

| Verification | Outcome | Details |
|---|---|---|
| `npm run db:check` | **PASSED** | 42 migrations & 101 schema tables verified consistent. |
| `npm run security:scan` | **PASSED** | 1,499 files scanned, 0 violations. |
| `npm run lint` | **PASSED (0 errors)** | 0 errors, 223 warnings (`FacultyAttendanceContext.js:709` missing `selectedBatch` dependency warning). |
| Targeted Batching Suites (5 files) | **PASSED (64/64)** | Existing unit suites pass (note: 2 files test inline helpers/schemas rather than real API handlers). |
| Attendance Suites (25 files) | **PASSED (258/258)** | All 258 attendance unit/service/API tests passed (`62.99s`). |
| Synthetic Failure Reproduction (`repro_lab_batch.test.js` + `repro_routes.test.js`) | **PASSED (12/12)** | Directly reproduced `LB-002`, `LB-003`, `LB-004`, `LB-005`, `LB-006`, `LB-007`, `LB-009`, `LB-010`, and `1-30` Regular/Lateral serial collision. |
| Full `npm run test` | **NOT COMPLETED** | Cancelled mid-run (13/247 files passed) to remain within audit scope. |
| `npm run build` / Playwright E2E | **NOT RUN** | Not executed in this read-only audit. |

---

## Settled Institutional Rule vs Remaining Owner Decisions

### Confirmed Settled Rule (No Further Confirmation Needed)
- **Active-Period Batch Immutability:** A student assigned to Batch 1 (or Batch 2) for a practical/lab subject must remain in that batch until that subject's academic year/academic period ends (`LB-017` server & UI enforcement + `LB-018` history isolation are mandatory). New academic periods receive independent versioned allocations while preserving historical records.

### Remaining Owner Decisions Before Implementation

1. **Minimal Immutability Schema Guard (`published_scope_key` & `semester_id`)**: Approve adding a non-destructive generated/nullable `published_scope_key` unique index on `lab_batch_allocations` (engine-enforcing max 1 `PUBLISHED` row per period) and optional nullable `semester_id` FK, or keep enforcement at the API/service transaction layer only?
2. **Exceptional Correction Workflow**: Should a `PUBLISHED` allocation allow **zero** edits once published, or allow a strictly audited Super Admin-only correction action if an obvious clerical mistake occurs *before* any attendance session is conducted?
3. **Late-Admitted Students**: If a student joins a class mid-period with no batch yet (`NULL`), should assigning only that unallocated student to Batch 1/Batch 2 be allowed without moving already-allocated students?
4. **Batch Count Limit (`2` vs `N`)**: Confirm whether practical subjects stay 1–2 batches (zero DB migration) or require 3+ batches (`LB-015` schema migration).
5. **Same-Faculty Concurrent Slot & Batch Lock Policy**: Confirm whether one faculty may supervise Batch 1 and Batch 2 in the same period, and whether co-instructors should be strictly locked to their assigned batch.
6. **Unconfigured Batch Blocking & Testing DB Seeding**: Confirm whether Batch 1 / Batch 2 buttons should be fail-closed until `PUBLISHED` batches exist (with `403` in `verify`), and approve seeding synthetic ECE `ESC103L` PPS Lab test batches in `college_db` after code fixes.

---

## Readiness Conclusion

- **Local Testing:** Ready only **after** implementing the P0/P1 code fixes (`LB-001`–`LB-014`, `LB-016`–`LB-018`) and adding regression tests (including the 6 period-immutability tests).
- **Staging:** **Not Ready** until P0/P1 fixes pass unit + Playwright E2E verification with real batch-allocated synthetic subjects in `college_db`.
- **Production:** **Strictly Do Not Deploy** until staging verification passes and institutional batch allocations are configured by HODs.
