# PE4109CS — Official Attendance Forensic Audit & 68-Student Reconciliation (2026-12-16)

**Database Audited (Read-Only):** TiDB Serverless (`college_db`)  
**Target Subject Offering:** `PE4109CS` — Python Lab (`CSE`, Semester `7`, Academic Year `2026-27`)  
**Authoritative Assignment:** `faculty_subject_assignments.id = 420014` (`staff_account_id = 90001`, **Faculty Owner A**, `is_active = 1`)  
**Published Lab Allocation:** `lab_batch_allocations.id = 90001` (`status = 'PUBLISHED'`, `version = 1`, `published_at = 2026-12-17 18:11:16`, Batch 1 = `34`, Batch 2 = `34`)  
**Audit Policy:** Strictly read-only. Zero official attendance sessions, rows, or allocations were altered.

---

## 1. Executive Summary of Root Cause

Every single CSE Semester 7 student present on `2026-12-16` was genuinely marked `PRESENT`, **and zero students were intentionally marked absent**. The reported inconsistency across the Individual Session Report (`34 / 34` `100%`), Official Semester Register (`16/12/2026 S1: 34 / 68`, `S1 B1: 34 / 34`, `S2 B1: 34 / 34`), and Register Grand Totals (`340 PRESENT, 34 ABSENT, 91%`) resulted directly from a unique-constraint collision in `student_attendance`:

1. `student_attendance` defines `uq_student_attendance` on **`(student_id, assignment_id, date, session)`** — without `batch_number` or `session_id`.
2. On `2026-12-17 18:13:16 UTC`, **Session `1170066`** (`attendance_date = 2026-12-16`, `session_number = 1`, `batch_number = 0` Whole Class) was submitted with `total_students = 68`, `present_count = 68`, `absent_count = 0`, attaching all `68` students' rows in `student_attendance` to `session_id = 1170066`.
3. **26 seconds later (`18:13:42 UTC`)**, **Session `1170067`** (`attendance_date = 2026-12-16`, `session_number = 1`, `batch_number = 1` Batch 1) was submitted for the exact same `(assignment_id = 420014, date = 2026-12-16, session = 1)`.
4. `POST /api/staff/faculty/attendance` executed `INSERT INTO student_attendance ... ON DUPLICATE KEY UPDATE session_id = VALUES(session_id)` against `uq_student_attendance`. For the **34 Batch 1 students**, this **re-pointed `session_id` from `1170066` to `1170067`**, detaching all 34 Batch 1 students from Session `1170066` while leaving only the **34 Batch 2 students** attached to Session `1170066`!
5. Finally, at `18:14:01 UTC`, **Session `1170068`** (`2026-12-16`, `session_number = 2`, `batch_number = 1` Batch 1) recorded `34` Batch 1 students as `PRESENT`. No Batch 2 session was recorded for Session 2 on `2026-12-16`.

### How Each Report Metric Was Computed From This State

