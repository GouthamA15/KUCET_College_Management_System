# KUCET CMS — Lab Batch Faculty Allocation Verification & Test Report

**Branch:** `testvanilla` (baseline `58ad2f8410e527e12f5357b6570f7d587a086fee`)  
**Testing Database:** TiDB Serverless (`college_db`)  
**Verification Scope:** Unit & route integration tests, production standalone build + Chromium UI tests, live `college_db` end-to-end HTTP lifecycle test (isolated synthetic test subject, full cleanup verified), ESLint, Drizzle schema check, and security student-data scan.

---

## 1. Live `college_db` Database Inspection Results (`PE4109CS`)

Read-only verification of `college_db` confirmed:
- **`syllabus_subjects`**: `PE4109CS` ("Python Lab", `subject_type = 'lab'`) exists.
- **`syllabus_structure`**: Mapped to `CSE` Semester 7 (and `CSD` Semester 7).
- **`semesters`**: Term row `id = 180017` exists (`academic_year = '2026-27'`, `semester = 1`, `start_date = '2026-08-09'`, `end_date = '2027-02-10'`).
- **`faculty_subject_assignments`**: One active assignment row `id = 420014` (`staff_account_id = 210001`, `branch = 'CSE'`, `course_semester = 7`, `academic_term = 1`, `academic_year = '2026-27'`, `is_active = 1`).
- **Resolved Faculty Identity (`staff_accounts`)**: `id = 210001`, `name = 'Secondary Faculty B'`, `email = 'faculty.coteacher@kucet-test.example'`, `account_status = 'ACTIVE'`, roles `['FACULTY', 'HOD']`, active HOD department `IT` (`faculty_hod_assignments.id = 150001`), affiliations `['CSD', 'CSE', 'IT']`.
- **`lab_batch_allocations` for `PE4109CS`**: `0` existing rows prior to testing; `0` rows after testing (`students` count remained unchanged at `1285`; `faculty_subject_assignments` count remained unchanged at `13`).
- **CSE Semester 7 Active Cohort (`students`)**: `68` active students (`60` Regular `YY567T0901`..`YY567T0963` with serial gaps; `8` Lateral `YY5670964L`..`YY5670971L`).

---

## 2. Automated Test Suite Results

### Targeted & Broader Academic Regression Run
Command:
`npx vitest run tests/unit/academic/ tests/unit/api/staff/faculty-attendance-status-and-permissions.test.js`

- **Result:** **16 / 16 test files passed, 181 / 181 tests passed** (`0` failures, `0` skipped), duration `10.81s`.
- **Included New Suite:** `tests/unit/academic/pe4109cs-faculty-allocation-workflow.test.js` (`6` comprehensive describe/it integration blocks covering all 5 required test groups):

