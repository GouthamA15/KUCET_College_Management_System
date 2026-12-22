# KUCET CMS — Staff Onboarding & Public Notice Board Discovery Report

**Type:** Investigation Only (No Code, Schema, Config, or Data Changes Made)  
**Date:** 2026-12-22  
**Repository:** `/run/media/admino/New Volume/User/Desktop/CMS`  
**Branch:** `testvanilla`  
**Commit:** `543385c0f96736e2cee1c8e43b2e201e3bcc1538` (`fix(attendance): unify shared lab allocation and attendance scopes`)  
**Working Tree:** Clean (no staged, unstaged, or untracked modifications before writing this report)

---

## 1. Executive Summary

This report documents the actual, verified implementation of the KUCET College Management System (CMS) ahead of two planned features:

1. **Staff Registration Approval and Initial Password Delivery**
2. **Public Notice Board with Student Attendance Information**

### Key Findings

- **Dual/Divergent Staff Onboarding Codepaths:** The live staff registration and approval flow uses Next.js App Router API routes (`POST /api/public/staff-registration`, `POST /api/admin/staff-requests/[id]/approve`, `POST /api/public/staff-registration/activate`) backed by `staff_registration_requests`, `staff_accounts`, `staff_account_roles`, `staff_academic_affiliations`, and `staff_account_activation_tokens`. A separate legacy service, `src/services/identity/StaffRegistrationService.js`, is **stale and incompatible with the current schema** (it writes non-existent `branch`/`department` columns and uses a temporary plaintext password email flow with bcrypt cost 10).
- **Critical Approval & Password Bugs Discovered:**
  - `POST /api/auth/employee-login` calls `bcrypt.compare(password, staff.password_hash)` **before** checking `account_status !== 'ACTIVE'`; for newly approved `PENDING_ACTIVATION` accounts where `password_hash` is `NULL`, `bcrypt.compare` throws a runtime error (HTTP 500 instead of 403).
  - `src/db/schema/identity.js` omits `password_changed_at` from `staffAccounts`, even though `drizzle/0016_reconcile_staff_and_hod_schema.sql`, `PasswordResetService.js`, and `POST /api/auth/change-password/staff` write to it.
  - `POST /api/admin/staff-requests/[id]/approve` wraps `sendInstitutionalEmail()` in `try/catch`, but `sendEmail()` **never throws** on Brevo/provider failure — it returns `{ success: false, message }`. The route therefore falsely reports `"Request approved and activation email sent."` even when email delivery fails.
  - `POST /api/public/staff-registration/activate` enforces only `min(8)` on password strength server-side (no complexity regex), unlike `PasswordResetService.js` and `POST /api/auth/change-password/staff`.
  - `POST /api/admin/staff-requests/[id]/resend-activation` does **not** invalidate prior unused activation tokens.
  - `POST /api/public/staff-registration/email/send-otp` uses `Math.random()` (not `crypto.randomInt()`), stores plaintext OTPs in `otp_codes`, and has no rate limiting.
- **Multiple Divergent Attendance Calculation Paths:** Attendance is recorded authoritatively into `attendance_sessions` and `student_attendance` (with `batch_number`: `0` = Whole Class, `1` = Batch 1, `2` = Batch 2), and `syllabus_subjects.subject_type` classifies `'theory'` vs `'lab'`. However, calculation logic is duplicated across at least 6 locations with different denominators and batch-filtering rules (`AttendanceCalculationService`, `StreakService`/`UnifiedAttendanceRepository`, `AcademicMonitoringService`, `ExaminationService`, HOD analytics API, coordinator monitoring API, and student academic-info API).
- **Public Attendance Feasibility:** No public endpoint currently exposes attendance data. The existing public student lookup (`GET /api/public/student/[rollno]`) intentionally exposes only minimal ID-card QR verification fields (`rollNo`, `studentName`, `branch`, `academicYear`, `admissionYear`) with strict rate limiting (`15 req / 60s`, `failClosed: true`) and `no-store` cache headers. A new **dedicated, read-only, rate-limited public attendance service/API** should be designed — reusing canonical `faculty_subject_assignments`, `syllabus_subjects`, `attendance_sessions` (`submitted_at IS NOT NULL`), `student_attendance`, and `lab_batch_allocations`/`lab_batch_students` — rather than exposing existing authenticated endpoints.

---

## 2. Current System Architecture

### 2.1 Repository & Stack

| Subsystem | Verified Implementation | Source |
| :--- | :--- | :--- |
| Framework | Next.js `^16.4.5` (App Router, Turbopack, standalone output) | `package.json` |
| UI Library | React `^19.2.4`, Tailwind CSS `^4`, `lucide-react` | `package.json` |
| Database | MySQL 8.0 / TiDB Cloud via `mysql2` `^3.16.0` + Drizzle ORM `^0.45.1` | `package.json`, `src/db/` |
| Migrations | Versioned Drizzle SQL (`0000_...sql` through `0041_...sql`), `src/db/migrate.js`, `src/db/audit-migrations.mjs` | `drizzle/`, `package.json` |
| Auth | HTTP-only JWT cookies via `jose` `^6.1.3` (`HS256`), refresh tokens in `refresh_tokens`, active sessions in `user_sessions` | `src/proxy.js`, `src/db/schema/identity.js`, `src/lib/auth-utils.js` |
| Password Hashing | `bcrypt` `^6.0.0` (salt rounds `12` in active routes/services; `10` in legacy `StaffRegistrationService.js`) | `src/services/identity/PasswordResetService.js`, `src/app/api/public/staff-registration/activate/route.js` |
| Validation | `zod` `^4.6.7` via `wrapHandler({ schema, auth, handler })` | `src/lib/api-utils.js` |
| Rate Limiting | 3-tier: Upstash Redis (`@upstash/ratelimit`) → TCP Redis (`ioredis`) → MySQL `rate_limits` → bounded in-memory Map (`5000` max) | `src/lib/rate-limit.js` |
| Email | Provider abstraction (`EmailProvider` → `BrevoEmailProvider` HTTP API `https://api.brevo.com/v3/smtp/email`) with CircuitBreaker and category-based API keys | `src/lib/email.js`, `src/lib/email-categories.js`, `src/lib/providers/email/` |
| Realtime | Socket.IO (`^4.8.4`), Supabase Realtime, Redis pub/sub via `src/lib/sse.js` (`broadcastUpdate`) | `src/lib/providers/realtime/`, `src/lib/sse.js` |
| Logging | Pino `^10.3.1` via `@/lib/logger` | `src/lib/logger.js` |
| Observability | Sentry (`@sentry/nextjs` `^10.78.0`) | `package.json` |
| PDF Generation | `@react-pdf/renderer` `^4.3.2` | `src/pdf/` |
| Testing | Vitest `^4.1.12` (unit), Playwright `^1.58.2` (E2E) | `package.json` |

