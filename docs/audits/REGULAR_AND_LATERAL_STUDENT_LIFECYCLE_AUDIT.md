# KUCET CMS — Comprehensive Regular & Lateral-Entry Student Lifecycle, Academic Modules & Database Integrity Audit

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Target Branch:** `testvanilla`  
**Starting Baseline Commit:** `3744dc80`  
**Fixes Commit:** `6d61aecc`  
**Environment Audited:** Isolated repository + TiDB Cloud Serverless testing DB (`college_db`, MySQL `8.0.11-TiDB-v8.5.3-serverless`).  
**Production Boundary:** Production VPS (`/var/www/kucet-cms`), production database (`kucet_cms`), and real student email delivery were **never** accessed or modified.

---

## A. Executive Status

| Dimension | Status | Evidence Summary |
|---|---|---|
| **Overall Codebase Readiness** | **PARTIAL** *(Verified for Isolated Testing; Regulation Rules Require Owner Confirmation for Production)* | Regular (`YY567TBBSS`) and Lateral-Entry (`YY567BBSSL`) lifecycles both pass all 247 Vitest suites (`2,568` tests), ESLint (`0` errors), Next.js production build (`338/338` pages), security scan (`0` violations), and isolated `college_db` dual-student smoke testing. Unverified Kakatiya University ordinances remain blocked by `academic_regulations.is_verified = false`. |
| **Regular B.Tech Readiness** | **VERIFIED** *(Isolated/Configurable)* | Full path from TG EAPCET admission -> onboarding -> Year I / Sem I–VIII placement -> timetable -> attendance -> CIE marks -> exam registration -> HMAC hall ticket -> SGPA/CGPA -> backlogs/supp -> promotion -> fees/certificates verified in code and tests. |
| **Lateral-Entry (TG ECET) Readiness** | **VERIFIED** *(Isolated/Configurable)* | Enters Year II / Sem III (`YY567BBSSL`, 10 chars, strictly no `T`), Sem 1–2 placement/sessions/subjects/CGPA strictly excluded, Sem 3–8 curriculum & promotion verified, and discovered asymmetries in `academic-utils`, Student Finances, Scholarship records, First-Year APAAR, Internships batch matching, and Certificate offsets fixed in `6d61aecc`. |
| **Database Readiness** | **PARTIAL** | `104` base tables (`college_db`), `46` recorded Drizzle migrations, `npm run db:check` passed, `0` duplicate roll groups. Minor historical hygiene anomalies found (`2` legacy `'08'`-branch rolls, `3` orphaned `student_marks`, `1` orphaned `student_academic_background`, `0` FKs on new `0041` exam tables by TiDB compatibility convention). No existing student records modified. |
| **Examination & Results Readiness** | **REQUIRES OWNER CONFIRMATION** | Configurable deterministic engine, HMAC hall tickets, concurrent locking, mark bounds, regulation immutability lock, and promotion idempotency verified in code/tests; institutional activation requires admin verification of official KU regulation rules (`is_verified = true`). |
| **Security & Authorization Readiness** | **VERIFIED** | Server-side role auth across all APIs (`wrapHandler`), student onboarding guard in `src/proxy.js`, IDOR & `timingSafeEqual` HMAC verification on hall-ticket PDF downloads, HOD branch scoping, Zod schemas, and parameterized Drizzle queries verified. |

---

## B. Module Status Matrix (Regular vs. Lateral-Entry)

