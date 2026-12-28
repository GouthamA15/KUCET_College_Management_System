# KUCET CMS — Examination, Results, Backlogs & Academic Progression Architecture

**Last Updated:** December 16, 2026  
**Database Migration:** `drizzle/0041_lateral_entry_examinations_and_progression.sql`

---

## 1. Architectural Principles

1. **Official 10-Character Roll Formats (`src/lib/rollNumber.js`):**
   - Regular B.Tech: `YY567TBBSS` (10 characters)
   - Lateral-Entry B.Tech (`TG ECET`): `YY567BBSSL` (10 characters, strictly no `T`)
2. **Hard Decision Gate (`academic_regulations.is_verified`):**
   - No unverified university rules are hardcoded as active production defaults.
   - `assertVerifiedRegulation()` in `src/lib/grading-engine.js` blocks official exam sessions, hall tickets, grade evaluation, SGPA/CGPA publication, and promotion decisions until an administrator verifies and activates the Kakatiya University / KUCET regulation configuration (`is_verified = true`).
3. **Preserved Historical Attempts (`student_course_attempts`):**
   - Every regular and supplementary attempt is recorded per `(student_id, exam_session_id, subject_code)`.
   - Passing a supplementary exam marks prior failed rows `is_backlog_cleared = true` without overwriting original `FAIL`/`ABSENT` grades or marks.
4. **Lateral-Entry Isolation:**
   - `EnrollmentAndCurriculumService` places `LATERAL` students at Year 2 / Semester 3 and rejects Semester 1–2 enrollments.
   - `ExaminationService.getEligibleSubjectsForStudent()` excludes Sem 1–2 subjects for lateral students.
   - `calculateCGPA()` excludes Sem 1–2 from lateral CGPA and credit denominators.

---

## 2. Database Tables (`src/db/schema/examinations.js`)

| Table | Purpose | Key Unique Constraints |
|---|---|---|
| `academic_regulations` | Configurable KU/KUCET regulation rules & verification gate | `uq_acad_reg_code` (`regulation_code`) |
| `curriculum_course_credits` | Subject credits, CIE/SEE max marks, lateral exemption flag | `uq_ccc_reg_branch_sem_sub` |
| `student_semester_enrollments` | Persisted student semester placement history | `uq_sse_student_ay_sem` |
| `exam_sessions` | Regular/supplementary exam session windows & fees | `uq_exam_session_code` |
| `exam_registrations` | Student exam registration, attendance & fee clearance snapshots | `uq_er_session_student` |
| `exam_registration_subjects` | Registered regular and backlog subjects per session | `uq_ers_reg_subject` |
| `hall_tickets` | Verifiable issued/revoked hall tickets with HMAC hash | `uq_ht_number` |
| `student_course_attempts` | Immutable per-session course marks, grades & backlog flags | `uq_sca_student_session_sub` |
| `student_semester_results` | Published SGPA, CGPA, credit & backlog summaries | `uq_ssr_student_session` |
| `promotion_decisions` | Idempotent transactional promotion/detention audit trail | `uq_pd_student_src_tgt` |

---

## 3. API Endpoints

- **Admin (`/api/admin/examinations/*`):**
  - `GET/POST/PATCH /api/admin/examinations/regulations`
  - `POST /api/admin/examinations/curriculum`
  - `GET/POST/PATCH /api/admin/examinations/sessions`
  - `GET/PATCH /api/admin/examinations/registrations` (verify/approve/reject/lock/issue/revoke hall ticket)
  - `POST /api/admin/examinations/results` (record marks, compute & publish SGPA/CGPA)
  - `POST /api/admin/examinations/promotions` (enroll & idempotent promotion evaluation)
- **HOD / Staff (`/api/staff/hod/academic-progression`):**
  - `GET /api/staff/hod/academic-progression?entryType=ALL|LATERAL|REGULAR`
- **Student (`/api/student/examinations/*`):**
  - `GET/POST /api/student/examinations`
  - `GET /api/student/examinations/hall-tickets/[id]/pdf`

---

## 4. Testing with Synthetic Lateral-Entry Records

Use clearly synthetic identifiers (e.g., `255670901L`, `255673002L`) and a test-only `academic_regulations` configuration (`is_verified = true` in unit mocks or isolated `college_db` test fixtures):
- Never run test emails to real students.
- Clean up synthetic DB rows after isolated testing.
