# KUCET College Management System — Comprehensive Lateral-Entry (TG ECET) Student Lifecycle Audit

**Audit Date:** December 16, 2026  
**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Branch Audited:** `testvanilla`  
**Baseline Commit:** `ec5b47b1e606a097dc1670936cf9a73251790234`  
**Audit Scope:** Read-only architecture discovery, database state inspection (`college_db`), workflow & code audit, and gap analysis (no application source or schema changes made).

---

## A. Executive Summary

- **Is lateral-entry support implemented?** **PARTIAL.** KUCET CMS already contains meaningful lateral-entry (`TG ECET`) building blocks across admission drafts, roll number generation (`YY567BBSSL` / `YY567T?BBSSL`), academic year/semester calculation (`calculateStudentYearAndSemester()`), faculty class lookup/marks SQL filters, 3-year financial span (`isYearAllowed()`), and Bonafide certificate classification (`resolveAcademicClassification()`).
- **Is it complete?** **NO.** Critical gaps exist in UI roll-number length enforcement (`MAX_ROLL = 10` blocking 11-character `T...L` roll numbers), SQL `CASE` ordering (`LIKE '%T%'` checked before `LIKE '%L'`), attendance reuse substring indexing (`SUBSTRING(roll_no, 9, 1) = 'L'`), `StudentService.getStudentsByYearAndBranch()`, and **completely absent** modules for external examination registration, hall tickets, SGPA/CGPA results, backlogs/supplementary exams, and automated semester promotion.
- **Highest-Risk Defects (P0):**
  1. `LoginPanel.js` (`MAX_ROLL = 10`) and `/staff/scholarship/student-records/page.js` (`MAX_ROLL = 10`) reject 11-character lateral roll numbers (`YY567TBBSSL`).
  2. Seven backend SQL queries check `WHEN roll_no LIKE '%T%'` before `WHEN roll_no LIKE '%L'`, misclassifying any `T...L` lateral student into Year 1 instead of Year 2.
  3. `src/app/api/staff/faculty/attendance/reuse/session-data/route.js` uses `SUBSTRING(roll_no, 6, 2)` and `SUBSTRING(roll_no, 9, 1) = 'L'`, which fails for 10-char (`L` at pos 10) and 11-char (`L` at pos 11) lateral roll numbers.
  4. `StudentService.getStudentsByYearAndBranch()` uses `year.slice(-2)` for both regular and lateral patterns instead of `startYear + 1` for lateral entry.
- **Readiness Rating:** **NOT READY FOR UNASSISTED PRODUCTION LATERAL-ENTRY LIFECYCLE** (`PARTIAL` for admission/auth/attendance/fees/certificates; `MISSING` for exams/results/promotion). Can safely admit `TG ECET` students into `students` **only** if roll numbers strictly use the 10-character `YY567BBSSL` format (without `T`) and P0 SQL/UI fixes are applied first.

---

## B. Student Classification Model (Phase 1)