### 2.2 Database Schema Organization (`src/db/schema/`)

| File | Responsibility |
| :--- | :--- |
| `identity.js` | `students`, `staff_registration_requests`, `staff_accounts`, `staff_roles`, `staff_account_roles`, `staff_academic_affiliations`, `staff_account_activation_tokens`, `principal`, `user_sessions`, `refresh_tokens`, `otp_codes`, `password_reset_tokens`, `student_inactivity_logs`, `student_reactivation_requests` |
| `academic.js` | `system_configs`, `college_info`, `academic_calendar`, `syllabus_subjects`, `syllabus_structure`, `elective_groups`, `elective_group_subjects`, `semesters`, `academic_departments`, `academic_programs`, `makeup_class_exceptions` |
| `operations.js` | `faculty_subject_assignments`, `faculty_hod_assignments`, `faculty_coordinator_assignments`, `faculty_hod_requests`, `faculty_subject_interests`, `faculty_substitutions`, `timetable_instances`, `branch_timetable`, `timetable_slot_faculty`, `lab_batch_allocations`, `lab_batch_students`, `lab_batch_allocation_audit_logs`, `student_marks`, `branch_config`, `student_requests`, `bug_reports`, `database_backup_logs` |
| `attendance.js` | `student_attendance`, `attendance_sessions`, `attendance_session_logs`, `student_attendance_disputes`, `attendance_dispute_attachments`, `attendance_audit_logs` |
| `archive.js` | Physical legacy archive tables including `archive_student_attendance`, `archive_attendance_sessions` |
| `examinations.js` | Exam registration, hall tickets, grades, backlogs, progression |
| `finance.js` | Fee ledger, payments, scholarships |
| `internships.js` | Internship companies, opportunities, applications |
| `registry.js` | Student profiles/documents registry |
| `security.js` | `audit_logs`, `rate_limits`, security events |
| `streaks.js` | `student_streak_snapshots`, milestones, emoji preferences |

### 2.3 Roles and Authorization

| Role | Table / Role Code | Proxy Route Scope (`src/proxy.js`) |
| :--- | :--- | :--- |
| Super Admin / Principal | `principal` table (`admin_auth` cookie) or `staff_roles.role_code = 'PRINCIPAL'` | `/admin/*`, `/api/admin/*` |
| Faculty | `staff_accounts` + `staff_roles` (`FACULTY`) | `/staff/faculty/*`, `/api/staff/*` |
| HOD | Faculty + active row in `faculty_hod_assignments` (or `PRINCIPAL`) | `/staff/hod/*`, `/staff/academic-calendar` |
| First-Year Coordinator | Faculty + active date-bounded row in `faculty_coordinator_assignments` (`coordinator_type = 'FIRST_YEAR'`) | `/staff/first-year/*`, `/staff/admission/id-cards` |
| Internship Coordinator | Faculty + active date-bounded row in `faculty_coordinator_assignments` (`coordinator_type = 'INTERNSHIP'`) | `/staff/internship/*` |
| Admission Staff | `staff_accounts` + `staff_roles` (`ADMISSION_STAFF`) → mapped to `role: 'admission'` | `/staff/admission/*` |
| Scholarship Staff | `staff_accounts` + `staff_roles` (`SCHOLARSHIP_STAFF`) → mapped to `role: 'scholarship'` | `/staff/scholarship/*` |
| Student | `students` table (`student_auth` cookie) | `/student/*`, `/api/student/*` |

**Note on Route Protection (`src/proxy.js`):**
- `config.matcher` excludes `api/auth`, `api/public`, `api/dev`, `api/verify`, `api/health`, `_next/static`, `_next/image`, `favicon.ico`, `sw.js`, manifests, `robots.txt`, `sitemap.xml`, `assets`, `screenshots`.
- All `/api/public/*` routes bypass proxy auth entirely and must implement their own rate limiting, validation, and cache headers.
- `/api/admin/*` requires `adminPayload`; `/api/staff/*` requires `staffPayload` (with select shared endpoints also accepting `adminPayload`).
- Per-request cryptographic CSP nonces are injected in `src/proxy.js` via `generateCspNonce()` and `buildCspHeader()`.

---

## 3. Complete Staff Registration Workflow (Part B1)

### 3.1 Entry Points & Frontend

- **Public UI page:** `src/app/staff-registration/page.js`
- **Public submission API:** `POST /api/public/staff-registration` (`src/app/api/public/staff-registration/route.js`)
- **Email OTP APIs:**
  - `POST /api/public/staff-registration/email/send-otp` (`src/app/api/public/staff-registration/email/send-otp/route.js`)
  - `POST /api/public/staff-registration/email/verify-otp` (`src/app/api/public/staff-registration/email/verify-otp/route.js`)

### 3.2 Pre-Submission Email Verification

1. Applicant enters email and calls `POST /api/public/staff-registration/email/send-otp`.
   - Generates a 6-digit OTP via `Math.floor(100000 + Math.random() * 900000).toString()` (**weak PRNG — confirmed finding**).
   - Deletes prior `otp_codes` rows for that email (`identifier = cleanEmail`).
   - Stores OTP in plaintext in `otp_codes` with 15-minute expiry (`expires_at`).
   - Sends email with category `EMAIL_CATEGORIES.AUTH_OTP` via `sendInstitutionalEmail()`.
   - **No rate limiting** is applied to this endpoint.
2. Applicant submits OTP to `POST /api/public/staff-registration/email/verify-otp`.
   - Checks `otp_codes` for matching `identifier` and `otp_code`.
   - Deletes OTP on expiry or success.
   - Issues an HS256 JWT (`verificationToken`, 2-hour expiry) with payload `{ verifiedEmail: cleanEmail, purpose: 'staff_registration_email' }`.
   - **No rate limiting / brute-force lockout** on OTP verification.

### 3.3 Registration Request Submission & Storage

Validated by Zod schema in `src/app/api/public/staff-registration/route.js`:

| Field | Required | Validation / Notes |
| :--- | :--- | :--- |
| `fullName` | Yes | `z.string().min(1)` |
| `email` | Yes | `z.string().email()`, must match `verificationToken.verifiedEmail` |
| `mobile` | Yes | `z.string().regex(/^\d{10}$/)`, encrypted with `encrypt(mobile)` into `mobile_hash` |
| `requested_role` | Yes | Enum: `'FACULTY' \| 'ADMISSION_STAFF' \| 'SCHOLARSHIP_STAFF'` |
| `designation` | Yes | `z.string().min(1)` |
| `address` | No | Optional text |
| `verificationToken` | Yes | Verified via `jwtVerify` with `purpose === 'staff_registration_email'` |
| `academic_affiliations` | Conditional | Required for `FACULTY` (validated against active `academic_departments` and `academic_programs`). Forbidden for non-faculty roles. |