| Test Group | Verified Scenarios | Result |
| :--- | :--- | :--- |
| **Group A — Assigned Faculty** | Dual-role IT-HOD+CSE-Faculty (`Secondary Faculty B`, stale `branch: 'CSD'`) and plain faculty on `PE4109CS`; filtered assignments/available-subjects (no `CSD`/`IT` leak); `GET` returns `can_manage_allocation: true`, `mode: 'ASSIGNED_FACULTY'`; `POST /preview` resolves Regular + Lateral IDs; `POST` saves `DRAFT`; `PUT` publishes to `PUBLISHED`; subsequent `POST` rejects with `409 ALLOCATION_LOCKED_FOR_PERIOD`. | **PASSED** |
| **Group B — Administrative Oversight** | CSE `HOD`, First-Year `Coordinator` (Sem 1), `Principal`, and `Admin` inspect allocation via `GET` (`200`, `can_manage_allocation: false`, `is_read_only_oversight: true`, `history` present); all 4 roles rejected with `403` on `POST /preview`, `POST /lab-batches`, and `PUT /lab-batches`. | **PASSED** |
| **Group C — Unauthorized Faculty** | Wrong-subject faculty (`PW4108CS`), wrong-branch faculty (`CSD` `PE4109CS`), wrong-semester faculty (Sem 5), unassigned faculty, and payload `staff_id`/`created_by_staff_id` spoofing all rejected with `403`. | **PASSED** |
| **Group D — Range Parsing & Accuracy** | `R1-R30`, `L64-L66`, non-contiguous exact rolls (`YY567T0904`), duplicate warnings & deduplication, unresolved roll warnings (`YY567T0999`), invalid syntax rejection (`R30-R1` -> `400 INVALID_RANGE`), Batch 1/2 overlap rejection (`400 BATCH_OVERLAP`), unprefixed Regular/Lateral serial collision rejection (`1-30` -> `400 AMBIGUOUS_ROLL_RANGE`), disambiguation with `R1-R30` + `L1`, and persisted roster exact equality check. | **PASSED** |
| **Group E — Lifecycle Preservation** | `DRAFT` save remains `DRAFT` without auto-publishing; repeated `publishAllocation` is idempotent (`alreadyPublished: true`); next-semester allocation blocked with `409 PRIOR_SEMESTER_STILL_ACTIVE` during active term and permitted post-`end_date` without altering Semester 7 rosters. | **PASSED** |

Other key academic test files verified in the same 16-file pass:
- `tests/unit/academic/lab-batch-allocation.test.js` (`12` tests passed)
- `tests/unit/academic/kucet-roll-number-batch-audit.test.js` (`13` tests passed)
- `tests/unit/academic/lab-batch-immutability-lifecycle.test.js` (`4` tests passed)
- `tests/unit/api/staff/faculty-attendance-status-and-permissions.test.js` (`5` tests passed)
- `tests/unit/academic/student-batch-attendance-visibility.test.js` (`13` tests passed)

---

## 3. Live Standalone Chromium & `college_db` Verification

### A. Live Headless Chromium UI Check (`.next/standalone/server.js` + `college_db`)
- **`Secondary Faculty B` (`staff_account_id: 210001`, cookie `branch: 'CSD'`, `is_hod: true`, `hod_branches: ['IT']`):**
  - Opened both `/staff/faculty/lab-allocations` and `/staff/faculty/lab-allocations?branch=CSE&semester=7&academic_year=2026-27&subject=PE4109CS`:
  - Heading rendered: `Lab Batch Allocation — PE4109CS`
  - Displayed `Assigned faculty: Secondary Faculty B`, Branch `CSE`, Semester `7`, Academic year `2026-27`
  - `hasOversightBanner: false`
  - Range inputs (`b1Disabled: false`, `b2Disabled: false`), `Save Draft` visible, `Publish Allocation` visible
  - Subject selector populated strictly with `PE4109CS`
  - Entered Batch 1 `R1-R30` and Batch 2 `R31-R63, L64-L71` and clicked `Calculate & Preview Both Ranges`:
    - Resolved **`Batch 1 (28)`**, **`Batch 2 (40)`**, **`Unallocated (0)`** across the `68` active CSE Sem 7 students (`0` writes to `PE4109CS`).
- **`Faculty Owner A` (`staff_account_id: 90001`, CSE HOD):**
  - Heading rendered: `Lab Batch Allocation — PE4109CS`
  - Displayed **`Administrative Oversight Mode — Read-Only`** banner and `Assigned faculty: Secondary Faculty B`
  - `rangeCount: 0`, `saveDraftCount: 0`, `publishCount: 0` (write/edit controls completely hidden)
  - Direct API `POST /api/staff/hod/lab-batches/preview` returned HTTP **`403`**
- **`Ronny` (`staff_account_id: 3`, unassigned faculty):**
  - Direct API `GET /api/staff/hod/lab-batches` for `PE4109CS` returned HTTP **`403`**