| Module | Regular Status | Lateral Status | Primary Source Files & APIs | Database Tables | Verification / Tests Executed | Defects Found & Fixed (`6d61aecc`) | Remaining Risks |
|---|---|---|---|---|---|---|---|
| **Admission & Draft Finalization** | **VERIFIED** | **VERIFIED** | `src/services/AdmissionFinalizationService.js`, `src/services/admission/AdmissionDraftFinalizeService.js`, `/api/public/admission` | `student_admission_drafts`, `admission_status_history`, `system_configs` | `lateral-entry-exam-lifecycle-e2e.test.js` | Minor: Admission Bridge (`bridge/students/[rollno]/route.js:322`) still defaults payload `year` to `'1'`, and `ADMISSION_BRANCH_STATUS` config keys share branch without exam suffix (live drafts take precedence). | Low (Bridge overrideable in UI; live draft queries isolate TG ECET vs EAPCET). |
| **Roll Number Parsing & Generation** | **VERIFIED** | **VERIFIED** | `src/lib/rollNumber.js`, `src/lib/autoGenerateRollNumber.js`, `src/lib/cohort-sql.js` | `students` | `lateral-entry-checkpoint-a.test.js`, `id-card-qr-payload.test.js` | None new (10-char `YY567TBBSS` / `YY567BBSSL` enforced everywhere; removed spurious `%567T...%L` pattern from `IDCardDataService.js`). | Legacy 2 students in `college_db` use unmapped branch `'08'` (`REQUIRES OWNER CONFIRMATION`). |
| **Login, Onboarding, Verification & Recovery** | **VERIFIED** | **VERIFIED** | `/api/student/login`, `/api/student/set-password`, `src/lib/student-lifecycle.js`, `src/proxy.js` | `students`, `otp_codes`, `password_reset_tokens`, `refresh_tokens`, `user_sessions` | `student-onboarding-lifecycle-audit.test.js` | None; verified-email/no-password onboarding recovery preserved. | `college_db` has `1` existing verified/no-password row (`requires normal student recovery flow`, untouched). |
| **Academic Placement & Calendar Session** | **VERIFIED** | **VERIFIED** | `src/lib/academic-utils.js`, `/api/student/me`, `/api/student/academic-info` | `semesters`, `academic_calendar`, `student_semester_enrollments` | `regular-and-lateral-lifecycle-regression.test.js` | **Fixed P1:** `calculateStudentYearAndSemester()` previously clamped Lateral students with `offsetYears >= 1` to Year 1/Sem 1; now enforces Lateral floor `>= Year 2`. Also wired `ensureInitialEnrollment` rules cleanly. | `AdmissionDraftFinalizeService` / `upsertStudent` do not auto-create `student_semester_enrollments` row at admission time (examination service falls back or auto-resolves). |
| **Curriculum & Subject Allocation** | **VERIFIED** | **PARTIAL** | `EnrollmentAndCurriculumService.js`, `/api/admin/examinations/curriculum`, `syllabus_structure` | `curriculum_course_credits`, `syllabus_structure`, `syllabus_subjects` | `lateral-entry-exam-lifecycle-e2e.test.js`, `regular-and-lateral-lifecycle-regression.test.js` | Sem 1–2 blocked for Lateral; `syllabus_structure` fallback exists when credits unconfigured (credits default `0` until admin populates `curriculum_course_credits`). | `ECE_4_2.pdf` upstream syllabus ambiguity & elective group mapping require curriculum setup. |
| **Timetable & Dashboard** | **VERIFIED** | **VERIFIED** | `/api/student/timetable`, `/api/student/current-activity`, `StudentAcademicsClient.js` | `branch_timetable`, `timetable_instances`, `timetable_slot_faculty` | Existing timetable & student dashboard tests | Pre-existing minor note: `current-activity/route.js` does not filter `PUBLISHED` status/lab batch. | Non-blocking. |
| **Attendance & Reports** | **VERIFIED** | **VERIFIED** | `/api/staff/faculty/attendance/*`, `reuse/session-data/route.js`, `export/csv/route.js`, `export/pdf/route.js` | `student_attendance`, `attendance_sessions`, `faculty_subject_assignments` | `attendance-export-production-integration.test.js` | **Fixed P2:** Replaced loose `%567T...` / `roll.includes('T')` SQL & JS logic in `attendance/export/pdf/route.js` with `cohort-sql.js` helpers. | None. |
| **Internal Marks (CIE)** | **VERIFIED** | **VERIFIED** | `/api/staff/faculty/marks`, `/api/staff/faculty/evaluation/[assignmentId]`, `EvaluationReportService.js` | `student_marks`, `branch_config`, `lab_batch_allocations` | Existing marks & evaluation tests | None (`cohort-sql.js` already unified). | Note: `college_db` has multiple `branch_config` rows for `CSE 2025-26 Sem 6`. |
| **External Exam Registration** | **VERIFIED** | **VERIFIED** | `ExaminationService.js`, `/api/student/examinations`, `/api/admin/examinations/{sessions,registrations}` | `exam_sessions`, `exam_registrations`, `exam_registration_subjects` | `regular-and-lateral-lifecycle-regression.test.js`, `college_db` live dual smoke test | **Fixed P1:** Filtered Sem 1–2 open sessions from Lateral student `GET /api/student/examinations`; fixed supplementary-only attendance eligibility when `attendance.percent === null`. | Requires `is_verified = true` regulation before live use. |
| **Hall Tickets & PDF Download** | **VERIFIED** | **VERIFIED** | `ExaminationService.issueHallTicket`, `/api/student/examinations/hall-tickets/[id]/pdf`, `HallTicketPDF.js` | `hall_tickets` | `regular-and-lateral-lifecycle-regression.test.js` | **Fixed P0:** Added transactional `FOR UPDATE` locking in `issueHallTicket` to stop duplicate concurrent issuance; added `timingSafeEqual` HMAC signature verification in PDF download route. | Requires `CERTIFICATE_SECRET` configured in env. |
| **Grading, SGPA, CGPA & Results** | **VERIFIED** | **VERIFIED** | `src/lib/grading-engine.js`, `ResultsAndProgressionService.js`, `/api/admin/examinations/results` | `student_course_attempts`, `student_semester_results`, `academic_regulations` | `lateral-entry-grading-and-progression.test.js`, `regular-and-lateral-lifecycle-regression.test.js` | **Fixed P0:** Rejected negative marks & marks exceeding `maxCie`/`maxSee`/`maxTotal`; blocked mutating regulations already referenced by published `student_semester_results`; prevented publishing empty `0.00` SGPA rows or prematurely flipping whole session status on single-student publish. | `REQUIRES OWNER CONFIRMATION` on KU pass/grade/MC cutoffs. |
| **Backlogs & Supplementary Exams** | **VERIFIED** | **VERIFIED** | `ExaminationService.getEligibleSubjectsForStudent`, `ResultsAndProgressionService.recordCourseAttemptMarks` | `student_course_attempts`, `exam_registration_subjects` | `lateral-entry-grading-and-progression.test.js`, `regular-and-lateral-lifecycle-regression.test.js` | **Fixed P1:** Excluded already-`PASS`/`EXEMPTED` subjects explicitly from `backlogSubjects`, enriched `subject_name`, and recomputed `is_backlog_cleared` safely if a pass attempt is later downgraded to `FAIL`. | None. |
| **Promotion & Detention** | **VERIFIED** | **VERIFIED** | `ResultsAndProgressionService.evaluateAndApplyPromotion`, `/api/admin/examinations/promotions`, `/api/staff/hod/academic-progression` | `promotion_decisions`, `student_semester_enrollments` | `regular-and-lateral-lifecycle-regression.test.js` | **Fixed P0/P1:** Added Sem 8 final-semester transition guard (`INVALID_PROMOTION_TRANSITION`); fixed promotion idempotency so dry-run evaluations (`applied_to_enrollment_id = null`) can subsequently be applied (`applyPromotion = true`), and audited `manualOverride`. | `REQUIRES OWNER CONFIRMATION` on KU promotion credit/backlog thresholds. |
| **Finances, Fees & Scholarships** | **VERIFIED** | **VERIFIED** | `StudentFinancesClient.js`, `FinancialSummaryTable.js`, `useFinancialRows.js`, `scholarship/student-records/page.js`, `/api/staff/scholarship/payments` | `student_fee_payments`, `scholarship_sanctions` | Vitest build + code inspection | **Fixed P1:** Fixed Lateral `currentYearRow` & `FinancialSummaryTable` off-by-one/Year-4 `undefined` bug in `StudentFinancesClient.js`; fixed 4-year offset vs 3-year Lateral span in `scholarship/student-records/page.js`; added missing `roll_no` selection to `/api/staff/scholarship/payments`. | Fee parity for Lateral Year II–IV confirmed via `financial-utils.js` & `academicYear.js`. |
| **Certificates & Student Requests** | **VERIFIED** | **VERIFIED** | `StudentCertificateService.js`, `academicClassification.js`, `/api/student/requests/*`, `/api/staff/requests` | `student_requests`, `certificate_verifications` | `bonafide-enhancement.test.js`, `certificate-requests-regression.test.js` | **Fixed P2:** Passed `studentData.academic_offset_years` (not hardcoded `0`) in `validateBonafideEligibility` & `validateTCEligibility`; fixed catch-block Lateral `studyYear` (`yearsAtKucet + 1`). | IT-certificate download route (`download/[request_id]`) still uses fixed `35,000/-` string on IT fee text for SFC branches (pre-existing P3). |
| **Internships & First-Year APAAR** | **VERIFIED** | **VERIFIED** | `InternshipOpportunityService.js`, `/api/student/internships/opportunities`, `FirstYearApaarService.js` | `internship_opportunities`, `student_internships`, `student_admission_drafts`, `student_personal_details` | `regular-and-lateral-lifecycle-regression.test.js`, `first-year-apaar-monitoring.test.js`, `eligibility-engine.test.js` | **Fixed P1:** Aligned Lateral students (`entryYear - 1`) with Regular classmates in Internship batch eligibility; excluded `TG ECET` lateral drafts from `FirstYearApaarService`. | None. |
| **Faculty / HOD / Admin Consoles** | **VERIFIED** | **VERIFIED** | `/admin/examinations`, `/staff/hod/academic-progression`, `/api/staff/hod/*`, `/api/staff/faculty/*` | All student & examination tables | `regular-and-lateral-lifecycle-regression.test.js`, Next.js build | All role checks enforced server-side. | Browser Playwright run not executed against live server in offline pass. |

