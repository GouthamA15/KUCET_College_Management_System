# KUCET CMS — Lateral-Entry (TG ECET) Lifecycle Implementation Report

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Target Branch:** `testvanilla`  
**Starting Baseline:** `c87377f1` (`docs(audit): add comprehensive lateral-entry (TG ECET) readiness audit report`)  
**Authentication Baseline:** `ec5b47b1` (`fix(auth): harden student onboarding lifecycle...`)  
**Environment Boundary:** Isolated codebase + TiDB Cloud Serverless testing DB (`college_db`). Production VPS (`/var/www/kucet-cms`), production DB (`kucet_cms`), and real student email delivery were **not** accessed or modified.

---

## 1. Executive Summary

This implementation resolves the verified lateral-entry defects identified under the confirmed **10-character** KUCET roll-number specification and delivers the configurable examination, hall-ticket, grading (SGPA/CGPA), backlog/supplementary, and semester-progression infrastructure required for TG ECET lateral-entry students entering **II B.Tech, I Semester (Semester 3)**:

1. **Confirmed Official Roll-Number Formats:**
   - **Regular B.Tech:** `YY567TBBSS` (10 characters, contains `T` at index 5)
   - **Lateral-Entry B.Tech (TG ECET):** `YY567BBSSL` (10 characters, ends in `L`, strictly **NO `T`**)
   - `college_db` baseline confirmed `1275` regular rolls, `10` lateral rolls, and `0` 11-character `T...L` rolls; `MAX_ROLL = 10` in UI components (`LoginPanel.js`, `student-records/page.js`) was verified intentional and retained.
2. **Checkpoint A Defect Remediation:** Fixed `canonicalizeRollNo()` and QR parsing in `src/lib/rollNumber.js`, unified SQL roll classification in `src/lib/cohort-sql.js`, fixed `attendance/reuse/session-data` fixed-position `SUBSTRING()` and calendar-year logic, fixed `StudentService.getStudentsByYearAndBranch()` century-wrap (`99 -> 00`) and `+1` lateral cohort offset, and isolated `TG ECET` vs `TG EAPCET` in admission draft finalization.
3. **Hard Decision Gate & Kakatiya University Regulations:** Documented verified KUCET syllabus/CIE/SEE/attendance/fee facts in `docs/academic/LATERAL_ENTRY_REGULATION_MATRIX.md`. Because `https://kucet.ac.in/pdf/rules.pdf` and `AdmissionProcedure.pdf` failed TLS verification from this environment, unverified KU ordinance clauses are guarded by `academic_regulations.is_verified = true` in `assertVerifiedRegulation()` and remain `REQUIRES OWNER CONFIRMATION` before production activation.
4. **Full Examination & Academic Progression Subsystem:** Added 10 versioned database tables (`drizzle/0041_lateral_entry_examinations_and_progression.sql`), deterministic integer-scaled grading/SGPA/CGPA/promotion engine (`src/lib/grading-engine.js`), three domain services, ten Admin/HOD/Student API routes, `@react-pdf/renderer` hall-ticket PDF generation (`HallTicketPDF.js`), and role-scoped portals (`/admin/examinations`, `/staff/hod/academic-progression`, `/student/examinations`).

---

## 2. Verified Defects & Root Causes Fixed (Phase 1 / Checkpoint A)