| Attribute | Existing Field | Table | Current Usage | Lateral-Entry Support |
|---|---|---|---|---|
| Admission type | Derived from `roll_no` (`L` suffix) & `entrance_exam` | `students` (derived), `student_admission_drafts` (`entrance_exam`), `student_requests` (`admission_type`) | `validateRollNo()` returns `'Lateral'` or `'Regular'`; no dedicated column on `students` | **PARTIAL** |
| Entrance exam type | `entrance_exam` / `qualifying_exam` | `student_admission_drafts`, `student_academic_background` | Stores `'TG ECET'`, `'TG EAPCET'`, `'PGECET'`, `'Other'` | **VERIFIED** |
| ECET rank | `exam_rank` / `ranks` | `student_admission_drafts`, `student_academic_background` | Integer rank; used in `getExpectedScholarship()` | **VERIFIED** |
| Previous qualification | `inter_diploma_marks`, `inter_marks`, `previous_college_details` | `student_admission_drafts`, `student_academic_background` | Stores Diploma/Inter marks and previous institution | **PARTIAL** (shared field, no diploma branch/year columns) |
| Entry year | Derived from `roll_no` prefix `YY` (`20YY`) | `students` (derived), `student_admission_drafts` (`admission_year`) | `getEntryYearFromRoll()` | **VERIFIED** |
| Entry semester | None (implicit via `admissionType === 'Lateral'` -> Sem 3) | — | Hardcoded `+1` year offset in `calculateStudentYearAndSemester()` | **PARTIAL** |
| Current year | Derived (`calculateStudentYearAndSemester`) + `academic_offset_years` | `students` (`academic_offset_years`), `semesters` | Computed dynamically from `semesters` table + `roll_no` | **PARTIAL** (no persisted enrollment row) |
| Current semester | Derived (`(studentYear - 1) * 2 + calendarSemester`) | `semesters` (global calendar), `faculty_subject_assignments` | Computed dynamically; not stored per student | **PARTIAL** |
| Batch | Derived (`getBatchFromRoll()`) | — | `isLateral ? admissionYear - 1 : admissionYear` -> `YYYY-(YYYY+4)` | **VERIFIED** |
| Regulation | None | — | Not stored on `students` or `syllabus_structure` | **MISSING** |
| Branch | Derived from `roll_no` (`branchCodes`) & `branch` | `student_admission_drafts`, `faculty_subject_assignments`, `syllabus_structure` | `09=CSE, 30=CSD, 15=ECE, 12=EEE, 00=CIVIL, 18=IT, 03=MECH` | **VERIFIED** |
| Section | None (`0027_remove_class_section.sql` removed sections) | — | Lab batches only (`lab_batch_allocations`) | **NOT APPLICABLE** |
| Admission status | `status` | `student_admission_drafts` | `'DRAFT'`, `'PROCESSED'`, `'FINALIZED'`, `'REJECTED'` | **VERIFIED** |

---

## C. Module-by-Module Status Matrix