### B. Synthetic End-to-End Write/Publish/Lock HTTP Cycle against TiDB `college_db`
- Verified `SELECT DATABASE()` -> **`college_db`** before mutation.
- Temporarily inserted isolated synthetic subject `SYNTH_4109TEST` + assignment to `210001` (`Secondary Faculty B`) in `CSE` Sem 7 `2026-27`:
  - `GET /api/staff/hod/lab-batches`: Secondary Faculty B -> `ASSIGNED_FACULTY` (`can_manage_allocation: true`); Faculty Owner A -> `ADMINISTRATIVE_OVERSIGHT` (`is_read_only_oversight: true`); Ronny -> `403`.
  - `POST /preview` (`R1-R30`, `R31-R63, L64-L71`): `200`, `total: 68`, `b1Count: 28`, `b2Count: 40`, `unalloc: 0`.
  - `POST` Draft save: `200`, allocation `id: 30001`, `status: 'DRAFT'`.
  - `PUT` Publish by Faculty Owner A (`90001`): `403`.
  - `PUT` Publish by Secondary Faculty B (`210001`): `200`, `status: 'PUBLISHED'`.
  - Post-publish `POST` mutation attempt by Secondary Faculty B: **`409 ALLOCATION_LOCKED_FOR_PERIOD`**.
- **Cleanup Verified:** Deleted all `lab_batch_allocation_audit_logs`, `lab_batch_students`, `lab_batch_allocations`, `faculty_subject_assignments`, and `syllabus_subjects` rows created for `SYNTH_4109TEST`. Verified baseline restored identically: `target_allocs: 0`, `students: 1285`, `assignments: 13`.

---

## 4. Lint, Schema, Security Scan & Production Build Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Touched Files ESLint | `npx eslint src/services/academic/LabBatchAllocationService.js ...` | **Passed — 0 errors, 0 warnings** |
| Project-Wide ESLint | `npm run lint` | **Passed — 0 errors** (`220` pre-existing warnings in unrelated files) |
| Schema & Migration Audit | `npm run db:check` | **Passed** (42 migrations / 101 schema tables consistent) |
| Student Data Security Scan | `npm run security:scan` | **Passed** (`1508` files scanned, `0` violations) |
| Next.js Production Build | `npm run build` | **Passed** (`exit 0`, standalone server & static bundle generated cleanly) |
| Full Academic + Staff Test Run | `npx vitest run tests/unit/academic/ tests/unit/api/staff/faculty-attendance-status-and-permissions.test.js` | **Passed — 16 files / 181 tests** |


---

## 5. Follow-up Verification Results (Real `employee-login` JWT Shape, Cohort Preload & Async Race Suite)

### 5.1 Browser Acceptance Evidence (`verify_follow_up_ui.mjs` against `.next/standalone/server.js` + `college_db`)
1. **Secondary Faculty B (`staff_account_id = 210001`, real `issueStaffAuthCookie` JWT shape without inline `hod_branches`):**
   - Navigated to `/staff/faculty/lab-allocations?branch=CSE&semester=7&academic_year=2026-27&subject=PE4109CS`:
   - `GET /api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS` returned HTTP `200`:
     - `can_manage_allocation: true`
     - `is_read_only_oversight: false`
     - `mode: 'ASSIGNED_FACULTY'`
     - `assigned_faculty: { id: 210001, name: 'Secondary Faculty B', email: 'faculty.coteacher@kucet-test.example' }`
     - `data.counts.total: 68` (populated immediately on initial `GET` load)
   - Rendered DOM verified:
     - `Lab Batch Allocation — PE4109CS`, `Branch: CSE`, `Semester: 7`, `Academic year: 2026-27`, `Assigned faculty: Secondary Faculty B`, `Allocation status: DRAFT`
     - Zero `Administrative Oversight Mode` banner
     - Branch options: `['CSE', 'CSD', 'IT']`; Subject options for `CSE Sem 7`: `['PE4109CS']`
     - All controls enabled & visible (`Batch 1 Name`, `Batch 2 Name`, `Batch 1 Range`, `Batch 2 Range`, `Preview Batch 1`, `Preview Batch 2`, `Calculate & Preview Both Ranges`, `Save Draft`, `Publish Allocation`)
     - Executed `Preview Batch 1` (`R1-R30`), `Preview Batch 2` (`R31-R63, L64-L71`), and `Calculate & Preview Both Ranges` -> resolved **`28` Batch 1 + `40` Batch 2 = `68` Total Cohort** (`0` unallocated).