- **Identifier Assignment:** Auto-increment integer `staff_registration_requests.id`. `employee_id` is **not** required or set at registration submission time (it is generated later during approval).
- **Duplicate Prevention:** Checks `staff_accounts.email` (HTTP 409) and `staff_registration_requests.email` for ANY existing status (`PENDING`, `APPROVED`, or `REJECTED` → HTTP 409). **Note:** There is no `uniqueIndex` on `staff_registration_requests.email` in the schema (only a non-unique `index('idx_staff_req_email')`), so concurrent submissions could race.
- **Photographs / Documents:** The live `POST /api/public/staff-registration` route does **not** accept or store `pfp` or `signature` uploads (even though `pfp` and `signature` columns exist on `staff_registration_requests`).
- **Category Mapping:** `FACULTY` → `'FACULTY'`; `ADMISSION_STAFF` / `SCHOLARSHIP_STAFF` → `'NON_TEACHING'`.
- **Realtime Broadcast:** Emits `STAFF_REGISTRATION_CREATED` via `broadcastUpdate` (non-blocking).

---

## 4. Staff Approval & Initial Password Workflow (Part B2 & B3)

### 4.1 Flow Diagram (Current Implementation)

```mermaid
flowchart TD
    A[Applicant opens /staff-registration] --> B[POST /api/public/staff-registration/email/send-otp]
    B --> C[6-digit OTP stored plaintext in otp_codes, 15m expiry]
    C --> D[POST /api/public/staff-registration/email/verify-otp]
    D --> E[HS256 verificationToken JWT, 2h expiry]
    E --> F[POST /api/public/staff-registration]
    F --> G[Row inserted in staff_registration_requests: status=PENDING]
    G --> H[Admin opens /admin/staff-requests]
    H --> I{Admin Action}
    I -->|Approve| J[POST /api/admin/staff-requests/:id/approve]
    I -->|Reject| K[POST /api/admin/staff-requests/:id/reject]
    I -->|Resend| L[POST /api/admin/staff-requests/:id/resend-activation]
    subgraph Approval Transaction
        J --> T1[SELECT ... FOR UPDATE request]
        T1 --> T2[Generate KU-XXXXXX-NNNN employee_id]
        T2 --> T3[INSERT staff_accounts: password_hash=NULL, status=PENDING_ACTIVATION]
        T3 --> T4[INSERT staff_account_roles & staff_academic_affiliations]
        T4 --> T5[UPDATE request: status=APPROVED]
        T5 --> T6[INSERT SHA-256 token hash in staff_account_activation_tokens, 48h]
        T6 --> T7[INSERT audit_logs]
    end
    T7 --> M[sendInstitutionalEmail: /register/staff/activate?token=RAW_TOKEN]
    M --> N[Staff opens /register/staff/activate?token=...]
    N --> O[SSR pre-validates token hash, expiry, used_at, account status]
    O --> P[PasswordSetupClient POST /api/public/staff-registration/activate]
    P --> Q[Transaction: bcrypt cost 12, status=ACTIVE, token.used_at=NOW, audit_logs]
    Q --> R[Staff logs in via POST /api/auth/employee-login]
```

### 4.2 Admin Approval Details (`POST /api/admin/staff-requests/[id]/approve`)

- **Auth:** `wrapHandler({ auth: 'admin' })`.
- **Admin UI:** `src/app/admin/staff-requests/page.js` and `StaffRequestsClient.js`.
- **Transaction Scope:** **Yes — single `db.transaction()`** performs all database mutations atomically:
  1. Locks request row via `.for('update')`.
  2. Verifies `request.status === 'PENDING'` and `request.email_verified_at` is truthy.
  3. Generates unique `employee_id`: `` `KU-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${Date.now().toString().slice(-4)}` ``.
  4. Always creates a **new** `staff_accounts` row (`account_status: 'PENDING_ACTIVATION'`, `password_hash: NULL`). Does not reuse existing accounts (unique index on `email` and `employee_id` would fail if duplicate).
  5. Resolves `staff_roles.role_code === request.requested_role` (throws if missing) and inserts `staff_account_roles`.
  6. For `FACULTY`, parses `academic_affiliations` JSON and creates `staff_academic_affiliations` rows (auto-creating missing `academic_departments`/`academic_programs` rows if needed).
  7. Updates `staff_registration_requests` to `status = 'APPROVED'`, `processed_at = new Date()`, `processed_by_admin_id = adminId`.
  8. Generates activation token: `rawToken = crypto.randomBytes(32).toString('hex')`, hashes via SHA-256 (`tokenHash`), stores in `staff_account_activation_tokens` with **48-hour expiry**.
  9. Inserts two `audit_logs` rows: `STAFF_REGISTRATION_APPROVED` and `STAFF_ACCOUNT_CREATED`.
- **Rollback Behavior:** If any step inside the transaction fails (e.g., missing role, duplicate email, invalid JSON), the entire approval and account creation roll back cleanly.
- **Post-Commit Side Effects:**
  - Realtime SSE broadcasts: `STAFF_REGISTRATION_APPROVED`, `STAFF_CREATED` (non-blocking).
  - Email sent via `sendInstitutionalEmail()` with `action.url = ${baseUrl}/register/staff/activate?token=${result.rawToken}` and category `STAFF_ONBOARDING`.
  - **Defect:** `sendInstitutionalEmail()` returns `{ success: false, message }` instead of throwing; therefore, the route's `try/catch` does not detect Brevo API errors or suppressed non-prod emails, and returns `"Request approved and activation email sent."` falsely.

### 4.3 Current Password Initialization Flow

```mermaid
sequenceDiagram
    participant Staff
    participant Page as /register/staff/activate (RSC)
    participant API as POST /api/public/staff-registration/activate
    participant DB as MySQL/TiDB

    Staff->>Page: GET ?token=<rawToken>
    Page->>Page: SHA-256(token)
    Page->>DB: SELECT staff_account_activation_tokens WHERE token_hash
    DB-->>Page: tokenRecord (check exists, used_at IS NULL, not expired)
    Page->>DB: SELECT staff_accounts (check status === PENDING_ACTIVATION)
    Page-->>Staff: Render PasswordSetupClient (with Name, Emp ID, Role)
    Staff->>API: POST { token, password }
    API->>API: Rate limit (5 req / 15 min per IP, failClosed: true)
    API->>API: Zod check: min(8) ONLY (no complexity regex server-side)
    API->>DB: TX: SELECT token FOR UPDATE, SELECT account FOR UPDATE
    API->>API: Validate !used_at, !expired, account_status === PENDING_ACTIVATION
    API->>API: bcrypt.hash(password, 12)
    API->>DB: UPDATE staff_accounts SET password_hash, account_status='ACTIVE'
    API->>DB: UPDATE token SET used_at=NOW()
    API->>DB: INSERT audit_logs (STAFF_ACCOUNT_ACTIVATED)
    API-->>Staff: 200 Account activated successfully
```