| Module | Current Implementation | Test Evidence | Status | Required Action |
|---|---|---|---|---|
| Admission | `src/app/admission/page.js`, `/api/public/admission`, `AdmissionDraftFinalizeService.js` | Unit tests in `tests/unit/admission-*` | **PARTIAL** | Add Diploma branch/completion year & ECET rank-card/TC document metadata |
| Student record creation | `AdmissionDraftFinalizeService.finalizeAdmissionDraft()`, `StudentProfileService.upsertStudent()` | Verified in code | **VERIFIED** | Keep `ROLL_TYPE_MISMATCH` guard |
| Roll number | `src/lib/rollNumber.js`, `src/lib/autoGenerateRollNumber.js` | `tests/unit/roll-number/` passed | **PARTIAL** | Align 10-char `YY567BBSSL` vs 11-char `YY567TBBSSL` across `canonicalizeRollNo` & UI |
| Authentication | `/api/student/login`, `src/lib/student-lifecycle.js`, `src/proxy.js` | `student-login.test.js` (23), `resumable-first-time-login.test.js` (12), `student-onboarding-lifecycle-audit.test.js` (11) | **PARTIAL** | Fix `MAX_ROLL = 10` in `LoginPanel.js` if 11-char `T...L` rolls are used |
| Email verification | `/api/student/send-update-email-otp`, `/api/student/verify-update-email-otp` | `resumable-first-time-login.test.js`, `student-onboarding-lifecycle-audit.test.js` | **VERIFIED** | None |
| Password setup | `/api/student/set-password`, `/api/auth/forgot-password/student` | `student-onboarding-lifecycle-audit.test.js` | **VERIFIED** | None |
| Academic placement | `calculateStudentYearAndSemester()`, `academic_offset_years` | `academic-utils` verified in code | **PARTIAL** | Fix `LIKE '%T%'` before `LIKE '%L'` in 7 SQL queries; add regulation/explicit enrollment |
| Semester progression | Dynamic via `semesters` table + `academic_offset_years` | None for promotion rules | **PARTIAL** | Build credit/promotion rule engine & detention/offset workflow |
| Subject allocation | `syllabus_structure`, `faculty_subject_assignments`, `elective_groups` | `timetable.test.js` (18) | **VERIFIED** | Add regulation column if multiple regulations coexist |
| Timetable | `/api/student/timetable`, `timetable_instances` | `timetable.test.js` (18) | **VERIFIED** | None |
| Attendance entry | `/api/staff/faculty/attendance/route.js`, `class-lookup/route.js` | `student-attendance-streak-security.test.js` (11) | **PARTIAL** | Fix `reuse/session-data/route.js` substring bug & `LIKE '%T%'` ordering |
| Attendance calculation | `StudentCertificateService`, `/api/student/attendance/*` | `student-attendance-streak-api.test.js` (6) | **VERIFIED** | None |
| Attendance eligibility | 75% condonation threshold in HOD/analytics | Verified in code | **PARTIAL** | Verify regulation-specific condonation rules |
| Fees | `src/lib/financial-utils.js`, `src/app/lib/academicYear.js`, `useFinancialRows.js` | Verified in code (`isYearAllowed` = 1..3 for Lateral) | **VERIFIED** | Confirm lateral fee parity vs regular with owner |
| Payments | `student_fee_payments`, `FinanceService.js`, `/api/admin/payments` | `payment-fraud-duplicate.test.js`, `payment-lifecycle-e2e.test.js` | **VERIFIED** | None |
| Examination registration | Not implemented | None | **MISSING** | Design & implement exam registration + backlog registration |
| Hall tickets | Not implemented | None | **MISSING** | Design & implement hall-ticket generation & attendance eligibility gate |
| Internal marks | `student_marks`, `/api/staff/faculty/marks/route.js` | Verified in code | **PARTIAL** | Fix `LIKE '%T%'` before `LIKE '%L'` in `marks/route.js` |
| Results (SGPA/CGPA) | Not implemented | None | **MISSING** | Design & implement semester results, credits, SGPA/CGPA |
| Student dashboard | `src/app/student/StudentDashboardClient.js`, `/api/student/me` | Verified in code | **VERIFIED** | Uses `calculateYearAndSemesterAsync()` |
| Staff/HOD dashboards | `/api/staff/faculty/students`, `class-lookup`, `AcademicMonitoringService` | Verified in code | **PARTIAL** | Fix `LIKE '%T%'` before `LIKE '%L'` in SQL `CASE` |
| Reports | `EvaluationReportService.js`, `attendance/export/*`, `export-students` | Verified in code | **PARTIAL** | Fix `LIKE '%T%'` ordering & `StudentService.getStudentsByYearAndBranch()` |
| Certificates | `StudentCertificateService.js`, `academicClassification.js`, `requests/download` | `tests/unit/bonafide/` | **VERIFIED** | Lateral Year II correctly classified as `yearsAtKucet = 1` (`ORDINARY`) |
| Student requests | `/api/student/requests/*` | Verified in code | **VERIFIED** | None |

---

## D. Database Status & Aggregate Counts (`college_db` Testing Database)

Read-only queries executed on `college_db` (`gateway01.ap-southeast-1.prod.aws.tidbcloud.com`):

- **Total tables:** `94`
- **Total `students`:** `1285`
  - **Lateral-entry roll pattern (`^[0-9]{2}567T?[0-9]{2}[A-Z0-9]{2}L$`):** `10`
  - **Regular roll pattern (`^[0-9]{2}567T[0-9]{2}[A-Z0-9]{2}$`):** `1275`
  - **Unknown / missing `roll_no`:** `0`
  - **Non-zero `academic_offset_years`:** `0` (`null_offset = 0`)