2. **Out-of-Order Async Request Race Verification:**
   - Delayed `branch=CSD` lab-batches response by `1200ms` (stubbed as `ADMINISTRATIVE_OVERSIGHT`), triggered `CSD`, immediately switched back to `CSE` (`PE4109CS` resolved first as `ASSIGNED_FACULTY`), waited `1800ms` for the stale response:
   - Verified stale `CSD` oversight response was dropped (`branchValue = 'CSE'`, `subjectValue = 'PE4109CS'`, `hasOversightBanner = false`, `b1RangeEnabled = true`, `hasAssignedLucky = true`).

3. **API Error Isolation Verification:**
   - Intercepted `/api/staff/hod/lab-batches?*` with HTTP `500`: verified page rendered `"Unable to Load Allocation Permissions"` + `Retry` button (`showsErrorBanner = true`, `showsOversightBanner = false`, `saveDraftCount = 0`).

4. **Faculty Owner A (`90001`, CSE HOD) Read-Only Oversight Verification:**
   - Opened `PE4109CS` (`CSE`, Sem 7, `2026-27`): verified `"Administrative Oversight Mode — Read-Only"` (`hasOversightBanner = true`), `Assigned faculty: Secondary Faculty B`, `totalCohort = 68`, `rangeCount = 0`, `saveDraftCount = 0`, `publishCount = 0`.

### 5.2 Updated Regression, Build, Lint, DB & Security Checks
| Check | Command | Latest Result |
| :--- | :--- | :--- |
| Academic + Permission Vitest | `npx vitest run tests/unit/academic/ tests/unit/api/staff/faculty-attendance-status-and-permissions.test.js` | **16 / 16 files passed, 182 / 182 tests passed** (`14.67s`) |
| Touched Files ESLint | `npx eslint src/services/academic/LabBatchAllocationService.js ...` | **Passed — 0 errors, 0 warnings** |
| Production Next.js Build | `npm run build` | **Passed** (`exit 0`, standalone bundle rebuilt cleanly) |
| Schema & Migration Audit | `npm run db:check` | **Passed** (42 migrations / 101 schema tables, 0 pending migrations) |
| Security Student-Data Scan | `npm run security:scan` | **Passed** (`1508` files scanned, `0` violations) |
| Synthetic DB Lifecycle (`college_db`) | `verify_db_synthetic_lifecycle.mjs` | **Passed** (Draft -> Publish -> `409 ALLOCATION_LOCKED_FOR_PERIOD`, baseline restored: `target_allocs: 0`, `students: 1285`, `assignments: 13`) |


---

## 6. Actual Assigned Faculty Correction — Faculty Owner A