| Aspect | Current Implementation |
| :--- | :--- |
| Token Format | Random 32 bytes → 64-char hex (`crypto.randomBytes(32).toString('hex')`). Not a JWT or signed token. |
| Storage | `staff_account_activation_tokens.token_hash` (SHA-256 hex digest, `uniqueIndex('idx_staff_activation_token')`). |
| Expiration | 48 hours from creation. |
| Single-Use | Enforced via `used_at` timestamp + row-level `FOR UPDATE` lock inside `db.transaction()`. |
| Overwrite Prevention | Blocks if `tokenRecord.used_at` is set (409) or `account.account_status === 'ACTIVE'` (409) or `!== 'PENDING_ACTIVATION'` (400). |
| Resend Link | `POST /api/admin/staff-requests/[id]/resend-activation` creates a new 48h token **without revoking old unused tokens**. |
| Login Before Setup | Intended to be blocked (403), **but currently crashes with 500** because `bcrypt.compare(password, null)` runs before the `account_status !== 'ACTIVE'` check. |
| Password Hashing | `bcrypt` cost `12` in `/activate`, `change-password/staff`, and `PasswordResetService`. |
| Link Base URL | Uses `getBaseUrl()` from `src/lib/email.js` (note: password reset uses the stricter `getTrustedResetBaseUrl()`, which enforces HTTPS in production). |

### 4.4 Legacy / Stale Code Warning

`src/services/identity/StaffRegistrationService.js` is **not** wired to the active API routes above and contains incompatible code:
- References removed `branch` and `department` columns on `staff_registration_requests`.
- Generates a temporary password (`generateSecureRandomPassphrase()`) with bcrypt cost `10` and emails it in plaintext.
- Does not create activation tokens or use transactions.

---

## 5. Email Infrastructure (Part B4)

- **Provider:** Brevo transactional email HTTP API (`https://api.brevo.com/v3/smtp/email`) via `src/lib/providers/email/BrevoEmailProvider.js` (selected by `src/lib/providers/email/factory.js`).
- **Abstraction:** `sendEmail()` and `sendInstitutionalEmail()` in `src/lib/email.js`.
- **Execution Model:** **Synchronous** direct HTTP `fetch()` inside API routes. **No queue, no retry queue, no delivery status table.** Protected only by an in-memory `CircuitBreaker` (`getBreaker('BrevoEmail_' + category)`).
- **Category Isolation (`src/lib/email-categories.js`):** Each category requires its own env vars (`BREVO_API_KEY_<CAT>`, `BREVO_SENDER_EMAIL_<CAT>`, `BREVO_SENDER_NAME_<CAT>`, optional `BREVO_REPLY_TO_EMAIL_<CAT>`):
  - `AUTH_OTP` (staff registration email OTP)
  - `STAFF_ONBOARDING` (approval activation link & resend)
  - `PASSWORD_RECOVERY` (forgot-password reset links)
  - `SECURITY_ALERTS`, `ADMISSIONS`, `SCHOLARSHIP`, `SYSTEM_OPERATIONS`
  - Legacy fallback (`BREVO_API_KEY` / `EMAIL_USER`) is enabled only when `ENABLE_LEGACY_BREVO_KEY_FALLBACK === 'true'`.
- **Non-Production Suppression Policy:** `checkEmailDeliveryPolicy()` blocks real Brevo sends in `development`, `staging`, `testing`, and `preview` unless `ALLOW_NONPROD_EMAIL_DELIVERY === 'true'`. `DISABLE_PASSWORD_RESET_EMAILS === 'true'` acts as a kill switch for `PASSWORD_RECOVERY`.
- **Error Handling & Logging:** Masks recipient/sender emails in Pino logs (`maskEmail()`). Returns `{ success: boolean, message, suppressed?, messageId? }` — **does not throw**.
- **Templates:** Unified HTML + plain-text builder in `src/lib/email.js` (`buildInstitutionalEmailHtml`, `buildInstitutionalEmailText`), logo resolved by `getEmailLogoUrl()` (`public/assets/ku-college-logo.png` with fallback to `https://login.kucet.in/assets/ku-college-logo.png`).
- **Note:** Rejection route (`POST /api/admin/staff-requests/[id]/reject`) does **not** send a rejection email in the current live route (only the stale `StaffRegistrationService.js` had a rejection email).

---

## 6. Password Security Implementation (Part B5)

| Mechanism | Verified Status | Source |
| :--- | :--- | :--- |
| Hashing Algorithm | `bcrypt` cost `12` (active routes & services); cost `10` in stale `StaffRegistrationService.js` | `PasswordResetService.js`, `activate/route.js`, `change-password/staff/route.js` |
| Strength Rules (Reset & Change) | Min 8 chars, lowercase, uppercase, digit, special char (`/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/`). No explicit max length enforced in regex. | `PasswordResetService.js`, `change-password/staff/route.js` |
| Strength Rules (Activation API) | **Server:** only `z.string().min(8)`. **Client:** checks `length >= 8`, uppercase, lowercase, AND `(digit OR special)` — weaker than reset/change regex. | `activate/route.js`, `PasswordSetupClient.js` |
| Forgot / Reset Password | `PasswordResetService` — random 32-byte hex token, SHA-256 hashed in `password_reset_tokens`, 60-min expiry, single-use (`used_at`), rotates old tokens, `ACTIVE` accounts only, layered rate limits (global 50/15m, IP 5/15m, account 3/15m, cooldown 1/120s, `failClosed: true`), clears login lockout on success. | `src/services/identity/PasswordResetService.js`, `src/app/api/auth/forgot-password/staff/route.js`, `src/app/api/auth/reset-password/route.js` |
| Authenticated Change Password | Requires `oldPassword` + `newPassword`, prevents reusing current password, logs `PASSWORD_CHANGED` security event. **Does NOT revoke existing `user_sessions` or `refresh_tokens`.** | `src/app/api/auth/change-password/staff/route.js` |
| Session Invalidation on Reset | **Yes** — sets `user_sessions.is_revoked = true` and `refresh_tokens.revoked_at = NOW()` in transaction. | `PasswordResetService.js` |
| Login Brute-Force Protection | `POST /api/auth/employee-login`: IP+UA rate limit (`5 / 900s`, `failClosed: true`) + per-account lockout (`8 / 1800s`, `failClosed: true`). | `src/app/api/auth/employee-login/route.js` |
| Forced First-Login Password Change | **Not implemented** in schema/DB (`must_change_password` was removed with `clerks` table migration `0012` → `0014`). `employee-login` line 178 still references `!!staff.must_change_password`, which is always `false`. | `src/app/api/auth/employee-login/route.js`, `src/db/schema/identity.js` |
| Password Retrieval | Initial passwords cannot be retrieved or displayed after setup (stored only as bcrypt hash; activation tokens stored only as SHA-256 hash). | `src/db/schema/identity.js` |