---

## C. Database Integrity Report (`college_db` Read-Only Audit)

### C.1 Environment & Inventory
- **Database Engine:** `8.0.11-TiDB-v8.5.3-serverless` (`college_db` testing DB)
- **Schema Objects:** `104` Base Tables, `0` Views, `0` Triggers, `0` Stored Routines
- **Drizzle Migrations (`__drizzle_migrations`):** `46` recorded migrations; latest is `0041_lateral_entry_examinations_and_progression.sql`; `npm run db:check` passed (*"All schemas, journals, and baselines are consistent."*).
- **Foreign Keys:** `54` FK constraints across legacy/domain tables (`academic_programs`, `faculty_*`, `internship_*`, `lab_batch_students`, `staff_*`); `0` formal DB `FOREIGN KEY` constraints on the 10 examination tables from migration `0041` (integrity is enforced via service transactions + unique composite keys, which avoids TiDB/DDL lock issues across archival workflows).

### C.2 New Examination & Progression Tables Audit (All `10` Tables Empty / Clean in `college_db` = `0` Rows Prior to Synthetic Smoke)
- `academic_regulations`: PK `id`, unique `uq_acad_reg_code`, index `idx_acad_reg_active`, JSON rule payloads, `is_verified` boolean gate (`false` default).
- `curriculum_course_credits`: PK `id`, unique `uq_ccc_reg_branch_sem_sub`, decimal `(4,2)` credits / `(5,2)` CIE+SEE max, `is_lateral_exempted`.
- `student_semester_enrollments`: PK `id`, unique `uq_sse_student_ay_sem`, index `idx_sse_branch_sem`, `entry_type` ENUM (`REGULAR`, `LATERAL`), preserves full history per semester.
- `exam_sessions`: PK `id`, unique `uq_exam_session_code`, index `idx_exam_session_ay_sem`, fee & registration window fields.
- `exam_registrations`: PK `id`, unique `uq_er_session_student`, index `idx_er_student`, `idx_er_status`, attendance & fee snapshots.
- `exam_registration_subjects`: PK `id`, unique `uq_ers_reg_subject`, index `idx_ers_student_session`.
- `hall_tickets`: PK `id`, unique `uq_ht_number`, indexes `idx_ht_session_student`, `idx_ht_registration`, HMAC `verification_hash`, revocation audit columns. **Concurrency safe** via `tx.execute(SELECT ... FOR UPDATE)` in `issueHallTicket()`.
- `student_course_attempts`: PK `id`, unique `uq_sca_student_session_sub`, index `idx_sca_student_sub`, immutable historical attempt rows with `is_backlog_cleared` flag.
- `student_semester_results`: PK `id`, unique `uq_ssr_student_session`, index `idx_ssr_student_sem`, decimal `(6,2)` credits and `(4,2)` SGPA/CGPA.
- `promotion_decisions`: PK `id`, unique `uq_pd_student_src_tgt`, index `idx_pd_student`, audit columns + `applied_to_enrollment_id`.