### 6.1 Real Faculty Owner A Session Trace against Current Untouched `college_db` (`PE4109CS`)
Executed `trace_sune_session.mjs` in headless Chromium against `.next/standalone/server.js` using Faculty Owner A's real `staff_auth` JWT (`id = 90001`, `staffId = 90001`, `email = faculty.owner@kucet-test.example`, `role = 'faculty'`, `is_hod = true`, `branch = 'CSE'`):
- **`/api/staff/me` (`200`)**: `{ id: 90001, name: 'Faculty Owner A', employee_id: 'KU-SYNTH-001', role: 'faculty', is_hod: true, hod_branches: ['CSE'], hod_department_code: 'CSE', branches: ['CSE', 'CSD', 'IT'] }`
- **`/api/staff/faculty/assignments` (`200`)**: Returned Faculty Owner A's own rows (`450014` `PE4102CS`, `510014` `PC3101IT`) plus `CSE` HOD cohort rows including `420014` (`PE4109CS`, `staff_account_id: 210001`).
- **`/api/staff/hod/available-subjects?branch=CSE&semester=7` (`200`)**: Returned `17` CSE Sem 7 subjects (`Faculty Owner A` is active CSE HOD `faculty_hod_assignments.id = 90005`).
- **`/api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS` (`200`)**:
  - `mode: 'ADMINISTRATIVE_OVERSIGHT'`, `can_manage_allocation: false`, `is_read_only_oversight: true`
  - `assigned_faculty: { id: 210001, name: 'Secondary Faculty B', email: 'faculty.coteacher@kucet-test.example' }`
  - `counts: { total: 68, batch_1: 0, batch_2: 0, unallocated: 68 }`
  - Rendered `"Administrative Oversight Mode — Read-Only"` (`Assigned faculty: Secondary Faculty B`, `rangeCount: 0`, `saveDraftCount: 0`) strictly because `college_db` `faculty_subject_assignments.id = 420014` still has `staff_account_id = 210001` (`Secondary Faculty B`).

### 6.2 Faculty Owner A Browser Acceptance Test (Isolated Synthetic Subject `SYNTH_SUNE4109` in `college_db`)
With temporary synthetic row `SYNTH_SUNE4109` assigned to `staff_account_id = 90001` (`Faculty Owner A`) in `CSE` Sem 7 `2026-27` (leaving real `420014` untouched):
- **`GET /api/staff/hod/lab-batches` (`200`)**: `mode: 'ASSIGNED_FACULTY'`, `can_manage_allocation: true`, `is_read_only_oversight: false`, `assigned_faculty: { id: 90001, name: 'Faculty Owner A', email: 'faculty.owner@kucet-test.example' }`, `initialCohort: 68`.
- **DOM & Actions**: Displayed `Assigned faculty: Faculty Owner A`, zero oversight banner, enabled Preview (`R1-R30`, `R31-R63, L64-L71` -> `28` + `40` = `68`), UI `Save Draft` click (`200`, `DRAFT` `v1`), UI `Publish Allocation` click (`200`, `PUBLISHED` `v1`), and `"Published batch allocation is locked until the semester ends."` (`lockedBannerAfterPublish: true`).
- **Cleanup Verified**: Deleted all synthetic `SYNTH_SUNE4109` allocation, student, audit-log, assignment, and syllabus rows (`target_allocs: 0`, `assignments: 13`, `PE4109CS` `420014` untouched).

### 6.3 Faculty Owner A Regression Suite (`sune-pe4109cs-faculty-allocation.test.js`) + Lint
- `npx eslint` on all touched test & source files: **0 errors, 0 warnings**.
- `npx vitest run tests/unit/academic/ tests/unit/api/staff/faculty-attendance-status-and-permissions.test.js`: **17 / 17 test files passed, 185 / 185 tests passed** (`17.23s`), verifying all 10 Section 8 criteria for Faculty Owner A (`90001`).

