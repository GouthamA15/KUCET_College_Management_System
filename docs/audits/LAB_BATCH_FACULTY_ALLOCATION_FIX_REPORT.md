# KUCET CMS — Lab Batch Assigned-Faculty Allocation Fix Report

**Target Branch:** `testvanilla`  
**Audit / Prior Baseline Commit:** `58ad2f8410e527e12f5357b6570f7d587a086fee`  
**Testing Database Verified:** TiDB Serverless (`college_db`)  
**Target Practical Scope Audited:** `PE4109CS` ("Python Lab", `subject_type = 'lab'`), CSE, Semester 7, Academic Year `2026-27`  
**Status:** Fixed and verified end to end (zero schema migrations required)

---

## 1. Exact Root Cause of the Assigned-Faculty Allocation Failure

Four interlocking bugs across authentication metadata usage, subject/assignment lookup APIs, frontend initialization, and inconsistent authorization/range diagnostics prevented an officially assigned practical faculty member from managing Batch 1 and Batch 2 allocations reliably:

1. **Unordered Multi-Affiliation `user.branch` & Wrong-Branch HOD Assignment Bleed:**
   - In `college_db`, the officially assigned faculty member for `PE4109CS` (CSE Sem 7, `2026-27`, `faculty_subject_assignments.id = 420014`) is `staff_account_id = 210001` (`Secondary Faculty B`, `faculty.coteacher@kucet-test.example`).
   - Account `210001` holds both `FACULTY` and `HOD` roles: her active `faculty_hod_assignments` record (`id = 150001`) is for `IT`, while `staff_academic_affiliations` contains three rows (`CSD` id `780015`, `CSE` id `780016`, `IT` id `780017`).
   - `src/app/api/staff/faculty/assignments/route.js` checked `if (user.is_hod && user.branch)` instead of resolving actual HOD department branches (`hod_branches` / `hod_department_code`), while `src/app/api/auth/employee-login/route.js` selects an unordered `LIMIT 1` affiliation row (`CSD`) as `user.branch`. This caused assignments outside the faculty member's own teaching rows (and outside her actual HOD department) to mix into the assignment list.
   - `src/app/api/staff/hod/available-subjects/route.js` ignored the `?branch=` query parameter completely and queried `inArray(syllabusStructure.branch, branchesList)`, leaking `CSD` and `IT` subjects into `CSE` Semester 7 subject lists. In `src/app/staff/faculty/lab-allocations/page.js`, selecting or defaulting onto an unowned leaked lab flipped `can_manage_allocation` to `false`, displaying **Administrative Oversight Mode (Read-Only)**.

2. **Non-HOD Faculty Academic-Year `403` Trap (`lab-allocations/page.js`):**
   - Plain faculty accounts without HOD/coordinator privileges who opened `/staff/faculty/lab-allocations` without `?academic_year=` triggered `fetch('/api/staff/hod/timetable-instances')`, which returned HTTP `403` and left `selectedAcademicYear === ''`.
   - As a result, `fetchAllocation()` exited early and `isAssignedToSelected` evaluated to `false`, locking plain assigned faculty into read-only mode.

3. **Frontend Permission & State Race Bugs (`src/app/staff/faculty/lab-allocations/page.js`):**
   - `canManageFromApi` was never reset or sequence-guarded (`fetchSeqRef`) across subject/branch/semester transitions, allowing stale `false` permission flags to persist.
   - `isAssignedToSelected` checked assignment subject/branch/semester/year without matching `staff_account_id === staffData.id`, and `useEffect` depended on `[staffData?.branch]`, triggering duplicate initialization races.
   - UI lacked several Section 8 elements: `Lab Batch Allocation — {selectedSubject}` header context, resolved `Assigned faculty`, Batch 1 / Batch 2 editable name inputs, separate `Preview Batch 1` / `Preview Batch 2` buttons, hidden range/Save/Publish controls for oversight observers, exact `"Administrative Oversight Mode — Read-Only"` and `"Published batch allocation is locked until the semester ends."` banners, and version/audit history display.