| Area | Original Defect & Root Cause | Resolution | File(s) |
|---|---|---|---|
| **Roll Canonicalization & QR Parsing** | `lateralPattern` allowed `T?`, and `canonicalizeRollNo()` inserted `T` into valid 10-char lateral rolls (`YY567BBSSL` -> invalid 11-char); QR regex matched `T` across both formats. | Removed `T?` from `lateralPattern`, preserved `YY567BBSSL` without `T`, aligned `getBatchFromRoll()` and `getEntranceExamQualified()` with `validateRollNo()`, and updated `extractRollNumberFromQR()` pattern. | [`src/lib/rollNumber.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/rollNumber.js) |
| **Tutorial Fixture Typo** | Example lateral roll included erroneous `T` (`26567T0001L`). | Corrected to `265670001L`. | [`src/lib/admission-bridge/tutorial.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/admission-bridge/tutorial.js) |
| **SQL Classification & Branch Filtering (7 Files)** | Multiple routes/services duplicated `LIKE '%T%'` vs `LIKE '%L'` and substring assumptions; invalid roll formats risked silent fallback. | Extracted shared Drizzle SQL helpers checking lateral `__567____L` (`NOT LIKE '%T%'`) and regular `__567T____`, returning `0` on invalid formats. | [`src/lib/cohort-sql.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/cohort-sql.js), [`src/app/api/staff/faculty/marks/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/marks/route.js), [`src/app/api/staff/faculty/class-lookup/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/class-lookup/route.js), [`src/app/api/staff/faculty/students/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/students/route.js), [`src/app/api/staff/faculty/attendance/export/csv/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/attendance/export/csv/route.js), [`src/services/academic/LabBatchAllocationService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/LabBatchAllocationService.js), [`src/services/academic/EvaluationReportService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/EvaluationReportService.js), [`src/services/academic/AcademicMonitoringService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/AcademicMonitoringService.js) |
| **Attendance Session Reuse** | Fixed-position `SUBSTRING(6,2)` / `SUBSTRING(9,1)='L'` and `YEAR(CURDATE())` mismatched regular vs lateral cohorts and academic-year offsets. | Replaced with `buildBranchRollCondition` and `buildStudyYearCondition` anchored to `destAssignment.academic_year`. | [`src/app/api/staff/faculty/attendance/reuse/session-data/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/faculty/attendance/reuse/session-data/route.js) |
| **Cohort Lookup (`99 -> 00`)** | `getStudentsByYearAndBranch(year, branch)` used string `slice(-2)` arithmetic, failing lateral `+1` cohort resolution across century boundaries (`1999 -> 2000`). | Computed integer modulo-100 regular and `+1` lateral cohort prefixes (`${lateralYearShort}567${branchCode}__L`) and accepted branch names or codes. | [`src/services/identity/StudentService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/identity/StudentService.js) |
| **Admission Draft Finalization Isolation** | `TG ECET` and `TG EAPCET` drafts shared finalization cache keys and branch queries. | Scoped cache keys and DB predicates by entrance exam type / admission category so neither pathway blocks the other. | [`src/services/AdmissionFinalizationService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/AdmissionFinalizationService.js), [`src/services/admission/AdmissionDraftFinalizeService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/admission/AdmissionDraftFinalizeService.js), [`src/app/api/student/login/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/student/login/route.js) |
| **Legacy `T...L` Test Fixtures** | Existing unit test suites asserted the invalid 11-char `YY567TBBSSL` lateral format. | Aligned 7 existing test suites with the 10-char `YY567BBSSL` specification. | `tests/unit/academic/{kucet-roll-number-batch-audit,lab-batch-allocation}.test.js`, `tests/unit/admission-bridge/derivation.test.js`, `tests/unit/api/staff/certificate-requests-regression.test.js`, `tests/unit/bonafide/bonafide-enhancement.test.js`, `tests/unit/internships/student-internship-edge-cases.test.js`, `tests/unit/pdf/certificate-pdf-generation-all-types.test.js` |

---

## 3. Architecture & New Capabilities Implemented (Phases 2–13)

### 3.1 Database Schema & Migration (`0041`)
- **Schema Definition:** [`src/db/schema/examinations.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/db/schema/examinations.js) exported via [`src/db/schema/index.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/db/schema/index.js)
- **Migration SQL:** [`drizzle/0041_lateral_entry_examinations_and_progression.sql`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/drizzle/0041_lateral_entry_examinations_and_progression.sql) (registered in [`drizzle/meta/_journal.json`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/drizzle/meta/_journal.json) index `41` and [`src/db/baseline-rules.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/db/baseline-rules.js) rule `41`)
- **Tables Added (10):**
  1. `academic_regulations` (with `is_verified` gate, configurable grading JSON, pass thresholds, and promotion rules)
  2. `curriculum_course_credits` (per-regulation/branch/semester subject credits, max marks, and lateral exemption flags)
  3. `student_semester_enrollments` (persisted enrollment history by `student_id`, `academic_year`, `semester`)
  4. `exam_sessions` (Regular/Supplementary exam windows and exam/supplementary fee fields)
  5. `exam_registrations` (student registration, attendance & fee clearance snapshots, lifecycle status)
  6. `exam_registration_subjects` (selected regular and backlog subjects per session)
  7. `hall_tickets` (unique hall-ticket number, HMAC verification hash, revocation metadata)
  8. `student_course_attempts` (immutable per-session marks/grades; marks prior failures `is_backlog_cleared = true` upon supplementary pass without overwriting history)
  9. `student_semester_results` (integer-precision computed SGPA, CGPA, earned credits, and pending backlog counts)
  10. `promotion_decisions` (transactional, idempotent promotion/detention audit trail keyed by `uq_pd_student_src_tgt`)