### 6.4 Approved `PE4109CS` Reassignment & Live Browser Acceptance (`college_db`)
Following owner approval, updated `faculty_subject_assignments.id = 420014` (`PE4109CS`, `CSE`, Sem 7, `2026-27`) in verified `college_db` from `staff_account_id = 210001` (`Secondary Faculty B`) to `staff_account_id = 90001` (`Faculty Owner A`) (`affectedRows: 1, changedRows: 1`), and executed live Chromium acceptance (`verify_sune_post_reassignment.mjs`) against `.next/standalone/server.js`:
- **Faculty Owner A (`90001`) on `/staff/faculty/lab-allocations?branch=CSE&semester=7&academic_year=2026-27&subject=PE4109CS`**:
  - `/api/staff/me` (`200`): `{ id: 90001, name: 'Faculty Owner A', employee_id: 'KU-SYNTH-001', role: 'faculty', is_hod: true, hod_branches: ['CSE'] }`.
  - `GET /api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS` (`200`): `mode: 'ASSIGNED_FACULTY'`, `can_manage_allocation: true`, `is_read_only_oversight: false`, `assigned_faculty: { id: 90001, name: 'Faculty Owner A', email: 'faculty.owner@kucet-test.example' }`, `counts: { total: 68, batch_1: 0, batch_2: 0, unallocated: 68 }`.
  - **DOM & Previews**: Displayed `Assigned faculty: Faculty Owner A`, `Allocation status: DRAFT`, `Total Cohort: 68`, NO oversight banner, enabled range controls; `Preview Batch 1` (`R1-R30` -> `28`), `Preview Batch 2` (`R31-R99, L1-L99` -> `40`), and `Calculate & Preview Both Ranges` -> HTTP `200`, `warnings: []`, DOM `28` + `40`, `Unallocated: 0`.
  - Opening `/staff/faculty/lab-allocations` without query params defaulted to `CSE` / Sem `7` / `PE4109CS`.
- **Secondary Faculty B (`210001`) & Unrelated Faculty (`3`) Negative Checks**:
  - `Secondary Faculty B (210001)`: `GET /api/staff/hod/lab-batches?...&subject_code=PE4109CS` -> HTTP **`403`** (`FORBIDDEN_ALLOCATION_ACCESS`); `POST /api/staff/hod/lab-batches/preview` -> HTTP **`403`** (`FORBIDDEN_ALLOCATION_ACCESS`).
  - Unrelated faculty (`3`): `GET /api/staff/hod/lab-batches?...&subject_code=PE4109CS` -> HTTP **`403`** (`FORBIDDEN_ALLOCATION_ACCESS`).
- **Database Cleanup & State Check**: `pe_owner = 90001`, `pe_allocs = 0` (clean DRAFT-ready state), `total_assignments = 13`, `total_students = 1285`.
- **Resolution Status**: Live browser acceptance passed for Faculty Owner A (`90001`) on real `PE4109CS`; no remaining blockers.

---

## 7. Next.js Dev (`localhost:3000`) Subject-Loading Fix Verification

### 7.1 Before/After Browser Evidence (`next dev`, `Faculty Owner A`, `90001`)
- **Before Fix (`repro_dev_no_subjects.mjs` on `http://localhost:3000/staff/faculty/lab-allocations?branch=CSE&semester=7&academic_year=2026-27&subject=PE4109CS`):**
  - Rendered `Branch = "CSE"` (while internal state was `""`), `Semester = "1" ("Semester 1")`, `Academic Year = ""`, `Laboratory Subject = "" ("No subjects found", disabled)`, `Total Cohort = 0`, `Batch 1 = 0`, `Batch 2 = 0`, `Unallocated = 0`, with zero `/api/staff/hod/available-subjects` or `/api/staff/hod/lab-batches` requests fired.