| Report | Underlying Query Behavior | Exact Observed Result |
| :--- | :--- | :--- |
| **Individual Session PDF (`1170066`)** | `src/app/api/staff/faculty/attendance/session/pdf/route.js` queries `student_attendance WHERE session_id = 1170066`. Because 34 Batch 1 rows moved to `1170067`, only 34 Batch 2 `PRESENT` rows remain on `1170066`. | **34 / 34 PRESENT (100%)** |
| **Official Semester Register — `16/12/2026 S1`** | `src/app/api/staff/faculty/attendance/export/pdf/route.js` evaluates eligibility via `isStudentEligibleForSession(studentId, s)`. Since `1170066.batch_number = 0` (Whole Class), all **68** students are treated as eligible, but only 34 Batch 2 rows match `session_id = 1170066`; the 34 Batch 1 students default to **`'ABSENT'`** at line 418! | **34 / 68 PRESENT (34 false ABSENT in Batch 1)** |
| **Official Semester Register — `16/12/2026 S1 B1` & `S2 B1`** | Sessions `1170067` and `1170068` each have `batch_number = 1` (eligible denominator = 34) and 34 matching Batch 1 `PRESENT` rows. | **34 / 34** each |
| **Register Grand Totals** | Batch 1 has 7 eligible sessions (`12-01 S1`, `12-10 S1 B1`, `12-15 S1 B1`, `12-15 S2 B1`, `12-16 S1 WC [false ABSENT]`, `12-16 S1 B1`, `12-16 S2 B1` = `238` slots: `204 PRESENT` + `34 ABSENT`). Batch 2 has 4 eligible sessions (`12-01 S1`, `12-15 S1 B2`, `12-15 S2 B2`, `12-16 S1 WC` = `136 PRESENT`, `0 ABSENT`). | **340 PRESENT, 34 ABSENT, 340/374 = 90.91% (91%)** |
| **Batch 2 vs Batch 1 Totals in Register** | Batch 1 eligible slots = `7` (`6/7 = 86%`); Batch 2 eligible slots = `4` (`4/4 = 100%`), with `12-16 S2` only conducted for Batch 1 so far. | Different denominators & attendance percentages per batch |

---

## 2. All Recorded Sessions for Assignment `420014` (`PE4109CS`)

| Session ID | Date | Slot | Batch Scope | Session Table Totals (`total / present / absent`) | Current `student_attendance` Linked Rows | Submitted At (UTC) |
| ---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `1170071` | `2026-12-01` | S1 | Whole Class (0) | 68 / 68 / 0 | **68** (PRESENT) | `2026-12-17 18:15:55` |
| `1170074` | `2026-12-10` | S1 | Batch 1 (1) | 34 / 34 / 0 | **34** (PRESENT) | `2026-12-17 18:18:18` |
| `1170073` | `2026-12-15` | S1 | Batch 1 (1) | 34 / 34 / 0 | **34** (PRESENT) | `2026-12-17 18:17:59` |
| `1170069` | `2026-12-15` | S1 | Batch 2 (2) | 34 / 34 / 0 | **34** (PRESENT) | `2026-12-17 18:14:27` |
| `1170072` | `2026-12-15` | S2 | Batch 1 (1) | 34 / 34 / 0 | **34** (PRESENT) | `2026-12-17 18:17:52` |
| `1170070` | `2026-12-15` | S2 | Batch 2 (2) | 34 / 34 / 0 | **34** (PRESENT) | `2026-12-17 18:14:39` |
| `1170066` | `2026-12-16` | S1 | **Whole Class (0)** | 68 / 68 / 0 | **34** (Batch 2 PRESENT only!) | `2026-12-17 18:13:16` |
| `1170067` | `2026-12-16` | S1 | Batch 1 (1) | 34 / 34 / 0 | **34** (Batch 1 PRESENT) | `2026-12-17 18:13:42` |
| `1170068` | `2026-12-16` | S2 | Batch 1 (1) | 34 / 34 / 0 | **34** (Batch 1 PRESENT) | `2026-12-17 18:14:01` |

Note: A check across all `CSE` Semester 7 `2026-27` sessions confirmed **no session has 37 students**; CSE Semester 7 active cohort is exactly **68** (Batch 1 = **34**, Batch 2 = **34**). Notice also why **34 false absences** occurred: `34` Batch 1 students lost their `1170066` Whole-Class linkage when `1170067` overwrote `session_id`.

---

## 3. Code Safeguards Deployed & Proposal for Official Record Reconciliation