---

## 7. Attendance Database Schema & Relationships (Part C1)

```mermaid
erDiagram
    students ||--o{ student_attendance : "has"
    students ||--o{ lab_batch_students : "allocated to"
    faculty_subject_assignments ||--o{ attendance_sessions : "conducts"
    faculty_subject_assignments ||--o{ student_attendance : "tracks"
    attendance_sessions ||--o{ student_attendance : "contains"
    lab_batch_allocations ||--o{ lab_batch_students : "defines"
    lab_batch_allocations ||--o{ attendance_sessions : "scopes"
    syllabus_subjects ||--o{ faculty_subject_assignments : "classifies (theory/lab)"
    semesters ||--o{ academic_calendar : "bounds"
    staff_accounts ||--o{ faculty_subject_assignments : "teaches"
```

| Table | Key Columns | Unique Constraints / Indexes | Notes |
| :--- | :--- | :--- | :--- |
| `students` | `id`, `roll_no`, `name`, `student_status` (`ACTIVE`/`DISCONTINUED`/`INACTIVE_ATTENDANCE`), `academic_status` (`REGULAR`/`ACTIVE`/`GRADUATED`/`DETAINED`/`SUSPENDED`/`DROPPED`), `academic_offset_years`, `admission_date`, `is_archived` | `uq_students_roll_no`, `idx_students_archived` | Cohort derived from `roll_no` + `academic_offset_years` via `src/lib/cohort-sql.js` |
| `syllabus_subjects` | `subject_code` (PK), `subject_name`, `subject_type` (`'theory' \| 'lab'`) | PK on `subject_code` | Canonical theory vs lab classification |
| `faculty_subject_assignments` | `id`, `staff_account_id`, `subject_code`, `subject_name`, `branch`, `course_semester`, `academic_term`, `academic_year`, `is_active` | `uq_faculty_subject_assignment`, `idx_fsa_branch_sem`, `idx_fsa_faculty` | Canonical assignment = earliest `created_at` row for `(subject_code, branch, course_semester, academic_year)` |
| `attendance_sessions` | `id`, `assignment_id`, `attendance_date`, `session_number` (1–8), `batch_number` (`0`=Whole Class, `1`=Batch 1, `2`=Batch 2), `allocation_id`, `faculty_id`, `submitted_at`, `is_active`, `total_students`, `present_count`, `absent_count`, `topic_covered`, `is_archived` | `uq_assignment_session_slot_batch (assignment_id, attendance_date, session_number, batch_number)` | **`submitted_at IS NOT NULL`** marks a finalized/conducted session |
| `student_attendance` | `id`, `session_id`, `student_id`, `assignment_id`, `date`, `session`, `status` (`PRESENT`/`ABSENT`/`NCC`/`MEDICAL`), `submitted_at`, `is_archived`, `record_version`, `last_modified_by` | `uq_student_attendance (student_id, assignment_id, date, session)`, `uq_session_student (session_id, student_id)` | Prevents duplicate rows per student per session/slot |
| `lab_batch_allocations` | `id`, `academic_year`, `branch`, `semester`, `subject_code`, `batch_1_name`, `batch_2_name`, `status` (`DRAFT`/`PUBLISHED`/`ARCHIVED`), `version` | `uq_lab_allocation_version` | Published membership is immutable for its period |
| `lab_batch_students` | `id`, `allocation_id` (FK), `student_id` (FK), `batch_number` (`1` or `2`) | `uq_allocation_student (allocation_id, student_id)` | Exact student-to-batch membership |
| `student_attendance_disputes` | `id`, `student_id`, `assignment_id`, `attendance_date`, `session`, `original_status`, `requested_status`, `status` | `uq_student_dispute_session` | Dispute resolution workflow |
| `attendance_audit_logs` | `id`, `student_id`, `assignment_id`, `attendance_date`, `session`, `previous_status`, `new_status`, `modified_by_staff_id`, `change_type`, `dispute_id` | `idx_aal_student_date`, `idx_aal_assignment` | Audit trail for manual/dispute corrections |
| `semesters` | `id`, `academic_year`, `semester`, `start_date`, `end_date`, `weekend_pattern` | — | Authoritative source of current semester |
| `academic_calendar` | `id`, `date`, `academic_year`, `semester`, `day_type` (`WORKING`/`HOLIDAY`/`EXAM`/`INTERNAL`/`EVENT`) | `uq_academic_calendar_date` | Used to validate attendance dates |

---

## 8. Attendance Recording & Scope Workflow (Part C2 & C3)

```mermaid
flowchart TD
    A[Faculty selects subject, date, session S1-S8, batch 0/1/2] --> B{Method}
    B -->|Manual Sheet| C[POST /api/staff/faculty/attendance]
    B -->|QR/PIN Live Session| D[POST /api/staff/faculty/attendance/session]
    D --> E[Student verifies via /api/student/attendance/verify]
    C --> F[Zod validate + Auth check: primary / HOD / principal / substitute / admin]
    F --> G[Resolve canonical targetAssignmentId: earliest created_at]
    G --> H[Verify isSemesterActive & validateAttendanceDate]
    H --> I{batch_number > 0?}
    I -->|Yes| J[Require PUBLISHED lab_batch_allocations & verify every student in batch]
    I -->|No| K[validateWholeClassSubmission]
    J --> L[TX: acquireSlotSessionsForUpdate + findConflictingSlotSession]
    K --> L
    L --> M{Scope conflict?}
    M -->|Yes| N[HTTP 409 ATTENDANCE_SCOPE_CONFLICT]
    M -->|No| O[Upsert attendance_sessions with submitted_at=now, is_active=false]
    O --> P[Bulk upsert student_attendance via onDuplicateKeyUpdate]
    P --> Q[Invalidate student_streak_snapshots]
    Q --> R[SSE broadcast ATTENDANCE_SAVED + EventBus publish]
```

### Scope & Batch Rules