4. **Inconsistent API Permission Helpers & Incomplete Range Diagnostics (`LabBatchAllocationService.js`, `lab-batches/route.js`, `preview/route.js`):**
   - `GET /api/staff/hod/lab-batches`, `POST /api/staff/hod/lab-batches`, and `POST /api/staff/hod/lab-batches/preview` implemented separate inline `hasAdministrativeOversight` / `isAssigned` checks.
   - Read-only oversight observers could invoke `POST /api/staff/hod/lab-batches/preview` with mutation range payloads instead of receiving HTTP `403 FORBIDDEN_ALLOCATION_OWNER`.
   - `previewBatchAllocation` did not flag malformed/inverted ranges (`INVALID_RANGE`), intra-batch duplicate tokens, unresolved roll warnings, or unprefixed Regular/Lateral serial collisions (`AMBIGUOUS_ROLL_RANGE`).

---

## 2. Classification of Root Causes

| Subsystem | Involved? | Exact Finding |
| :--- | :--- | :--- |
| Authentication identity / affiliation fallback | **Yes** | `employee-login` sets `user.branch` from unordered `LIMIT 1` affiliation (`CSD`), triggering downstream wrong-branch queries when treated as HOD branch. |
| Faculty assignment lookup | **Yes** | `assignments/route.js` used `user.branch` instead of `hod_branches`/`hod_department_code` for HOD scoping; UI defaulted/merged unowned HOD-branch subjects into `selectedSubject`. |
| Role precedence | **Yes** | Page permission & `available-subjects` treated global `is_hod` flags across unrelated branches (`CSE` when user is `IT` HOD), overriding clean assigned-faculty scoping. |
| Page permission data & UI | **Yes** | Missing `canManageFromApi` reset/sequence guard, `403` `timetable-instances` fallback for plain faculty, missing assigned faculty metadata & Section 8 UI controls. |
| Preview API | **Yes** | Lacked canonical `resolveLabAllocationPermissions()` enforcement against read-only observers passing range inputs, and lacked permission `meta`. |
| Range parser & preview validator | **Yes** | Lacked `analyzeRangeInput()` structured validation for invalid syntax, ambiguous Regular/Lateral serial collisions, unresolved roll warnings, and duplicate tokens. |
| Draft-save & Publish APIs | **Partial** | `LabBatchAllocationService.saveAllocation()` & `publishAllocation()` already enforced owner-only writes and HTTP `409` active-period locks, and now share the canonical `resolveLabAllocationPermissions()` boundary on `route.js`. |

---

## 3. Files Modified & Added