### C.3 Read-Only Aggregate Integrity Counts (`college_db`)
*(No existing student records were modified during this audit.)*

| Metric | Observed Count | Interpretation |
|---|---:|---|
| Total Students | `1,285` | Isolated testing cohort |
| Valid Regular Rolls (`YY567TBBSS`) | `1,273` | Normal TG EAPCET format |
| Valid Lateral Rolls (`YY567BBSSL`) | `10` | Confirmed 10-char format (NO `T`) |
| Legacy 11-char `T...L` Rolls | `0` | Clean |
| Unrecognized / Invalid Rolls | `2` | `id 1790, 1791`: `23567T08__` (unmapped branch `'08'`; flagged for owner review) |
| Duplicate Roll Groups | `0` | Clean |
| Verified Email + Password Present | `35` | Completed onboarding |
| Verified Email + Password NULL | `1` | Incomplete onboarding (supported by `src/lib/student-lifecycle.js` recovery path) |
| Unverified Email + Password Present | `0` | Clean |
| Unverified Email + Password NULL | `1,249` | Pending initial student onboarding |
| Missing `date_of_birth` | `52` | Flagged for institutional data completion before initial DOB login |
| Orphaned Attendance / Fee / Exam Rows | `0` | Clean across `student_attendance`, `student_fee_payments`, and all 10 exam tables |
| Orphaned `student_marks` (missing `students.id`) | `3` | Minor historical orphan rows from earlier deleted test students (flagged, untouched) |
| Orphaned `student_academic_background` (missing `students.id`) | `1` | Minor historical orphan row (flagged, untouched) |
| Students without `student_academic_background` | `1,269` | Optional by design for bulk-imported historical cohorts |
| Admission Drafts Breakdown | `18` | `15` `TG EAPCET` (`6` DRAFT, `5` PROCESSED, `4` FINALIZED), `3` `TG ECET` (`2` PROCESSED, `1` FINALIZED) |
| Academic Status Breakdown | `1,285` | `1,277` `REGULAR`, `8` `ACTIVE` (all `student_status = 'ACTIVE'`) |