### Code Prevention Already Deployed (Application & Transactional Layer)
- `POST /api/staff/faculty/attendance`, `POST /api/staff/faculty/attendance/session`, and `POST /api/staff/faculty/attendance/bulk-sync` now reject mixing `Whole Class (batch_number = 0)` and `Batch 1 / Batch 2 (batch_number > 0)` in the same `(assignment_id, date, session)` slot with **HTTP `409 ATTENDANCE_SCOPE_CONFLICT`** before mutating `student_attendance`, eliminating future `session_id` overwrites cleanly without requiring an unapproved schema migration.
- `LabBatchAllocationService.validateWholeClassSubmission()` rejects stale single-batch rosters submitted with `batch_number = 0` (**HTTP `400 PARTIAL_WHOLE_CLASS_ROSTER`**).
- `FacultyAttendanceContext.js` cancels stale fetches with `AbortController` + sequence counters and locks saves until `isRosterReady` matches the selected scope.

### Proposed Safe Repair Plan for Existing Official Data (Awaiting Owner Approval — Not Executed)
No official `16-12-2026` records were modified. If the institution confirms that on `2026-12-16` S1 both Batch 1 and Batch 2 attended S1 simultaneously as separate batches (matching `2026-12-15` S1 where B1 + B2 ran together), the **minimal, zero-schema-change official data repair** is:
1. Verify Session `1170066` currently holds exclusively the 34 **Batch 2** students' `PRESENT` rows.
2. Update ONLY `attendance_sessions.id = 1170066` inside a verified transaction on `college_db` (and if applicable post-approval on production):
   - `batch_number = 2`
   - `allocation_id = 90001`
   - `total_students = 34`, `present_count = 34`, `absent_count = 0`
3. Record an immutable row in `audit_logs` noting conversion of `1170066` from orphaned mixed `batch_number = 0` to `batch_number = 2` based on exact linked student rows.
4. **Effect once approved & applied:** Register for `16/12/2026 S1` renders **`S1 B1: 34/34`** (`1170067`) and **`S1 B2: 34/34`** (`1170066`), eliminating all `34` phantom absences (**`340 PRESENT, 0 ABSENT, 100%`**)!

---

## 4. Cohort-Level 68-Student Reconciliation Breakdown (`2026-12-16`)

*Note: Individual student names and identifying roll numbers are omitted/anonymized for repository privacy. Every student in the 68-student CSE Semester 7 cohort is accounted for in the aggregate breakdown below.*

| Cohort Group | Student Count | Pattern / Format | Published Batch (`id=90001`) | `2026-12-16` S1 Current DB State | `2026-12-16` S2 Current DB State | Reconciliation Explanation |
| :--- | :---: | :--- | :---: | :--- | :--- | :--- |
| Batch 1 — Regular Entries (`1..34`) | `34` | `YY567T09xx` (`R1`..`R36` with 2 serial gaps) | Batch 1 | `PRESENT` (`sid=1170067`, `batch=1`) | `PRESENT` (`sid=1170068`, `batch=1`) | S1 row re-pointed from `sid=1170066` (WC) to `sid=1170067` (B1) 26s later; register computes false `ABSENT` on `1170066` (WC). |
| Batch 2 — Regular Entries (`35..60`) | `26` | `YY567T09xx` (`R37`..`R63` with 1 serial gap) | Batch 2 | `PRESENT` (`sid=1170066`, `batch=0`) | `NO_RECORD` | S1 row remains attached to `sid=1170066` (WC, `denominator=68`); S2 Batch 1 conducted without matching S2 Batch 2 session. |
| Batch 2 — Lateral Entries (`61..68`) | `8` | `YY56709xxL` (`L64`..`L71`) | Batch 2 | `PRESENT` (`sid=1170066`, `batch=0`) | `NO_RECORD` | Same as above: S1 row remains `PRESENT` under `sid=1170066`; S2 Batch 1 conducted without S2 Batch 2 session. |
| **Total Reconciled Cohort** | **`68`** | `60 Regular + 8 Lateral` | **`34 B1 + 34 B2`** | **`68 PRESENT (34 on 1170067 + 34 on 1170066)`** | **`34 PRESENT (1170068)`** | **Zero genuine absences recorded on `2026-12-16`; all `34` register absences are artifacts of `1170066` staying `batch=0`.** |