- **After Fix (`verify_port3000_client.mjs` on live `next dev` port `3000` + `college_db`):**
  1. **Exact Supplied URL Load:**
     - `Branch`: `'CSE'`, `Semester`: `'7'`, `Academic Year`: `'2026-27'`, `Laboratory Subject`: `'Python Lab (PE4109CS)'` (`18` options loaded: placeholder + `17` CSE Sem 7 syllabus subjects).
     - `Assigned faculty: Faculty Owner A`, `Total Cohort: 68`, `Batch 1 Enrolled: 34`, `Batch 2 Enrolled: 34`, `Unallocated: 0` (reflecting Faculty Owner A's existing `PUBLISHED` row `lab_batch_allocations.id = 90001`), `hasNoSubjectsFound: false`, `hasOversightBanner: false`, `peIsPublishedLocked: true`.
  2. **Unpublished Assigned Subject (`PE4102CS`) Controls & Read-Only Preview:**
     - Selecting `PE4102CS` (`Software Testing`) on the same page showed `b1Disabled: false`, `b2Disabled: false`, `Total Cohort: 68`, `0 / 0 / 68`; executing `Calculate & Preview Both Ranges` (`R1-R30` + `R31-R99, L1-L99`) returned HTTP `200` (`28` Batch 1, `40` Batch 2, `0` Unallocated) with zero DB writes.
  3. **Reload Persistence (`page.reload()`):**
     - Reloading `?branch=CSE&semester=7&academic_year=2026-27&subject=PE4109CS` restored `CSE`, `7`, `2026-27`, `PE4109CS`, `Python Lab (PE4109CS)`, `Faculty Owner A`, and `Total Cohort: 68`.
  4. **Manual Selection Without Query Params:**
     - Opened `/staff/faculty/lab-allocations`, switched to `Semester 5` (deliberately cleared `selectedSubject` to `''` while preserving `CSE` and `2026-27`), toggled `Branch` `CSD -> CSE`, set `Semester = 7`, confirmed `Python Lab (PE4109CS)` appeared, selected `PE4109CS`, and loaded `Total Cohort: 68` + `Faculty Owner A`.
  5. **Invalid URL Subject (`?subject=NO_SUCH_LAB`):**
     - Rendered `Requested Subject Not Available` alert, selected `""` (`Select Laboratory Subject...`), `hasNoSubjectsFound: false`.
  6. **API Error (`HTTP 500` on `available-subjects`):**
     - Rendered `Unable to Load Subjects` alert with `Retry` button and dropdown text `"Unable to load subjects"`, `hasNoSubjectsFound: false`.
  7. **Stale Delayed Async Response Race (`Semester 5` delayed `1400ms` before switching back to `Semester 7`):**
     - Confirmed `Semester = '7'`, `Branch = 'CSE'`, and `PE4109CS` remained intact after the delayed Sem 5 response resolved.
  8. **Negative Authorization & DB Baseline Check:**
     - Secondary Faculty B (`210001`): `GET /api/staff/hod/lab-batches?...&subject_code=PE4109CS` -> HTTP **`403`**.
     - Verified `college_db`: `pe_owner = 90001` (`420014` unchanged), `pe_allocs = 1` (untouched pre-existing user-published `90001`), `total_assignments = 13`, `total_students = 1285`.

### 7.2 Network Evidence Captured on `next dev`
- `GET /api/staff/hod/available-subjects?branch=CSE&semester=7` -> HTTP **`200`**, `17` subjects returned (including `PE4109CS` Python Lab).
- `GET /api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS` -> HTTP **`200`**, `mode: 'ASSIGNED_FACULTY'`, `counts.total: 68`.
- `POST /api/staff/hod/lab-batches/preview` (on `PE4102CS`) -> HTTP **`200`**, `28` + `40` resolved.

### 7.3 Automated Regression, Build, Lint, Schema & Security Verification
All final checks were re-executed after all edits; see the verified latest run totals (`tests/unit/academic/lab-allocation-filters.test.js` + full academic/staff suite, `eslint`, `npm run db:check`, `npm run security:scan`, `npm run build`).

---

## 8. Shared Allocation, Scope Switching & Reconciliation Verification (Parts A, B, C)

### 8.1 New Regression Test Suites
- **`tests/unit/academic/shared-faculty-lab-allocation.test.js` (`4` test blocks passed):**
  - Co-teaching two active faculty (`Faculty Owner A 90001` + `Secondary Faculty B 210001`) on `PE4109CS`: shared `DRAFT` create -> edit -> `PUBLISH`, identical published rosters, both locked (`409 ALLOCATION_LOCKED_FOR_PERIOD`) after publish.
  - Removed faculty (`is_active = false`): loses `GET`/`POST`/`PUT`/`preview` access (`403`) and disappears from `assigned_faculty_list` & cohort list.
  - HOD read-only oversight & unrelated faculty `403` boundaries preserved.
  - Concurrent `ER_DUP_ENTRY` (`version = 1`) simulation in `LabBatchAllocationService.saveAllocation()`: cleanly resolves to `409 ALLOCATION_LOCKED_FOR_PERIOD` with single published row.
- **`tests/unit/api/staff/attendance-scope-switching-and-conflict.test.js` (`9` tests passed):**
  - Rejects Batch 2-only `34`-student payload submitted under `batch_number = 0` (`400 PARTIAL_WHOLE_CLASS_ROSTER`).
  - Rejects mixed `Whole Class (0)` vs `Batch 1 (1)` / `Batch 2 (2)` in the same `(assignment_id, date, session)` slot (`409 ATTENDANCE_SCOPE_CONFLICT`) across `POST /attendance`, `POST /attendance/session`, and `POST /attendance/bulk-sync`.
  - Confirms disjoint Batch 1 + Batch 2 sessions in the same `(assignment_id, date, session)` slot still succeed (`200`).
  - Confirms deactivated assignment (`is_active = false`) blocked (`403`), `reuse/session-data` rejects Batch 2 -> Whole Class cross-scope copy (`400`), and `FacultyAttendanceContext` includes `AbortController`, monotonic sequence refs, synchronous `setBaseStudents([])` reset, and `isRosterReady` guards.

### 8.2 Live Standalone Playwright + `college_db` Isolated Verification (`PE4110CS` Fixture, Full Cleanup)
Verified against `.next/standalone/server.js` connected to `college_db` using temporary synthetic co-teaching assignments (`PE4110CS`, CSE Sem 7, `2026-27`, `690022` Faculty Owner A + `690023` Secondary Faculty B; zero edits to official `PE4109CS` `420014` or `16-12-2026` sessions `1170066`/`1170067`/`1170068`):
- **Part A Live:** Secondary Faculty B UI displayed both co-assigned faculty (`Faculty Owner A`, `Secondary Faculty B`) and Faculty Owner A's `34+34` draft without read-only oversight; Secondary Faculty B published (`200`); Faculty Owner A hit `409` immutability; unrelated faculty hit `403`; deactivating Secondary Faculty B revoked Secondary Faculty B (`403`) and left `[90001]` in `assigned_faculty_list`.
- **Part B Live (Chromium):** Opened `/staff/faculty/attendance/690022/take/manual` -> switched `Batch 2` (`34` rows after selecting `2026-12-16`) -> switched to `Whole Class` (`Active Scope: Whole Class • 68 Students`, `68` DOM rows) -> `Confirm Present All` posted `batch_number = 0` with `68` students (`200`) -> `page.reload()` + re-selecting `2026-12-16` confirmed all `68` rows `PRESENT` -> `export/pdf?format=overall` and `format=full` returned `200 application/pdf` -> partial `34`-student Whole Class POST rejected (`400 PARTIAL_WHOLE_CLASS_ROSTER`) -> same-slot Batch 1 POST rejected (`409 ATTENDANCE_SCOPE_CONFLICT`).
- **Baseline Integrity Confirmed:** Post-cleanup snapshot confirmed `PE4109CS` `lab_batch_allocations.id = 90001` and `attendance_sessions` `1170066`/`1170067`/`1170068` (`34`/`34`/`34` linked rows) 100% untouched.

### 8.3 Part C Official Record Forensic Audit (`college_db`, Read-Only)
- Completed full 68-student `2026-12-16` reconciliation in [`PE4109CS_ATTENDANCE_SCOPE_AND_RECONCILIATION_AUDIT.md`](./PE4109CS_ATTENDANCE_SCOPE_AND_RECONCILIATION_AUDIT.md), accounting mathematically for `34/34` (`100%`), `16/12/2026 S1: 34/68`, `S1 B1: 34/34`, `S2 B1: 34/34`, and register totals `340 PRESENT / 34 ABSENT / 91%`, with a zero-mutation repair proposal awaiting owner approval.