- **`student_admission_drafts`:** `18` total (`3` TG ECET, `15` TG EAPCET, `5` FINALIZED, `6` DRAFT)
- **`student_academic_background`:** `23` total (`1` TG ECET, `22` TG EAPCET)
- **Integrity checks:**
  - Duplicate `roll_no` groups: `0`
  - Orphaned `student_attendance` rows: `0`
  - Orphaned `student_fee_payments` rows: `0`
  - `student_fee_payments`: `7` rows (`2` distinct students)
  - `student_attendance`: `758` rows (`73` distinct students)
  - `student_marks`: `8` rows; `faculty_subject_assignments`: `13`; `semesters`: `1`
- **Classification note:** `students` has no persisted `admission_type` or `regulation` column; lateral-entry identification relies on `roll_no` ending in `L` and `student_academic_background.qualifying_exam = 'TG ECET'`.

---

## E. Detailed Workflow Diagrams

### 1. Lateral-Entry Admission & Roll Number Assignment
```text
Public / Staff Admission (/admission, /api/public/admission)
   └─ entrance_exam = 'TG ECET', inter_diploma_marks, exam_rank
        │
        ▼
student_admission_drafts (status: DRAFT -> PROCESSED)
        │  [autoGenerateRollNumber.js: continues (YY-1)567TBB__ serial -> YY567BBSSL]
        ▼
finalizeAdmissionDraft() [AdmissionDraftFinalizeService.js]
   ├─ Enforces parsed.admissionType === 'Lateral' for 'TG ECET'
   ├─ Upserts students, student_personal_details, student_academic_background
   └─ Marks draft FINALIZED & sends welcome email (DOB login)
```

### 2. Student Authentication & Onboarding
```text
LoginPanel.js (MAX_ROLL = 10 ⚠️ blocks 11-char T...L) -> POST /api/student/login
   ├─ password_hash IS NULL -> validateStudentDob() -> 15m JWT + 14d refresh
   ├─ ActivationGuard + src/proxy.js -> /student/settings/security
   ├─ OTP Email Verification (bound to sha256(otp:normalizedEmail))
   ├─ Set Password (bcrypt-12, atomic isNull guard, revokes prior refresh tokens)
   └─ Active Login (Roll No + Permanent Password; DOB rejected)
```

### 3. Academic Placement, Subject Allocation & Attendance
```text
semesters (active academic_year, calendar_semester 1|2)
   │
   ▼
calculateStudentYearAndSemester(rollNo, ay, calSem, offsetYears)
   ├─ Lateral ('L'): difference = (startYear - entryYear) + 1
   ├─ studentYear = difference + 1 - offsetYears (enters at Year 2)
   └─ studentSemester = (studentYear - 1) * 2 + calSem (enters at Sem 3)
        │
        ▼
faculty_subject_assignments (branch, course_semester, academic_year)
   ├─ Student UI (/api/student/academic-info, /timetable): joins by branch + targetSemester ✅
   └─ Faculty Class/Marks/Reuse SQL: ⚠️ CASE WHEN '%T%' BEFORE '%L' & SUBSTRING(9,1) bugs
```

### 4. Fees, Certificates & Progression
```text
Fees (useFinancialRows.js + academicYear.js):
   └─ isYearAllowed(roll_no, y): 1..3 for Lateral (vs 1..4 for Regular) ✅
Certificates (academicClassification.js):
   └─ Lateral Year II = yearsAtKucet 1 (ORDINARY Bonafide); Year III/IV = SPECIAL ✅
Exams / Results / Hall Tickets / Promotion:
   └─ ❌ NOT IMPLEMENTED IN CODEBASE
```

---

## F. Exact Code Findings

1. **`src/components/LoginPanel.js` (lines 12, 274, 299, 514, 531, 683) & `src/app/staff/scholarship/student-records/page.js` (line 51)**
   - *Behavior:* `const MAX_ROLL = 10` enforces `v.length === 10` and `maxLength={10}`.
   - *Problem:* Rejects 11-character lateral roll numbers (`25567T0901L`) supported by `validateRollNo()` and `canonicalizeRollNo()`.
   - *Fix:* Allow `10`–`11` characters (`MIN_ROLL = 10, MAX_ROLL = 11`) and validate using `validateRollNo(v).isValid`.