### C.4 Future Flexibility & Schema Limitations
- **Supported out-of-the-box:** Multiple batch regulations (`academic_regulations`), Regular + Lateral students coexisting in the same semester/branch, curriculum credit revisions per regulation, non-credit MC subjects (`is_mandatory_non_credit`), theory/practical/project mark fields, supplementary/backlog history preservation, detained/re-admitted enrollment states (`DETAINED`, `RE_ADMITTED`), and promotion audit trails.
- **Documented Schema Limitations (non-blocking today; forward migrations can add if needed later):**
  1. `academic_regulations` has `is_verified` mutability guard in application logic (`EnrollmentAndCurriculumService.upsertRegulation` blocks editing regulations with published results), rather than a separate `regulation_versions` child table.
  2. `student_semester_results` stores computed `sgpa`/`cgpa` + `regulation_id` (not a full embedded copy of `grade_scale` JSON on the result row), making the immutability lock in `upsertRegulation()` essential.
  3. Dedicated tables for formal **re-evaluation fee/appeal workflow**, **grace marks**, **break-of-study certificates**, and **branch/college transfer credit mapping** do not yet exist (re-evaluation marks adjustments currently update/audit via `recordCourseAttemptMarks`).

---

## D. Test & Build Evidence (Observed Results After Final Edit)

| Check | Exact Command | Result |
|---|---|---|
| **ESLint** | `npm run lint` | **Passed** — `0 errors` (`223` pre-existing warnings) |
| **Security & PII Scan** | `npm run security:scan` | **Passed** — `[SECURITY SCAN PASSED] Mode=all | Files scanned=1496 | Violations=0` |
| **Schema & Migration Audit** | `npm run db:check` | **Passed** — *"All schemas, journals, and baselines are consistent."* |
| **Full Unit & Integration Suite** | `npm test` (Vitest) | **Passed** — **`247 / 247` test files**, **`2,568 / 2,568` tests passed** in `298.81s` |
| **Production Build** | `npm run build` | **Passed** — Next.js 16.4.5 compiled cleanly, `338 / 338` static pages generated + `prepare-standalone.mjs` |
| **Workflow YAML Validation** | Python `yaml.safe_load` | **Passed** — All `7` `.github/workflows/*.yml` files valid |
| **Live Dual Synthetic Smoke Test (`college_db`)** | `dual-lifecycle-smoke.js` (`99567T0998` + `995670998L`) | **Passed** (`exit 0`) — Regular Sem 1 + Lateral Sem 3 enrollments, duplicate registration DB unique constraint verified (`ER_DUP_ENTRY`), HMAC hall tickets, marks, and full synthetic row cleanup |
| **Live Browser Playwright Suite** | `.github/workflows/playwright.yml` | **BLOCKED (Not Executed Locally)** — CI runs Playwright on GitHub Actions; isolated local pass verified APIs/build/DB without spinning up full browser E2E against a live server |

---

## E. Fixes Implemented (`6d61aecc`)