| File | Summary of Changes |
| :--- | :--- |
| `src/services/academic/LabBatchAllocationService.js` | Added canonical `resolveLabAllocationPermissions()` (assigned practical faculty owns writes even if holding another department's HOD role; HOD/Coordinator/Principal/Admin get strict Read-Only Oversight; others denied with structured `logger.warn`); added `analyzeRangeInput()` and wired `INVALID_RANGE`, `AMBIGUOUS_ROLL_RANGE`, `BATCH_OVERLAP`, `warnings`, `unresolved_tokens`, `duplicate_tokens`, and `batch_1_student_ids`/`batch_2_student_ids` into `previewBatchAllocation()`; enriched `getAllocation()` with `history` (`versions` + `audit_logs`). |
| `src/app/api/staff/hod/lab-batches/route.js` | Replaced duplicate inline permission logic in `GET` and `POST` with `LabBatchAllocationService.resolveLabAllocationPermissions()`, returned consistent `meta` (`can_manage_allocation`, `is_read_only_oversight`, `mode`, `assigned_faculty`, `assigned_faculty_list`), and enforced HTTP `403 FORBIDDEN_ALLOCATION_OWNER` for non-owners on `POST` and `PUT`. |
| `src/app/api/staff/hod/lab-batches/preview/route.js` | Wired `resolveLabAllocationPermissions()`, returned `403 FORBIDDEN_ALLOCATION_OWNER` when read-only observers or unassigned faculty attempt range preview, and included permission `meta` in successful responses. |
| `src/app/api/staff/faculty/assignments/route.js` | Scoped HOD branch expansion strictly to `[hod_branches, hod_department_code]` (falling back to `user.branch` only when HOD branches are absent) using `inArray`, preventing unordered `CSD` affiliation leakage. |
| `src/app/api/staff/hod/available-subjects/route.js` | Honored `?branch=` query parameter with branch authorization checks, expanded oversight role detection to `super_admin` / `principal` / `is_designated_supervisor`, and eliminated cross-branch subject leaks (`CSD`/`IT` subjects appearing in `CSE` queries). |
| `src/app/staff/faculty/lab-allocations/page.js` | Hydrated academic year reliably via `/api/staff/me` without triggering `403` for non-HOD faculty; prioritized `staff_account_id === staffData.id` assignments; added branch-scoped `hasOversightForSelected`; added request sequence guard (`fetchSeqRef`); updated UI to meet all Section 8 criteria (`Lab Batch Allocation — PE4109CS`, Branch/Semester/Academic Year/Assigned faculty/Status display, Batch 1 & 2 name inputs, separate Preview Batch 1 / Preview Batch 2 / Preview Both buttons, warning/error display, exact `"Administrative Oversight Mode — Read-Only"` and `"Published batch allocation is locked until the semester ends."` banners, hidden write controls for observers, and allocation history display). |
| `tests/unit/academic/pe4109cs-faculty-allocation-workflow.test.js` | Added end-to-end route + service regression test suite covering Test Groups A–E. |

---

## 4. Permission Behavior Summary

### Assigned Practical Faculty (`faculty_subject_assignments` owner for exact scope)
- `GET /api/staff/hod/lab-batches`: `200`, `meta.can_manage_allocation = true`, `meta.is_read_only_oversight = false`, `meta.mode = 'ASSIGNED_FACULTY'`.
- Full access on `/staff/faculty/lab-allocations` to view `Lab Batch Allocation — PE4109CS`, configure Batch 1 & Batch 2 names and roll-number ranges (`R1-R30`, `L64-L71`, non-contiguous rolls), preview both Regular and Lateral students, save/edit `DRAFT`, and `Publish Allocation`.
- Once published (`status = 'PUBLISHED'`), UI locks membership fields and displays `"Published batch allocation is locked until the semester ends."`; server rejects subsequent membership changes with HTTP `409 ALLOCATION_LOCKED_FOR_PERIOD`.
- Co-holding an administrative role (e.g., `Secondary Faculty B` as `IT` HOD while teaching `CSE` `PE4109CS`) does **not** downgrade assigned faculty ownership to read-only oversight.

### HOD, First-Year Coordinator, Principal, Admin (Non-Owner Oversight)
- `GET /api/staff/hod/lab-batches`: `200` within authorized academic scope, `meta.can_manage_allocation = false`, `meta.is_read_only_oversight = true`, `meta.mode = 'ADMINISTRATIVE_OVERSIGHT'`, returning current batch rosters and `history` (`versions` + `audit_logs`).
- UI renders **`Administrative Oversight Mode — Read-Only`** with zero editable range inputs, zero Batch 1/2 edit controls, and no `Save Draft` or `Publish Allocation` buttons.
- `POST /api/staff/hod/lab-batches/preview`, `POST /api/staff/hod/lab-batches`, and `PUT /api/staff/hod/lab-batches` all reject with **HTTP `403 FORBIDDEN_ALLOCATION_OWNER`**.

### Unauthorized Faculty
- Faculty teaching another subject, another branch, another semester, or having no assignments receive **HTTP `403 FORBIDDEN_ALLOCATION_ACCESS`** (`GET`) and **HTTP `403 FORBIDDEN_ALLOCATION_OWNER`** (`POST` / `PUT` / `POST preview`). Server derives `user.id` strictly from authenticated session cookies; payload fields (`staff_id`, `created_by_staff_id`) are ignored.

---

## 5. Policy Invariants Confirmed Intact

- **Two-Batch Limit (`1` and `2`, plus Whole Class `0`):** Strictly preserved in schema, Zod schemas, `LabBatchAllocationService`, and UI columns. No Batch 3 or N-batch support was added.
- **Active-Semester Immutability:** Preserved via transactional `SELECT ... FOR UPDATE` (`execLockable`), `409 ALLOCATION_LOCKED_FOR_PERIOD` on published scope mutations, and `409 PRIOR_SEMESTER_STILL_ACTIVE` against `semesters` end-date calendar boundaries (`hasSemesterEnded`).
- **Database Migrations:** Zero schema migrations created or executed (`npm run db:check` verified 101 tables / 42 migrations consistent).


---

## 6. Follow-up Investigation & Fixes (Async State Races, Cross-Branch Oversight Leak & Cohort Preload)

### 6.1 Reproduced Contradictory State & Root Cause
Even when `faculty_subject_assignments.id = 420014` (`staff_account_id = 210001`, `PE4109CS`, `CSE`, Sem 7, `2026-27`) resolves server-side as `ASSIGNED_FACULTY`, the following secondary defects caused contradictory read-only UI / `0`-student cohort / mixed-subject behavior under out-of-order requests, missing initial allocations, or cross-affiliation HOD accounts:

1. **Why Cohort Count Showed `0` Alongside `Allocation status: DRAFT`:**
   - `GET /api/staff/hod/lab-batches` previously returned `{ data: null }` whenever no row existed in `lab_batch_allocations`.
   - `src/app/staff/faculty/lab-allocations/page.js` fell back to a second `POST /api/staff/hod/lab-batches/preview` call **only** when `apiCanManage === true`; whenever `apiCanManage` was `false` or failed, `allStudents` was set to `[]` (`Total Cohort: 0`) while `allocationStatusLabel` still defaulted to `'DRAFT'` whenever `selectedSubject` was non-empty.
   - Additionally, `IT` Semester 7 in `college_db` genuinely has `0` active students (compared to `68` in `CSE` Sem 7 and `5` in `CSD` Sem 7).

2. **Why `available-subjects` Could Expose Mixed Subjects & Unrelated HOD Branches:**
   - `src/app/api/staff/hod/available-subjects/route.js` still built its HOD branch list from `staff_academic_affiliations` (`['CSE', 'CSD', 'IT']`) rather than restricting HODs strictly to `hod_branches` / `authorized_branches` (`['IT']` for Secondary Faculty B).

3. **Why Out-of-Order Requests & API Errors Could Overwrite Editor Mode:**
   - `fetchSubjects()` lacked a sequence guard and `AbortController`, so slower responses from an earlier branch/semester could overwrite `availableSubjects` and `selectedSubject`.
   - Switching Branch or Semester did not synchronously clear `selectedSubject`, `assignedFacultyInfo`, `canManageFromApi`, or abort in-flight allocation fetches, allowing stale state (`Assigned faculty: Secondary Faculty B`) or errors to render under a mismatched permission flag (`!canManageCurrent && canManageFromApi !== null` triggering `"Administrative Oversight Mode — Read-Only"`).
   - Authenticated user transitions (`staffData.id` changes) did not reset state or re-run initialization.

### 6.2 Follow-up Code Corrections Applied
- **`src/services/academic/LabBatchAllocationService.js`**:
  - Added `getUnconfiguredCohortOverview({ academicYear, branch, semester })` returning actual active cohort students (`unallocated_students` + `counts.total`) even before the first `DRAFT` is saved.
  - Hardened `isFacultyAssignedToPractical` to verify `is_active !== false && is_active !== 0` and normalize branch/subject parameters, and supported `user.id ?? user.staffId` in `resolveLabAllocationPermissions()`.
- **`src/app/api/staff/hod/lab-batches/route.js`**:
  - Populated `GET /api/staff/hod/lab-batches` with `getUnconfiguredCohortOverview()` whenever `getAllocation()` returns `null`, and returned `{ academic_year, branch, semester, subject_code, ...permissions }` in `meta`.
- **`src/app/api/staff/hod/available-subjects/route.js`**:
  - Restricted HOD branch resolution strictly to `authorized_branches` / `hod_branches` / `hod_department_code` (using `staffAcademicAffiliations` only as fallback if explicit HOD branch claims are absent), blocking cross-department subject leakage (`403` when `IT` HOD requests `CSE`).
- **`src/app/staff/faculty/lab-allocations/page.js`**:
  - Added explicit `permissionMode` state (`null | 'LOADING' | 'ASSIGNED_FACULTY' | 'ADMINISTRATIVE_OVERSIGHT' | 'UNAUTHORIZED' | 'ERROR'`) so `"Administrative Oversight Mode — Read-Only"` is rendered **strictly** when `permissionMode === 'ADMINISTRATIVE_OVERSIGHT'` (never on HTTP `403`, HTTP `500`, network failure, or loading).
  - Added `AbortController` + sequence guards (`initSeqRef`, `subjectsSeqRef`, `fetchSeqRef`, `activeSelectionRef`) on both subject loading and allocation fetching, synchronous transient-state reset on branch/semester/year/subject changes, and full state reset on authenticated user ID changes.

### 6.3 Safety & Environment Confirmations
- **Production Safety:** Zero production databases (`kucet_cms`), VPS paths (`/var/www/kucet-cms`), or storage paths (`/var/www/kucet-storage`) were accessed. All live tests ran against `college_db`.
- **Database Migrations:** Zero schema migrations were created or executed (`npm run db:check` passed).
- **Published-Period Immutability:** Intact (`409 ALLOCATION_LOCKED_FOR_PERIOD` verified against TiDB `college_db`).
- **Synthetic Test Data Cleanup:** All temporary synthetic rows created under `SYNTH_4109TEST` were deleted and `college_db` baseline counts (`target_allocs: 0`, `students: 1285`, `assignments: 13`) were verified restored.


---

## 7. Actual Assigned Faculty Correction — Faculty Owner A

### 7.1 Verified Account Identity (`Faculty Owner A` in `college_db`)
Read-only queries against TiDB Serverless `college_db` established the exact account mapping:
- **`staff_accounts.id` (`user.id` / `staffId`)**: `90001`
- **Name**: `Faculty Owner A`
- **Email**: `faculty.owner@kucet-test.example`
- **Employee ID**: `KU-SYNTH-001` (`staff_category = 'FACULTY'`, `designation = 'Professor'`, `account_status = 'ACTIVE'`)
- **`staff_account_roles`**: `['FACULTY', 'HOD']`
- **Active HOD Assignment (`faculty_hod_assignments`)**: `id = 90005`, `department_code = 'CSE'`, `academic_year = '2026-27'`, `is_active = 1` (`start_date = 2026-08-08`, `end_date = 2027-02-09`)
- **Branch Affiliations (`staff_academic_affiliations`)**: `CSE` (`960004`), `CSD` (`960005`), `IT` (`960006`)
- **Active Faculty Subject Assignments (`faculty_subject_assignments`)**:
  - `id = 450014`: `PE4102CS` (`Software Testing`, CSE, Sem 7, `2026-27`, `is_active = 1`)
  - `id = 510014`: `PC3101IT` (`Database Management Systems`, IT, Sem 5, `2026-27`, `is_active = 1`)
- **`issueStaffAuthCookie` / `getAuthUser` / `/api/staff/me` identity check**: Correctly resolves `user.id = 90001`, `staffId = 90001`, `role = 'faculty'`, `is_hod = true`, `hod_branches = ['CSE']`, `hod_department_code = 'CSE'`, `branches = ['CSE', 'CSD', 'IT']`. There is zero ID-mapping defect between login, JWT, `/api/staff/me`, and `faculty_subject_assignments.staff_account_id`.

### 7.2 Root Cause Classification: **Case B (Database Source-of-Truth Discrepancy)**
Inspection of `faculty_subject_assignments` and `faculty_subject_interests` in `college_db` for `PE4109CS` (`CSE`, Semester 7, `2026-27`) confirmed:
- **`faculty_subject_assignments.id = 420014`**: `staff_account_id = 210001` (`Secondary Faculty B`, `faculty.coteacher@kucet-test.example`), `subject_code = 'PE4109CS'`, `subject_name = 'Python Lab'`, `branch = 'CSE'`, `course_semester = 7`, `academic_term = 1`, `academic_year = '2026-27'`, `is_active = 1`.
- **`faculty_subject_interests.id = 180001`**: `staff_account_id = 210001` (`Secondary Faculty B`), `PE4109CS`, `status = 'APPROVED'` (`reviewed_by = 180001` on `2026-08-30`).
- **Active assignments for `PE4109CS` pointing to `90001` (`Faculty Owner A`)**: **None (`0` rows)**.
- **Historical dependencies on `420014`**: `0` `attendance_sessions` rows and `0` `student_marks` rows reference `assignment_id = 420014`, and `0` `lab_batch_allocations` rows exist for `PE4109CS`.

Therefore, **Case B applies**: the application resolved Faculty Owner A (`90001`) accurately and enforced the exact ownership rule (`420014` belongs to `210001`), classifying CSE HOD Faculty Owner A (`90001`) as `ADMINISTRATIVE_OVERSIGHT` Read-Only on `PE4109CS` solely because `college_db` still lists `staff_account_id = 210001` (`Secondary Faculty B`) on record `420014`.

### 7.3 Approved Data Correction Applied in `college_db`
Following explicit owner approval (`"approve the PE4109CS reassignment"`), `faculty_subject_assignments.id = 420014` in `college_db` (`SELECT DATABASE() === 'college_db'`) was updated with a scoped single-row `UPDATE`:

- **Before (`faculty_subject_assignments.id = 420014`):** `{ id: 420014, staff_account_id: 210001, faculty_name: 'Secondary Faculty B', subject_code: 'PE4109CS', subject_name: 'Python Lab', branch: 'CSE', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: 1 }` (`0` `attendance_sessions`, `0` `lab_batch_allocations`).
- **After (`faculty_subject_assignments.id = 420014`):** `{ id: 420014, staff_account_id: 90001, faculty_name: 'Faculty Owner A', subject_code: 'PE4109CS', subject_name: 'Python Lab', branch: 'CSE', course_semester: 7, academic_term: 1, academic_year: '2026-27', is_active: 1 }`.
- **Unchanged Scope Check:** `total_assignments = 13`, active `PE4109CS` assignments = `1`, `lab_batch_allocations` for `PE4109CS` = `0`, `faculty_subject_interests.id = 180001` preserved untouched as historical review data.

### 7.4 Code & Test Updates Completed
- Relabeled [pe4109cs-faculty-allocation-workflow.test.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/academic/pe4109cs-faculty-allocation-workflow.test.js) explicitly as testing Secondary Faculty B's (`210001`) legacy fixture row (`420014`) rather than Faculty Owner A's institutional ownership.
- Added dedicated regression suite [sune-pe4109cs-faculty-allocation.test.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/academic/sune-pe4109cs-faculty-allocation.test.js) verifying Faculty Owner A's (`staff_account_id = 90001`, `employee_id = KU-SYNTH-001`, `is_hod: true` for `CSE`) receives `ASSIGNED_FACULTY` and `can_manage_allocation: true`, completes Preview -> Draft -> Publish -> `409` Lock, rejects Secondary Faculty B (`210001`) and unrelated faculty (`3`) with `403`, and preserves Read-Only Oversight for any non-owner CSE HOD.

### 7.5 Post-Reassignment Live `PE4109CS` Acceptance Verified (`Faculty Owner A`, `90001`)
Re-ran live headless Chromium browser acceptance against `.next/standalone/server.js` connected to updated `college_db`:
- **Faculty Owner A (`staff_account_id = 90001`, `faculty.owner@kucet-test.example`)**:
  - `GET /api/staff/me` (`200`): `{ id: 90001, name: 'Faculty Owner A', employee_id: 'KU-SYNTH-001', role: 'faculty', is_hod: true, hod_branches: ['CSE'] }`.
  - `GET /api/staff/hod/lab-batches?academic_year=2026-27&branch=CSE&semester=7&subject_code=PE4109CS` (`200`): `mode: 'ASSIGNED_FACULTY'`, `can_manage_allocation: true`, `is_read_only_oversight: false`, `assigned_faculty: { id: 90001, name: 'Faculty Owner A', email: 'faculty.owner@kucet-test.example' }`, `counts: { total: 68, batch_1: 0, batch_2: 0, unallocated: 68 }`.
  - **DOM & Range Previews**: Displayed `Assigned faculty: Faculty Owner A`, `Allocation status: DRAFT`, `Total Cohort: 68`, NO `"Administrative Oversight Mode — Read-Only"` banner, and enabled Batch 1 / Batch 2 controls. Clicking `Preview Batch 1` (`R1-R30` -> `28`), `Preview Batch 2` (`R31-R99, L1-L99` -> `40`), and `Calculate & Preview Both Ranges` returned HTTP `200` (`warnings: []`, DOM `28` + `40`, `Unallocated: 0`) with zero synthetic allocations left in `college_db`.
  - Opening `/staff/faculty/lab-allocations` without query params defaulted cleanly to `CSE` / Sem `7` / `PE4109CS`.
- **Negative Authorization Checks**:
  - **Secondary Faculty B (`210001`)**: `GET /api/staff/hod/lab-batches?...&subject_code=PE4109CS` returned HTTP **`403`** (`FORBIDDEN_ALLOCATION_ACCESS`); `POST /api/staff/hod/lab-batches/preview` returned HTTP **`403`** (`FORBIDDEN_ALLOCATION_ACCESS`).
  - **Unrelated faculty (`3`)**: `GET /api/staff/hod/lab-batches?...&subject_code=PE4109CS` returned HTTP **`403`** (`FORBIDDEN_ALLOCATION_ACCESS`).
- **Database Baseline Preserved**: Verified `college_db` post-test state: `pe_owner = 90001`, `pe_allocs = 0`, `total_assignments = 13`, `total_students = 1285`.

---

## 8. Subject Dropdown `"No Subjects Found"` & React Strict-Mode Initialization Fix (`next dev` / `localhost:3000`)

### 8.1 Root Cause (File & Line References)
Backend APIs (`/api/staff/hod/available-subjects`, `/api/staff/faculty/assignments`, `/api/staff/hod/lab-batches`) were already functioning correctly (`200` with `17` CSE Sem 7 subjects and `68` active cohort students). The failure occurred strictly client-side in the prior [lab-allocations/page.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/staff/faculty/lab-allocations/page.js):
1. **React 19 Strict-Mode `init()` Deadlock (prior lines 57, 102–218):**
   - Mount 1 set `hasInitializedRef.current = true` *before* awaiting `/api/staff/faculty/assignments` and `/api/staff/me`.
   - Strict Mode cleanup immediately ran `active = false` during Mount 1's unmount, cancelling Mount 1's async resolution at `if (!active || ... ) return;`.
   - Mount 2 then immediately exited early at `if (hasInitializedRef.current && !isDifferentUser) return;`, and when `StaffContext` later populated `currentAuthStaffId`, `isDifferentUser` remained `false`. As a result, `myAssignments` stayed `[]`, `selectedBranch` stayed `''`, `selectedSemester` stayed `1`, `selectedAcademicYear` stayed `''`, and `selectedSubject` stayed `''` on `next dev` (`localhost:3000`).
2. **`<select value="">` Visual vs State Mismatch (prior lines 24, 859–867):**
   - Without a `<option value="">` placeholder, `<select value={selectedBranch}>` visually displayed `'CSE'` while React state `selectedBranch` was still `''`, causing manual Semester/Academic-Year changes to exit early in `fetchSubjects()` (`if (!selectedBranch || !selectedSemester) return;`) without fetching any subjects.
3. **Subject Wiping & Error-to-Empty Coercion (prior lines 303–357, 498–524):**
   - `handleBranchChange` / `handleSemesterChange` cleared `selectedSubject` and `availableSubjects` before inspecting the new scope's subject list, and non-fatal `try/catch` around `available-subjects` converted HTTP `500` or network errors into an empty dropdown showing `"No subjects found"`.

### 8.2 Files Changed & Purpose
- Created [labAllocationFilters.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/staff/faculty/lab-allocations/labAllocationFilters.js): Extracted deterministic `parseLabAllocationSearchParams`, `resolveInitialLabFilters`, `hasBranchOversightScope`, `buildAvailableSubjectList`, `resolveNextSubjectSelection`, and `buildLabAllocationQueryString` helpers. Prioritizes assigned practical subjects first, validates `?subject=` only after subject-list loading completes, preserves compatible subject selections on filter transitions, and clears incompatible ones deliberately.
- Updated [lab-allocations/page.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/staff/faculty/lab-allocations/page.js):
  - Replaced `hasInitializedRef` with Strict-Mode-safe `AbortController` cleanup (`initCompletedForStaffRef` set only upon completion) and `staffDataRef` so `StaffContext` resolving the same user never aborts mount initialization.
  - Applied URL parameters synchronously on client mount while deferring subject selection to `resolveNextSubjectSelection` after `availableSubjects` finishes loading.
  - Separated loading (`"Loading subjects..."`), API error (`"Unable to load subjects"` + `Unable to Load Subjects` alert with `Retry`), invalid URL subject (`Requested Subject Not Available` alert), and genuine empty (`"No subjects found"`) states.
  - Synchronized URL query parameters in-place via `window.history.replaceState` cleanly without router navigation loops.
  - Guarded `fetchAllocation` to run strictly after `fetchSubjects` settles and verifies `selectedSubject` belongs to `(selectedBranch, selectedSemester)`.
- Created [lab-allocation-filters.test.js](file:///run/media/admino/New%20Volume/User/Desktop/CMS/tests/unit/academic/lab-allocation-filters.test.js): Added `9` unit/integration tests covering all `15` required regression scenarios.

### 8.3 Confirmed `college_db` State & Assignment Integrity
- **`faculty_subject_assignments.id = 420014`:** Unchanged (`staff_account_id = 90001`, `PE4109CS`, `CSE`, Semester `7`, `2026-27`, `is_active = 1`).
- **Existing Allocation Preserved:** `college_db` contains user-published `lab_batch_allocations.id = 90001` (`PE4109CS`, `status: 'PUBLISHED'`, `published_at: 2026-12-17T12:41:16Z`, `created_by_staff_id: 90001`, `34` Batch 1 + `34` Batch 2 = `68` students); zero new allocation records were created during testing (`total_assignments = 13`, `total_students = 1285`).

---

## 9. Shared Subject Offering Allocation & Whole-Class Attendance Scope Remediation

### 9.1 Part A — Shared Offering-Level Lab Allocation & Multi-Faculty Co-Teaching
- **`src/services/academic/LabBatchAllocationService.js`:**
  - Updated `resolveLabAllocationPermissions()` (`assignedFacultyList`) and `hasFacultyAssignmentInCohort()` to filter inactive/removed faculty (`is_active !== false && is_active !== 0`) and deduplicate by `staff_accounts.id`.
  - Hardened `saveAllocation()` with duplicate-key race handling (`ER_DUP_ENTRY` / errno `1062` single atomic retry in a new transaction): concurrent first-time saves merge into the single offering-level `DRAFT`, and concurrent saves after a co-teacher's publish immediately fail closed with **HTTP `409 ALLOCATION_LOCKED_FOR_PERIOD`**. Original `created_by_staff_id` is preserved across shared draft updates while audit logs record each contributor (`performed_by_staff_id`).
- **`src/app/api/staff/hod/lab-batches/route.js`:** Excluded deactivated assignments (`is_active === false || is_active === 0`) when resolving a faculty member's cohort allocations (`!permissions.has_oversight_role`), plus guarded Zod error reading with `.issues?.[0]`.
- **`src/app/staff/faculty/lab-allocations/page.js`:** Tracked `assignedFacultyList` from `meta.assigned_faculty_list` and displayed all active co-assigned faculty names (`Assigned faculty: ...`) when multiple faculty share an offering.

### 9.2 Part B — Whole Class Attendance Scope Switching & Mixed-Scope Conflict Guard
- **`src/context/FacultyAttendanceContext.js`:**
  - Added `AbortController` + monotonic sequence counters (`studentsSeqRef`, `sessionSeqRef`, `statusSeqRef`) across `fetchBaseStudents`, `fetchActiveSession`, and `fetchAttendanceStatus`, plus `loadedBatchScope` / `isRosterReady` readiness state.
  - Switching `selectedBatch` (`Batch 2 -> Whole Class`, `Whole Class -> Batch 1/2`) now synchronously clears stale `baseStudents`, `batchAllocationMeta`, `attendanceStatusMap`, `existingSessionsForSelectedDate`, and `activeSession`, aborts prior fetches, and preserves the user's currently selected calendar date unless unset.
  - Guarded `cycleStudentStatus`, `confirmBulkAttendance`, and `handleSaveAttendance` against submitting while `loading || !isRosterReady`, preventing a stale Batch 2 roster (`34` students) from ever being submitted under `batch_number = 0`.
- **`src/components/staff/faculty/AttendanceSheet.js` & `src/components/staff/faculty/MobileAttendanceSheet.js`:**
  - Displayed explicit roster loading/active-scope indicators (`Whole Class • 68 Students`, `Batch 2 • 34 Students`) and disabled bulk/save actions while `loading || !isRosterReady`.
- **`src/app/api/staff/faculty/attendance/route.js`, `bulk-sync/route.js`, `session/route.js`, `reuse/session-data/route.js`:**
  - Added `LabBatchAllocationService.validateWholeClassSubmission()` to reject single-batch or incomplete rosters submitted with `batch_number = 0` when a two-batch allocation is `PUBLISHED` (**HTTP `400 PARTIAL_WHOLE_CLASS_ROSTER` / `INCOMPLETE_WHOLE_CLASS_ROSTER`**).
  - Enforced transactional slot-scope mutual exclusion in `POST /attendance`, `POST /attendance/bulk-sync`, and `POST /attendance/session`: mixing `Whole Class (0)` and `Batch 1/2` in the same `(assignment_id, date, session)` slot is rejected with **HTTP `409 ATTENDANCE_SCOPE_CONFLICT`**, eliminating `ON DUPLICATE KEY UPDATE session_id = VALUES(session_id)` overwrites against `uq_student_attendance` (while still permitting disjoint Batch 1 + Batch 2 sessions in the same slot).
  - Rejected attendance writes from deactivated assignments (`is_active === false || is_active === 0` -> HTTP `403`), and blocked copying a Batch-specific session into Whole Class in `reuse/session-data`.
- See also the complete 68-student official record audit & repair proposal in [`PE4109CS_ATTENDANCE_SCOPE_AND_RECONCILIATION_AUDIT.md`](./PE4109CS_ATTENDANCE_SCOPE_AND_RECONCILIATION_AUDIT.md).