### 3.2 Deterministic Engines & Domain Services
- [`src/lib/grading-engine.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/grading-engine.js): `assertVerifiedRegulation`, `evaluateCourseAttempt`, `calculateSGPA`, `calculateCGPA` (excludes Semester 1–2 for `LATERAL` students), `evaluatePromotionEligibility` using integer-scaled arithmetic (`toScaledInt` / `roundHalfUp2`).
- [`src/services/academic/EnrollmentAndCurriculumService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/EnrollmentAndCurriculumService.js): Regulation CRUD (defaults `is_verified = false`), explicit `verifyAndActivateRegulation`, curriculum credits, and `ensureInitialEnrollment` (places `LATERAL` students at Year 2 / Sem 3 and blocks Sem 1–2 placement).
- [`src/services/academic/ExaminationService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/ExaminationService.js): Exam sessions, `getEligibleSubjectsForStudent` (filters lateral Sem 1–2, evaluates attendance snapshot, optional fee gate, and unresolved backlogs), `submitExamRegistration`, `reviewExamRegistration`, `issueHallTicket`, `revokeHallTicket`.
- [`src/services/academic/ResultsAndProgressionService.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/academic/ResultsAndProgressionService.js): `recordCourseAttemptMarks`, `calculateAndPublishSemesterResults`, `evaluateAndApplyPromotion`, and `getStudentAcademicSummary`.
- [`src/pdf/templates/HallTicketPDF.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/pdf/templates/HallTicketPDF.js): Server-side `@react-pdf/renderer` hall ticket template.

### 3.3 API Endpoints & UI Portals
- **Admin APIs:** `/api/admin/examinations/{regulations,curriculum,sessions,registrations,results,promotions}`
- **HOD API:** `/api/staff/hod/academic-progression` (supports `?entryType=ALL|LATERAL|REGULAR`)
- **Student APIs:** `/api/student/examinations`, `/api/student/examinations/hall-tickets/[id]/pdf`
- **UI Portals & Navigation (`src/lib/menu-config.js`):**
  - `/admin/examinations` (`AdminExaminationsClient.js`)
  - `/staff/hod/academic-progression` (`HodAcademicProgressionClient.js`)
  - `/student/examinations` (`StudentExaminationsClient.js`)

---

## 4. Academic Rules & Items Requiring Owner Confirmation

Full regulation analysis is recorded in [`docs/academic/LATERAL_ENTRY_REGULATION_MATRIX.md`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/docs/academic/LATERAL_ENTRY_REGULATION_MATRIX.md) and [`docs/academic/EXAMINATION_AND_RESULTS_ARCHITECTURE.md`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/docs/academic/EXAMINATION_AND_RESULTS_ARCHITECTURE.md).

**Verified in Repo Docs/Code:**
- Lateral entry point: II Year, I Semester (Sem 3 overall); 3-year KUCET span (Sem 3–8)
- CIE max 30 (`max(Mid1, Mid2) + Assignment`), SEE max 70 (Theory)
- Attendance policy: `>= 75%` eligible, `65%–74.9%` condonation, `< 65%` detained
- Branch credits across 7 branches from 56 syllabus PDFs (`DOCUMENTATION/features/syllabus.md`)

**`REQUIRES OWNER CONFIRMATION` (Gated by `academic_regulations.is_verified = false` until Admin approval):**
1. Exact active Kakatiya University regulation code(s) per batch (`KU-R18` / `KU-R20` / `KU-R22` / `KU-R24`).
2. Official KU course pass cutoffs (minimum SEE marks, CIE+SEE combined marks, lab separate minimums).
3. Official KU 10-point letter grade scale cutoffs and mandatory-non-credit (`MC`) SGPA/CGPA treatment.
4. Year-to-year promotion minimum credit thresholds and maximum backlog limits for regular vs lateral students.
5. Maximum programme duration, detention, and break-of-study rules.
6. Whether tuition fee clearance strictly blocks hall-ticket issuance and official regular/supplementary exam fee schedules.
7. Genuine `ECE_4_2.pdf` Sem 8 syllabus PDF confirmation (upstream `ECE_4_2.pdf` duplicated `EEE_4_2.pdf`).

---

## 5. Verification & Test Results

All checks below ran cleanly after the final code edit:

| Check | Command | Observed Result |
|---|---|---|
| **ESLint** | `npm run lint` | **Passed** — `0 errors` (`223` pre-existing warnings) |
| **Student Data Security Scan** | `npm run security:scan` | **Passed** (`exit 0`) |
| **Migration & Baseline Audit** | `npm run db:check` | **Passed** — *"All schemas, journals, and baselines are consistent."* |
| **TiDB Testing Migration** | `MIGRATE_TARGET=staging ALLOW_STAGING_TIDB=true npm run db:migrate` | **Passed** on isolated `college_db` (`Total recorded migrations: 46`) |
| **Unit & Integration Test Suite** | `npm test` (Vitest) | **Passed** — **`246 / 246` test files**, **`2560 / 2560` tests passed** in `323.36s` (including new suites `lateral-entry-checkpoint-a.test.js`, `lateral-entry-grading-and-progression.test.js`, `lateral-entry-exam-lifecycle-e2e.test.js`) |
| **Production Next.js Build** | `npm run build` | **Passed** — Next.js 16.4.5 compiled cleanly, `338 / 338` static pages generated, standalone assets copied (`prepare-standalone.mjs`) |
| **GitHub Workflow YAML Validation** | Python `yaml.safe_load` across `.github/workflows/*` | **Passed** — `7` workflow files validated (`ci.yml`, `db-backup.yml`, `db-migrate-tidb.yml`, `deploy.yml`, `playwright.yml`, `student-data-security.yml`, `supabase-keep-alive.yml`) |
| **Live Synthetic E2E Smoke Test (`college_db`)** | Temporary script against isolated TiDB `college_db` using synthetic roll `995670999L` | **Passed** (`exit 0`) — Sem 3 enrollment -> exam registration -> approval -> hall ticket -> marks -> SGPA/CGPA `6.71` -> `ELIGIBLE` promotion -> full cleanup of synthetic records |

### Known Scope Limits
- Browser Playwright specs (`.github/workflows/playwright.yml`) against a live running server were not executed in this offline/isolated build pass.
- Automated workflows and production database `kucet_cms` remain untouched; an owner-verified regulation row must be approved via `/admin/examinations` (`is_verified = true`) before live examination sessions operate.