- **`batch_number` encoding:**
  - `0` = Whole Class
  - `1` = Batch 1
  - `2` = Batch 2
- **Mutual exclusion per slot:** `findConflictingSlotSession()` (`src/lib/attendance-concurrency.js`) prevents mixing Whole Class (`0`) and Batch (`1`/`2`) in the same `(assignment_id, attendance_date, session_number)` slot (returns HTTP 409 `ATTENDANCE_SCOPE_CONFLICT`).
- **Batch 1 and Batch 2 coexistence:** Two separate `attendance_sessions` rows **can** coexist in the same date and session slot for `batch_number = 1` and `batch_number = 2` (permitted by `uq_assignment_session_slot_batch`).
- **Disjointness:** `LabBatchAllocationService` enforces that a student belongs to at most one batch (1 or 2) per allocation, and published allocations are immutable for the period.
- **Regular vs Lateral Roll Parsing:** `LabBatchAllocationService.extractSerial()` handles Regular (`YY567TBBSS`) and Lateral (`YY567BBSSL`). Prefixed ranges (`R1-R30`, `L1-L10`) are required when serial numbers collide.
- **Theory vs Lab:** Classified authoritatively by `syllabus_subjects.subject_type` (`'theory' | 'lab'`), exposed via helper `resolveCanonicalSubjectType()` in `src/lib/academic-utils.js`.
- **Canonical Assignment ID:** Multiple `faculty_subject_assignments` rows can exist for the same `(subject_code, branch, course_semester, academic_year)` (e.g., co-teaching). Attendance routes resolve the canonical ID by ordering by `created_at ASC` and picking the first row.
- **Deletion (`DELETE /api/staff/faculty/attendance`):** Requires explicit `batch` query parameter (`0`, `1`, or `2`). Deletes `student_attendance` rows for that session and resets `attendance_sessions.submitted_at = NULL`, `total_students = 0`, `present_count = 0`, `absent_count = 0`.

---

## 9. Attendance Calculation Formulas & Divergences (Part C4)

```mermaid
flowchart LR
    subgraph Authoritative Session-Based
        S1[AttendanceCalculationService.calculateCohortAttendance]
        S2[StreakService + UnifiedAttendanceRepository]
    end
    subgraph Row-Count Based
        R1[HOD Analytics API /api/staff/hod/attendance-analytics]
        R2[Coordinator Monitoring API]
        R3[Student Academic Info API]
    end
```

### Universal Attended Status Rule
Across **all** active services and routes, attended statuses are:
```sql
status IN ('PRESENT', 'NCC', 'MEDICAL')
```
(`ABSENT` is excluded from attended count; legacy `archive_student_attendance` fallback in `AttendanceCalculationService` also accepts `'EXEMPTED'`.)

### Comparison of Calculation Implementations

| Location | Denominator | Numerator | Batch-Aware? | `submitted_at IS NOT NULL`? | Missing Row Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `AttendanceCalculationService.calculateCohortAttendance()` | `COUNT(DISTINCT attendance_sessions.id)` where `submitted_at IS NOT NULL` AND (`batch=0` OR `batch=studentBatch` OR student row exists) | `COUNT(DISTINCT session.id)` where `status IN ('PRESENT','NCC','MEDICAL')` | **Yes** | **Yes** | **Counted in denominator** (not attended) |
| `UnifiedAttendanceRepository` + `StreakService` | Finalized sessions (`submitted_at IS NOT NULL`) filtered by `admission_date` and exact `allocation_id` / `(ay, branch, sem, subject_code)` batch | Matching student rows with `PRESENT`/`NCC`/`MEDICAL` | **Yes** | **Yes** | Treated per session eligibility |
| `AcademicMonitoringService` | `validSessionKeys` set | Filtered `PRESENT`/`NCC`/`MEDICAL` | Check session keys | Uses session map | — |
| `/api/staff/hod/attendance-analytics` | `COUNT(student_attendance.id)` where `date >= admission_date` | `COUNT(CASE WHEN status IN ('PRESENT','NCC','MEDICAL'))` | **No** | **No** | **Excluded** from denominator |
| `/api/staff/coordinator/academic-monitoring` | `COUNT(student_attendance.id)` where `date >= admission_date` | `COUNT(CASE WHEN status IN ('PRESENT','NCC','MEDICAL'))` | **No** | **No** | **Excluded** from denominator |
| `/api/student/academic-info` | `COUNT(DISTINCT student_attendance.id)` | `COUNT(DISTINCT CASE WHEN status IN ('PRESENT','NCC','MEDICAL'))` | **No** | **No** | **Excluded** from denominator |
| `/api/staff/faculty/attendance/full-history` | Raw `student_attendance` rows grouped by `session_id` (or `date__session__Bbatch`) | `status === 'PRESENT'` for `present_count` summary | **Yes** | Flags `is_historical` | Returns grid |

**Important Finding:** None of the existing services currently split totals cleanly into **Theory Conducted / Attended / %** and **Lab Conducted / Attended / %** side-by-side. That split can be derived cleanly by joining `faculty_subject_assignments.subject_code` → `syllabus_subjects.subject_type` (`'theory'` vs `'lab'`).

**Also note:** `full-history/route.js` line 169 counts only `record.status === 'PRESENT'` for per-session `present_count` (omitting `NCC` and `MEDICAL`), whereas percentage calculations include `'PRESENT'`, `'NCC'`, and `'MEDICAL'`.

---

## 10. Current-Semester Identification Mechanism (Part C5)

Authoritative source: **`semesters` table** via `getCurrentCalendarSession()` in `src/lib/academic-utils.js`.

- **Caching:** 5-minute process-level in-memory cache (`CACHE_TTL = 300_000 ms`), bypassed when Time Machine (`Clock.isTimeTraveling`) is enabled. Clearable via `clearCalendarSessionCache()`.
- **Resolution Priority:**
  1. `ACTIVE`: Row where `today BETWEEN start_date AND end_date` (`isCurrent: true`).
  2. `PREVIOUS`: Most recent row where `end_date < today` (`isCurrent: false`).
  3. `UPCOMING`: Nearest row where `start_date > today` (`isCurrent: false`).
  4. `null`: If no rows exist in `semesters`.
- **Multiple Active Semesters:** There is no DB unique constraint preventing overlapping `start_date`/`end_date` ranges in `semesters`; `getCurrentCalendarSession()` simply uses `.limit(1)` without an `ORDER BY`.
- **Cohort Semester Calculation:** `calculateStudentYearAndSemester(rollNo, currentAcademicYear, currentSemester, offsetYears)` derives each student's studying year and semester (`1`–`8`) from roll number entry year, admission type (lateral adds `+1`), and `academic_offset_years`.
- **Attendance Lock Check:** `isSemesterActive(semester, assignmentAcademicYear)` returns `true` only when `session.isCurrent && session.academicYear === assignmentAcademicYear && (session.semester % 2 === semester % 2)`.