2. **SQL `CASE` Ordering Bug in 7 Files:**
   - `src/app/api/staff/faculty/marks/route.js` (L128)
   - `src/app/api/staff/faculty/class-lookup/route.js` (L100, L152)
   - `src/app/api/staff/faculty/students/route.js` (L123)
   - `src/app/api/staff/faculty/attendance/export/csv/route.js` (L175)
   - `src/services/academic/LabBatchAllocationService.js` (L92)
   - `src/services/academic/EvaluationReportService.js` (L164)
   - `src/services/academic/AcademicMonitoringService.js` (L206)
   - *Behavior:* `WHEN students.roll_no LIKE '%T%' THEN (+1) WHEN students.roll_no LIKE '%L' THEN (+2)`.
   - *Problem:* Any lateral roll containing `T` (`25567T0901L`) matches `%T%` first and is misclassified into Year 1 instead of Year 2.
   - *Fix:* Always evaluate `WHEN students.roll_no LIKE '%L'` **before** `WHEN students.roll_no LIKE '%T%'`.

3. **`src/app/api/staff/faculty/attendance/reuse/session-data/route.js` (lines 166–173)**
   - *Behavior:* Filters branch with `SUBSTRING(roll_no, 6, 2) = branchCode` and lateral with `SUBSTRING(roll_no, 9, 1) = 'L'`.
   - *Problem:* In 10-char regular (`24567T0901`), position 6 is `'T'`, not branch; in 10-char/11-char lateral (`255670901L` / `25567T0901L`), `'L'` is at position 10/11, never 9.
   - *Fix:* Replace with `LIKE '%567T<bc>%' OR LIKE '%567<bc>%L'` and `CASE WHEN roll_no LIKE '%L' ...`.

4. **`src/services/identity/StudentService.js` — `getStudentsByYearAndBranch(year, branch)` (lines 90–99)**
   - *Behavior:* Uses `yearShort = year.slice(-2)` for both `regularRollPattern` and `lateralRollPattern`.
   - *Problem:* `2025-26` slices to `'26'`, and lateral students of that academic cohort have `entryYear = startYear + 1` (just like `StudentProfileService.getFullStudentDataForExport()` does).
   - *Fix:* Parse `startYearInt = parseInt(year.split('-')[0], 10)` and use `regularYearShort` vs `lateralYearShort = startYearInt + 1`.

5. **`src/lib/rollNumber.js` — `canonicalizeRollNo()` (line 134)**
   - *Behavior:* Inserts `'T'` into `YY567BBSSL` -> `YY567TBBSSL`.
   - *Problem:* Database stores `YY567BBSSL` (10 chars) from `autoGenerateRollNumber.js`, causing QR/lookup mismatches if canonicalized to 11 chars.

6. **`src/services/AdmissionFinalizationService.js` — `getBranchFinalizationStatus()` (lines 90–100)**
   - *Behavior:* Checks `student_admission_drafts` by `branch` and `admission_year` without distinguishing `TG EAPCET` vs `TG ECET`.
   - *Problem:* A pending `TG ECET` draft can mark the regular `TG EAPCET` branch finalization as `IN_PROGRESS` (or vice versa).

---

## G. Prioritized Remediation Backlog