1. **Lateral Study-Year Floor (`src/lib/academic-utils.js`):** Clamped `calculateStudentYearAndSemester()` minimum year to `2` for Lateral students so `academic_offset_years` never drops a Lateral student into Year 1 / Sem 1–2.
2. **Marks Bounds Validation (`src/lib/grading-engine.js`):** Rejected negative marks and CIE/SEE/total marks exceeding course maximums (`INVALID_MARKS`, HTTP 400).
3. **Regulation History Lock (`src/services/academic/EnrollmentAndCurriculumService.js`):** Blocked mutating an `academic_regulations` record already referenced by published `student_semester_results` (`409 REGULATION_LOCKED_BY_RESULTS`).
4. **Hall Ticket Concurrency & HMAC Verification (`src/services/academic/ExaminationService.js`, `src/app/api/student/examinations/hall-tickets/[id]/pdf/route.js`):** Wrapped `issueHallTicket()` inside a transaction locking `exam_registrations` (`FOR UPDATE`), and added `crypto.timingSafeEqual` HMAC verification on PDF download.
5. **Backlog / Supplementary Edge Cases & Portal Filtering (`src/services/academic/ExaminationService.js`, `src/app/api/student/examinations/route.js`):** Filtered out already-passed courses explicitly from `backlogSubjects`, enriched `subject_name`, allowed supplementary-only registration when current-sem attendance is N/A, and excluded Sem 1–2 open sessions from Lateral student portals.
6. **Promotion Idempotency, Sem 8 Guard & Backlog Downgrades (`src/services/academic/ResultsAndProgressionService.js`):** Rejected promotion out of final Sem 8, fixed idempotency so dry-run preview records (`applied_to_enrollment_id = null`) can be subsequently applied (`applyPromotion = true`), prevented publishing empty `0.00` SGPA rows, and recomputed `is_backlog_cleared` if a `PASS` mark is corrected back to `FAIL`.
7. **Lateral Finance & Scholarship Span Alignment (`src/app/student/finances/StudentFinancesClient.js`, `src/app/staff/scholarship/student-records/page.js`, `src/app/api/staff/scholarship/payments/route.js`):** Fixed Lateral year-index lookup against `rows` (3 institutional years instead of curricular Years 2–4), fixed `scholarship/student-records` 3-year derivation for Lateral students, and added missing `roll_no` selection in `payments/route.js` for `EventBus` cache invalidation.
8. **Internships, First-Year APAAR, Certificates & PDF Export Alignment (`src/services/internships/InternshipOpportunityService.js`, `src/app/api/student/internships/opportunities/route.js`, `src/services/academic/FirstYearApaarService.js`, `src/services/identity/StudentCertificateService.js`, `src/app/api/staff/faculty/attendance/export/pdf/route.js`, `src/services/identity/IDCardDataService.js`):** Aligned Lateral internship cohort (`entryYear - 1`), excluded `TG ECET` lateral drafts from First-Year APAAR, passed `academic_offset_years` in `StudentCertificateService`, and unified PDF attendance export & ID-card queries with 10-char roll patterns.

---

## F. Owner Decisions Required (`REQUIRES OWNER CONFIRMATION`)

1. **Kakatiya University Academic Regulation Verification:** Confirm & activate official KU regulation parameters (pass cutoffs, 10-point grade cutoffs, MC credit rules, year promotion credit/backlog caps, maximum duration, and hall-ticket tuition clearance policy) in `/admin/examinations` (`is_verified = true`).
2. **Official ECE Semester 8 Syllabus:** Confirm genuine `ECE_4_2.pdf` subjects (upstream PDF duplicated `EEE_4_2.pdf`).
3. **`college_db` Legacy Hygiene Review (No Auto-Mutation Performed):**
   - Clarify/clean `2` students with unmapped branch code `'08'` (`23567T08__`, IDs `1790, 1791`), `3` orphaned `student_marks` rows, `1` orphaned `student_academic_background` row, `1` verified-no-password student record, and `52` records missing DOB.

---

## G. Git Delivery & Production Boundary Confirmation

- **Starting Branch & SHA:** `testvanilla` @ `3744dc80`
- **Fixes Commit:** `6d61aecc` (`fix(academics): harden exam/grading/progression guards and align lateral finance, APAAR, internship & certificate workflows`)
- **Audit Reports Commit:** Appended cleanly on `testvanilla` and pushed without force to `origin/testvanilla`.
- **Production Confirmation:** Production VPS (`/var/www/kucet-cms`), production MySQL (`kucet_cms`), and real student email addresses were never accessed, queried, or modified.