---

## 11. Public API Architecture & Privacy/Security Audit (Part D & E)

### 11.1 Existing Public Routes & APIs

- **Public UI Directories:** `/`, `/admission`, `/developers`, `/events`, `/offline`, `/privacy-policy`, `/public`, `/register/staff/activate`, `/reset-password`, `/staff-registration`, `/terms`, `/verify`.
- **Public API Routes (`src/app/api/public/`):**
  - `academic-calendar/day-info/route.js`
  - `admission/**` (send-otp, verify-otp, submit, report/pdf)
  - `college-info/route.js` (returns semester start month/day only)
  - `config/route.js` (returns full `college_info` row — contains unused broken import `_collegeInfo`)
  - `heartbeat/route.js`
  - `staff-registration/**` (submit, send-otp, verify-otp, activate)
  - `student/[rollno]/route.js` (minimal QR ID-card verification payload)
  - `system/health/route.js`, `system/storage-alert/route.js`

### 11.2 Current Attendance Visibility & Privacy Assessment

| Check | Result |
| :--- | :--- |
| Public attendance endpoint exists? | **No.** Zero public routes expose attendance records or summaries. |
| Student PII exposed publicly today? | `GET /api/public/student/[rollno]` exposes **only** `rollNo`, `studentName` (uppercase), `branch`, `course`, `academicYear`, `admissionYear` for active non-dropped students. Excludes phone, email, address, DOB, Aadhaar, APAAR, parent info. |
| Rate limiting on public endpoints? | `student/[rollno]`: **Yes** (15/60s, `failClosed: true`). `staff-registration/activate`: **Yes** (5/900s, `failClosed: true`). `staff-registration/email/send-otp` & `verify-otp`: **No**. |
| Cache headers on public student lookup? | `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`, `Pragma: no-cache`, `Expires: 0`. |
| Enumeration / scraping risk? | **High** if a public Notice Board exposes a full class roster with roll numbers + names + attendance percentages without throttling. Must enforce rate limiting, restrict strictly to current active semester/year (no arbitrary historical query traversal), and exclude unnecessary PII. |
| Staff PII exposed publicly? | Not on existing public APIs; `activate` SSR page shows only `name`, `employee_id`, `role` for a valid unconsumed token. |
| Audit logging? | **Yes** — `audit_logs` records approval, account creation, activation, rejection, resend, password reset; `attendance_audit_logs` records attendance corrections. |

### 11.3 Proposed High-Level Public Notice Board Architecture (Proposal Only)

> **Proposal — Not Yet Implemented.** Based on existing Next.js App Router, service layer, and rate-limiting conventions:

```mermaid
flowchart TD
    PublicUser[Public Visitor] --> UI["/notice-board (and /notice-board/attendance)"]
    UI --> API["GET /api/public/notice-board/attendance"]
    API --> RL["checkRateLimit (failClosed: true) + Zod query validation"]
    API --> Sem["getCurrentCalendarSession() — restrict to ACTIVE/current semester"]
    API --> Svc["PublicAttendanceBoardService (read-only)"]
    Svc --> Roster["Canonical Cohort Roster (students: ACTIVE, non-DROPPED, non-archived)"]
    Svc --> Subj["faculty_subject_assignments + syllabus_subjects (subject_type: theory | lab)"]
    Svc --> Sess["attendance_sessions (submitted_at IS NOT NULL, batch_number aware)"]
    Svc --> Att["student_attendance (PRESENT/NCC/MEDICAL)"]
    Svc --> Batch["lab_batch_allocations (PUBLISHED) + lab_batch_students"]
```

**Recommended data scoping for each student row:**
- Include only: `roll_no`, `name` (if approved by privacy policy), `theory_conducted`, `theory_attended`, `theory_percentage`, `lab_conducted`, `lab_attended`, `lab_percentage`, `overall_percentage`.
- Exclude: `id`, `email`, `mobile`, `dob`, `address`, `apaar_id`, `admission_no`, individual session dates, `NCC`/`MEDICAL` breakdown, dispute reasons, and historical semesters.
- Enforce `batch_number` matching against `lab_batch_allocations` (`status = 'PUBLISHED'`) and `lab_batch_students`, mirroring `AttendanceCalculationService.calculateCohortAttendance()`.
- **Do NOT reuse** `/api/staff/hod/attendance-analytics` or `/api/student/academic-info` directly (they lack `submitted_at IS NOT NULL` filtering, batch filtering, and theory/lab separation).

---

## 12. Relevant Source-File Inventory

### Staff Registration, Approval, Auth & Email
- `src/db/schema/identity.js`
- `src/app/staff-registration/page.js`
- `src/app/api/public/staff-registration/route.js`
- `src/app/api/public/staff-registration/email/send-otp/route.js`
- `src/app/api/public/staff-registration/email/verify-otp/route.js`
- `src/app/api/public/staff-registration/activate/route.js`
- `src/app/register/staff/activate/page.js`
- `src/app/register/staff/activate/PasswordSetupClient.js`
- `src/app/api/admin/staff-requests/route.js`
- `src/app/api/admin/staff-requests/[id]/approve/route.js`
- `src/app/api/admin/staff-requests/[id]/reject/route.js`
- `src/app/api/admin/staff-requests/[id]/resend-activation/route.js`
- `src/app/api/auth/employee-login/route.js`
- `src/app/api/auth/change-password/staff/route.js`
- `src/app/api/auth/forgot-password/staff/route.js`
- `src/app/api/auth/reset-password/route.js`
- `src/services/identity/PasswordResetService.js`
- `src/services/identity/StaffRegistrationService.js` *(stale/legacy)*
- `src/lib/email.js`
- `src/lib/email-categories.js`
- `src/lib/providers/email/BrevoEmailProvider.js`
- `src/lib/providers/email/factory.js`
- `src/lib/rate-limit.js`
- `src/lib/security/passwordStrength.js`

### Attendance, Lab Batches, Semesters & Public Routes
- `src/db/schema/attendance.js`
- `src/db/schema/academic.js`
- `src/db/schema/operations.js`
- `src/lib/academic-utils.js`
- `src/lib/attendance-concurrency.js`
- `src/services/academic/AttendanceCalculationService.js`
- `src/services/academic/LabBatchAllocationService.js`
- `src/services/attendance/UnifiedAttendanceRepository.js`
- `src/app/api/staff/faculty/attendance/route.js`
- `src/app/api/staff/faculty/attendance/session/route.js`
- `src/app/api/staff/faculty/attendance/full-history/route.js`
- `src/app/api/student/attendance/analytics/route.js`
- `src/app/api/student/attendance/history/route.js`
- `src/app/api/public/student/[rollno]/route.js`
- `src/app/api/public/college-info/route.js`
- `src/app/api/public/config/route.js`
- `src/proxy.js`