| Priority | Issue | Module | Impact | Proposed Solution | Dependencies | Complexity |
|---|---|---|---|---|---|---|
| **P0** | `CASE WHEN '%T%'` before `'%L'` in 7 SQL queries | Academic / Marks / Attendance | `T...L` lateral students placed in Year 1 | Reorder `LIKE '%L'` before `LIKE '%T%'` | None | Low |
| **P0** | `SUBSTRING(6,2)` / `SUBSTRING(9,1)` in session reuse | Attendance | Lateral & regular students dropped/misclassified | Use `LIKE` branch patterns & `LIKE '%L'` | None | Low |
| **P0** | `MAX_ROLL = 10` in `LoginPanel.js` & scholarship page | Auth / Scholarship | Blocks 11-char `T...L` login & lookup | Support 10–11 chars via `validateRollNo()` | Confirm KUCET roll format | Low |
| **P1** | `StudentService.getStudentsByYearAndBranch` year bug | Student Service | Wrong cohort returned for lateral students | Match `StudentProfileService` `+1` year logic | None | Low |
| **P1** | `canonicalizeRollNo()` mismatch with `autoGenerateRollNumber` | Roll Number | QR scan lookup mismatch | Standardize canonical format across DB & QR | Owner confirmation | Low |
| **P1** | Separate `TG ECET` vs `TG EAPCET` finalization status | Admission | Cross-contamination of branch login notices | Filter by `entrance_exam` in `AdmissionFinalizationService` | None | Medium |
| **P1** | Missing Exam Registration, Hall Tickets, Results, Promotion | Examinations | No end-sem exam/SGPA/CGPA/promotion support | Design & implement exam, credit & promotion modules | University regulation | High |
| **P2** | Persist `admission_type` & `regulation` on `students` | Database / Registry | Reliance on roll-number string parsing | Add explicit nullable/backfilled columns | Migration audit | Medium |

---

## H. Test Evidence (Read-Only Execution)

- `tests/unit/student/` + `tests/unit/api/student/` + `tests/unit/lib/`: **26 files, 307 tests passed** (includes `student-login.test.js`, `resumable-first-time-login.test.js`, `student-onboarding-lifecycle-audit.test.js`, `timetable.test.js`).
- `tests/unit/roll-number/` + `tests/unit/bonafide/`: **4 files, 78 tests passed** (verifying `rollNumber`, `autoGenerateRollNumber`, and Bonafide lateral-entry classification).
- **Missing E2E coverage:** No Playwright or integration test currently exercises a `TG ECET` student through `Admission -> Login -> Sem 3 Timetable -> Attendance -> Fees`.

---

## I. Required Institutional Decisions (`REQUIRES OWNER CONFIRMATION`)

1. **Official KUCET Lateral-Entry Roll Number Format:** Confirm whether production lateral roll numbers are strictly 10-char `YY567BBSSL` (no `T`) or also 11-char `YY567TBBSSL`.
2. **Affiliating University Regulation:** Confirm exact Kakatiya University / JNTUH regulation (credits required for promotion/graduation, lateral-entry subject exemptions, and max programme duration).
3. **Fee & Scholarship Parity:** Confirm whether lateral-entry students pay the exact same annual tuition/university fees (`₹35,000` / `₹70,000` SFC) as regular students in Years II–IV.
4. **Admission Document Requirements:** Confirm mandatory diploma documents (Diploma Marks Memo, Provisional/OD, TG ECET Rank Card, TC/Migration) required for `TG ECET` admission approval.

---

## J. Final Recommendation

1. **Can KUCET safely admit lateral-entry students today?** Partially — **only** if roll numbers follow 10-char `YY567BBSSL` and P0 SQL/UI fixes are deployed first.
2. **Can they log in and complete onboarding?** **YES** (for 10-char `YY567BBSSL`); **NO** for 11-char `YY567TBBSSL` until `MAX_ROLL` in `LoginPanel.js` is updated.
3. **Will they appear in the correct classes & can faculty mark attendance?** **YES** for 10-char `YY567BBSSL` in `class-lookup` and `attendance`; **NO** in `attendance/reuse/session-data` until the `SUBSTRING` bug is fixed.
4. **Will attendance percentage & fees be correct?** **YES** (attendance calculation uses `calculateYearAndSemesterAsync()` and fees use `isYearAllowed()` 1..3 years).
5. **Can they register for exams, get hall tickets, or progress via credit rules?** **NO** — those modules are currently `MISSING`.
6. **Must fix before first lateral admission:** Apply the 4 P0/P1 fixes (`MAX_ROLL`, SQL `CASE` order, `attendance/reuse/session-data`, `StudentService.getStudentsByYearAndBranch`) and confirm official roll format.