---

## 13. Existing Bugs, Drift & Dependencies

| # | Severity | Issue | Exact Evidence |
| :--- | :--- | :--- | :--- |
| 1 | **High** | `employee-login` crashes (HTTP 500) for `PENDING_ACTIVATION` staff with `password_hash = NULL` because `bcrypt.compare()` runs before checking `account_status`. | `src/app/api/auth/employee-login/route.js:79-83` |
| 2 | **High** | `approve` route catches thrown errors from `sendInstitutionalEmail()`, which returns `{ success: false }` instead of throwing — falsely reporting email sent. | `src/app/api/admin/staff-requests/[id]/approve/route.js:260-285`, `src/lib/email.js:244-252` |
| 3 | **High** | Schema drift: `staffAccounts` in `src/db/schema/identity.js` omits `password_changed_at`, though `PasswordResetService.js` and `change-password/staff/route.js` update it (exists in `drizzle/0016`). | `src/db/schema/identity.js:145-166`, `src/services/identity/PasswordResetService.js:172` |
| 4 | **Medium** | `StaffRegistrationService.js` is stale and incompatible with current `staff_registration_requests` schema (`branch`/`department` removed, temp password flow, bcrypt cost 10). | `src/services/identity/StaffRegistrationService.js` |
| 5 | **Medium** | `POST /api/public/staff-registration/activate` enforces only `min(8)` server-side (no uppercase/lowercase/digit/special check). | `src/app/api/public/staff-registration/activate/route.js:10-13` |
| 6 | **Medium** | `resend-activation` does not revoke prior unused tokens in `staff_account_activation_tokens`. | `src/app/api/admin/staff-requests/[id]/resend-activation/route.js:51-57` |
| 7 | **Medium** | `staff-registration/email/send-otp` uses `Math.random()`, stores plaintext OTPs, and lacks rate limiting on both `send-otp` and `verify-otp`. | `src/app/api/public/staff-registration/email/send-otp/route.js:20-31` |
| 8 | **Medium** | `staff_registration_requests.email` has no DB `uniqueIndex` (race condition possible on concurrent requests). | `src/db/schema/identity.js:64-68` |
| 9 | **Medium** | `semesters` table has no DB constraint preventing overlapping `start_date`/`end_date`; `getCurrentCalendarSession()` uses `.limit(1)` without ordering. | `src/db/schema/academic.js:102-111`, `src/lib/academic-utils.js:126-132` |
| 10 | **Medium** | Divergent attendance calculations across 6+ files; HOD/coordinator/student-academic-info APIs omit `submitted_at IS NOT NULL` and batch filtering. | See Section 9 |
| 11 | **Low** | `full-history/route.js` counts only `'PRESENT'` (not `NCC`/`MEDICAL`) in per-session `present_count`. | `src/app/api/staff/faculty/attendance/full-history/route.js:169` |
| 12 | **Low** | `change-password/staff` does not revoke existing sessions/refresh tokens. | `src/app/api/auth/change-password/staff/route.js` |
| 13 | **Low** | `employee-login` references nonexistent `staff.must_change_password`. | `src/app/api/auth/employee-login/route.js:178` |
| 14 | **Low** | `src/app/api/public/config/route.js` has unused broken import `_collegeInfo`. | `src/app/api/public/config/route.js:3` |

---

## 14. Confirmed Facts vs Unresolved Questions

### Confirmed Facts
1. Live staff registration requires OTP email verification prior to submission.
2. Live admin approval creates `staff_accounts` (`PENDING_ACTIVATION`, `password_hash = NULL`) + role + affiliations + 48h SHA-256 activation token inside a single DB transaction.
3. No temporary password is generated or emailed by the live approval route (that only exists in the stale `StaffRegistrationService.js`).
4. Brevo HTTP API is the sole configured email provider, sending synchronously without queueing or retries.
5. `syllabus_subjects.subject_type` (`'theory' | 'lab'`) is the canonical theory/lab classifier.
6. `attendance_sessions.submitted_at IS NOT NULL` + `batch_number` (`0`/`1`/`2`) + `lab_batch_allocations` (`PUBLISHED`) define authoritative conducted sessions.
7. `semesters` table is the authoritative source of current semester.
8. Zero public endpoints currently expose student attendance.

### Unresolved Questions Requiring Product-Owner Decisions
1. **Staff Password Delivery Model:** Should the system keep the **activation link flow** (harden bugs + fix email failure reporting + add server complexity validation + revoke old tokens on resend), or switch to a **different initial password delivery mechanism**?
2. **Email Failure Policy:** When Brevo fails or is suppressed during approval, should approval remain committed with a clear UI warning + retry button, or fail?
3. **Rejection Notification:** Should `POST /api/admin/staff-requests/[id]/reject` send a rejection email to the applicant?
4. **Public Attendance Privacy Scope:** On the public Notice Board, should students be identified by **roll number + full name**, **roll number only**, or **masked name**?
5. **Public Attendance Calculation Rule:** Should the public Notice Board use the strict **session-based denominator** (`AttendanceCalculationService` style: all submitted eligible sessions including missing student rows) or the **marked-rows-only denominator**?
6. **Public Attendance Threshold / Statuses:** Should `NCC` and `MEDICAL` count as attended on the public Notice Board (matching internal policy), and should condonation/detention flags (e.g., `< 75%`) be displayed publicly?
7. **Live DB State Check:** This report did not inspect production/staging DB rows directly (no DB credentials accessed/modified). Confirming whether `staff_accounts.password_changed_at` exists in the live DB and whether any `semesters` rows overlap should be done before implementation.

---

## 15. Recommended Next Investigation Steps

1. Resolve the 7 product-owner decisions in Section 14.
2. Perform a read-only SQL check against the target environment DB to verify:
   - Actual `staff_accounts` columns (`password_changed_at`, `must_change_password`).
   - Any overlapping rows in `semesters`.
   - Any `PENDING_ACTIVATION` staff rows with `password_hash IS NULL`.
   - Any `attendance_sessions` with `submitted_at IS NULL` that still have `student_attendance` rows.
   - Any `syllabus_subjects` with contradictory `subject_type` vs name/code.
3. Draft separate, scoped implementation plans for:
   - Feature 1: Staff Onboarding & Activation Hardening
   - Feature 2: Public Notice Board & Canonical Theory/Lab Attendance Read Service
