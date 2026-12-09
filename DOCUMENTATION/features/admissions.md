# Multi-Stage Admission System Documentation

## 1. Overview & Architecture

The **KUCET Multi-Stage Admission System** manages the entire lifecycle of student onboarding at Kakatiya University College of Engineering & Technology. It provides a secure public application portal, a multi-stage verification workflow for admission staff, automated roll number generation according to institutional standards, and atomic database provisioning.

The system handles both **Regular B.Tech (TG EAPCET)** and **Lateral Entry B.Tech (TG ECET)** admissions, standardizing complex category allocations, SC sub-castes, EWS reservations, and sensitive Personally Identifiable Information (PII) encryption.

```mermaid
flowchart TD
    A[Public Applicant] -->|Submit Application Form| B[/api/public/admission/]
    B -->|Validate Zod Schema| C{Validation Passed?}
    C -->|No| D[Return 400 Bad Request]
    C -->|Yes| E[Encrypt PII & Generate Blind Hashes]
    E -->|Upload PFP & Signature| F[Stage in Storage: admission_drafts/]
    F -->|Insert Record| G[(student_admission_drafts table\nStatus: DRAFT)]
    
    G --> H[Staff Admission Portal /staff/admission/student-management]
    H -->|Review & Audit Details| I{Verification Decision}
    I -->|Reject / Request Edit| J[Update Status: DRAFT / REJECTED]
    I -->|Approve & Verify| K[Update Status: PROCESSED]
    
    K --> L[Finalize Admission Step /staff/admission/finalize]
    L -->|Validate Roll Number Format| M{rollNumber.js Checks}
    M -->|Invalid Branch / Type| N[Return 400 Mismatch Error]
    M -->|Valid Format| O[Execute DB Transaction]
    
    O --> P[Upsert into `students` & `student_personal_details`]
    O --> Q[Promote PFP & Signature via MediaPromotionService]
    O --> R[Mark Draft as FINALIZED & Purge Temp Media]
    O --> S[Send Institutional Welcome Email]
```

---

## 2. Public Application Form (`/admission`)

The public admission portal allows prospective students to submit their demographic, academic, and reservation details online without needing pre-existing authentication credentials.

### Key API Endpoint: `POST /api/public/admission`

- **Scoped Rate Limiting**: Enforces a `30/hr` IP+UA flood guard (`admission_ip`) plus a `10/hr` per-applicant key (`getTieredKey(req, 'admission', email)`) for new draft allocation and a `10/10min` per-draft key (`admission_finalize:<draftId>`) for final submission, returning `Retry-After` headers and structured `429` JSON. Local dev bypass requires explicit `ENABLE_DEV_RATE_LIMIT_BYPASS=true` in non-staging `development`.
- **Idempotency & Double-Submit Protection**: Pre-submission report allocation (`is_final_submit: false`) binds `otp_codes` to `DRAFT:<id>`; timeout retries with the same token return the existing `draftId` idempotently, and final submission (`is_final_submit: true`) updates that same row and marks the token `CONSUMED`. Frontend uses synchronous `useRef` locks (`downloadingRef`, `submittingRef`).
- **Duplicate Applicant Policy (`409 Conflict`)**: Rejects duplicate `email`, `mobile_hash`, or `aadhaar_hash` against non-`REJECTED` drafts and active student records with structured `{ code: 'DUPLICATE_APPLICATION', conflictField }` without exposing other applicants' PII.
- **Realtime Resilience**: `ADMISSION_DRAFT_CREATED` broadcasts via `RedisRealtimeProvider` skip gracefully (`[REDIS_BROADCAST_SKIPPED_OFFLINE]`) when Redis is unreachable without rolling back the committed draft.
- **Zero-Trust Validation**: Every incoming payload is validated using a comprehensive Zod schema (`admissionSchema`).
- **Data Policy Consent**: Mandatory boolean capture (`legal_consent: true`). Submissions without consent are rejected with HTTP 400.

### Input Validation & Sanitization Schema

| Field Name | Type / Format | Validation Rules & Constraints |
| :--- | :--- | :--- |
| `name` | String | Standardized uppercase, min 3 chars, letters/dots/spaces only |
| `admission_year` | String | Regex pattern `^\d{4}-\d{2,4}$` (e.g., `2025-2026`) |
| `entrance_exam` | Enum | `TG EAPCET`, `TG ECET`, `PGECET`, `Other` |
| `branch` | String | Department short code (`CSE`, `ECE`, `EEE`, `CSD`, `CIVIL`, `IT`, `MECH`) |
| `student_mobile` | String | Exactly 10 digits (digits extracted via regex `\D`) |
| `aadhaar_no` | String | Exactly 12 digits (optional/nullable) |
| `dob` | String | Date string format `YYYY-MM-DD` |
| `category` | String | Primary category (`OC`, `BC-A`, `BC-B`, `BC-C`, `BC-D`, `BC-E`, `SC`, `ST`, `EWS`) |
| `sub_caste` | String | Specific sub-caste enumeration (e.g., `SC-A`, `SC-B`, `SC-C`, `SC-D`, `Mundari`, etc.) |
| `inter_diploma_marks` | Numeric String | Float between `0` and `1000` |
| `fee_reimbursement` | Enum | `YES`, `NO`, `GOV` |
| `legal_consent` | Boolean | Must explicitly evaluate to `true` |

### Student Photograph Upload Guidance & Physical ID Card Specifications

To ensure high-quality printing of the student's physical KUCET college identity card and prevent application rejections, the admission form provides comprehensive pre-upload visual guidance:

- **Static Reference Assets (`/assets/guidance/`)**:
  - `student-photo-correct.png`: Accepted front-facing passport portrait with head and shoulders visible against a plain background.
  - `student-photo-printed-image.png`: Unacceptable photograph of an existing printed photo or ID card.
  - `student-photo-full-body.png`: Unacceptable distant full-body shot.
  - `student-photo-casual-outdoor.png`: Unacceptable casual outdoor snapshot with distracting background.
- **Pre-Upload Guidance Section**: Clearly displays the 4 reference examples in a responsive grid before the upload controls with accessible status indicators (both icons and labels).
- **Physical ID Card Notice**: Prominent alert highlighting that the photograph will be printed on the student's physical college ID card.
- **Interactive Guidance Modal**: Opened by clicking the empty upload area or the "View Photo Requirements" button; includes keyboard navigation (`Escape`, focus trap) and a direct "Choose Photo" action.
- **Client & Server Validation**:
  - Supported formats: JPEG, PNG, WebP (`image/jpeg`, `image/png`, `image/webp`).
  - Size limit: 1MB (client-side compression to WebP via HTML5 canvas, max 1200x1200).
  - Decoding validation: In-memory image decode check ensuring image is uncorrupted and meets minimum 100x100 resolution.
  - Server-side validation: Refined regex check in `POST /api/public/admission` enforcing valid base64 image data URI.

---

## 3. Draft Management, Soft Rejection & Controlled Restoration

To ensure data integrity, public submissions are not placed directly into the active student registry. Instead, they follow a state machine pattern stored in the `student_admission_drafts` table, backed by an immutable `admission_status_history` audit trail.

### Draft Lifecycle States & State Machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT : Public Form Submission
    DRAFT --> PROCESSED : Staff Review & Verification
    DRAFT --> REJECTED : Soft Rejection (Reason Required)
    REJECTED --> DRAFT : Controlled Staff/Admin Restoration
    REJECTED --> PROCESSED : Direct Restoration & Verification
    PROCESSED --> FINALIZED : Roll Number Assignment & Provisioning
    FINALIZED --> [*]
```

1. **`DRAFT`**: The initial state upon public submission. Sensitive details are encrypted, blind indices are created, and assets are saved in temporary staging storage (`admission_drafts/pfp/` and `admission_drafts/signatures/`).
2. **`REJECTED` (Soft Rejection)**: When staff rejects an application due to discrepancies (e.g. illegible certificate, memo mismatch), the record is **softly rejected** via `PUT /api/staff/admission/drafts/[id]`:
   - **Zero Physical Deletion:** The draft row remains in `student_admission_drafts` with `status = 'REJECTED'`.
   - **Proof Media Preserved:** All candidate uploaded photographs and signatures remain preserved in storage for audit compliance.
   - **Immutable History:** A status transition row is written to `admission_status_history` capturing old status, new status, rejection reason, actor staff ID, and timestamp.
   - **Student Email Notification:** Automated transactional email is dispatched explaining the rejection reason.
3. **`PROCESSED`**: The admission staff inspects physical certificates (SSC memo, Intermediate/Diploma memo, Caste certificate, Income certificate) and marks the draft verified.
4. **`FINALIZED`**: The staff member assigns an institutional roll number and finalizes admission. The record is migrated to active student tables, and temporary draft storage is cleaned up.

---

## 3.1. Candidate Re-Application & Uniqueness Rules

When an application is rejected, the applicant may need to submit a fresh application or have staff restore their record:

1. **Candidate Re-Application on `/admission`**:
   - The uniqueness checks (`email`, `mobile_hash`, `aadhaar_hash` in `src/app/api/public/admission/route.js`) explicitly exclude `status = 'REJECTED'` records (`and(eq(col, val), ne(studentAdmissionDrafts.status, 'REJECTED'))`).
   - Consequently, rejected candidates are **fully eligible to re-apply immediately** using their original email, phone number, and Aadhaar without encountering false positive duplication blocks.
2. **Staff/Admin Instant Record Restoration**:
   - Authorized staff can open the **Rejected Applications** tab in `/staff/admission/requests?tab=admissions`.
   - Clicking **Inspect / Restore** opens the audit modal with the complete **Lifecycle Status History & Audit Trail**.
   - Staff can invoke `POST /api/staff/admission/drafts/[id]/restore` with a mandatory `restoration_reason`, returning the application directly to the active `DRAFT` queue without forcing the student to re-enter data.

---

## 3.2. Canonical Admission Workspace Architecture

To prevent data drift and ensure that Admission Requests (`/staff/admission/requests?tab=admissions`) and Finalize Admissions (`/staff/admission/finalize`) operate on identical cohorts, the system establishes a canonical **Admission Workspace** concept defined in `@/lib/admission-workspace`:

$$\text{Admission Workspace} = \text{Intake Exam} + \text{Target Branch} + \text{Entry Year}$$

```mermaid
flowchart TD
    subgraph AdmissionWorkspace["Canonical Admission Workspace (Exam + Branch + Year)"]
        Filter[AdmissionWorkspaceFilter Component]
        Norm[normalizeAdmissionWorkspace & validateAdmissionWorkspace]
    end

    Filter -->|Query: DRAFT / REJECTED Status| ReqTab["Admission Requests Panel (/staff/admission/requests)"]
    Filter -->|Query: PROCESSED Status| FinPage["Finalize Admissions (/staff/admission/finalize)"]

    ReqTab -->|Audit & Verify| DB[(student_admission_drafts)]
    ReqTab -->|Status Transitions| Hist[(admission_status_history)]
    DB -->|Status: PROCESSED| FinPage
    FinPage -->|Generate Roll & Finalize| LiveDB[(students table)]

    SSE[WebSocket / SSE Realtime Broadcast] -->|Workspace-Aware Filter| ReqTab
    SSE -->|Workspace-Aware Filter| FinPage
```

### Workspace Specifications & Rules
1. **Intake Exam (`intakeExam`)**: Validated against `ADMISSION_EXAM_OPTIONS` (`TG EAPCET`, `TG ECET`).
2. **Target Branch (`targetBranch`)**: Normalized to institutional branch codes (`CSE`, `CSD`, `ECE`, `EEE`, `CIVIL`, `IT`, `MECH`) or `ALL` (`All Branches`), which aggregates records across all permitted institutional departments.
3. **Entry Year (`entryYear`)**: 4-digit academic entry year (default: `getIntakeYear()`, e.g. `2026`).
4. **URL-Addressable Navigation**: Workspaces are synchronized to URL query parameters (`?exam=TG+EAPCET&branch=ALL&year=2026` or `branch=CSE`), allowing bookmarking, deep-linking, and browser back/forward navigation without full page reloads.
5. **Realtime Isolation & Aggregation**: WebSocket/SSE broadcast events (`ADMISSION_DRAFT_CREATED`, `ADMISSION_DRAFT_UPDATED`, `ADMISSION_DRAFT_FINALIZED`) verify `matchesAdmissionWorkspace(payload, workspace)` before modifying local component queues. When `targetBranch = ALL`, events for all permitted branches matching the exam and entry year trigger queue refresh; when filtered to a specific branch, foreign branch updates are isolated.

---

## 4. Alphanumeric Roll Number Generation Engine

KUCET follows a precise institutional roll number format implemented in `src/lib/rollNumber.js`. The format distinguishes between **Regular 4-Year B.Tech** and **3-Year Lateral Entry B.Tech (TG ECET)** students.

### Roll Number Structure & Patterns

```
Regular B.Tech (10 Characters):  [YY] 567 T [BB] [SS]
Lateral Entry  (11 Characters):  [YY] 567 T [BB] [SS] L   (or [YY]567[BB][SS]L)
```

- **`YY`**: 2-digit entry year (e.g., `22` for 2022, `25` for 2025).
- **`567`**: Kakatiya University institutional code for KUCET Warangal.
- **`T`**: Technical / Engineering Stream indicator suffix.
- **`BB`**: 2-digit Department / Branch Code.
- **`SS`**: 2-character Alphanumeric Serial Number (supports batches up to 1,296 students per branch, e.g., `01`..`99`, `A1`..`Z9`).
- **`L`**: Suffix designating TG ECET Lateral Entry.

### Branch Code Mapping (`branchCodes`)

| Branch Code | Department Name | Entrance Exam Qualified | Academic Duration |
| :---: | :--- | :--- | :--- |
| `09` | Computer Science & Engineering (CSE) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |
| `30` | Computer Science & Data Science (CSD) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |
| `15` | Electronics & Communication (ECE) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |
| `12` | Electrical & Electronics (EEE) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |
| `00` | Civil Engineering (CIVIL) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |
| `18` | Information Technology (IT) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |
| `03` | Mechanical Engineering (MECH) | TG EAPCET / TG ECET | 4 Years (3 for Lateral) |

### Batch Year Calculation Rules

The system automatically calculates student cohort batches using `getBatchFromRoll(rollNo)`:
- **Regular Entry**: `batchStart = 2000 + YY`, `batchEnd = batchStart + 4`. Cohort = `2022-2026`.
- **Lateral Entry (`L`)**: `batchStart = (2000 + YY) - 1`, `batchEnd = batchStart + 4`. Lateral entry students admitted in 2023 join the 2nd year of the 2022-2026 batch.

---

## 5. SC Sub-Castes & EWS Standardization

The KUCET admission module enforces government reservation guidelines for Telangana higher education institutions.

### SC Sub-Caste Categorization
To satisfy statutory reporting standards, the system mandates recording SC sub-castes (`SC-A`, `SC-B`, `SC-C`, `SC-D`). 
- In public and clerk forms, selecting category `SC` dynamically opens sub-caste inputs.
- Validated via `z.string().trim().max(100)` and standardized before entry into `student_admission_drafts.sub_caste` and `student_personal_details.sub_caste`.

### Economically Weaker Sections (EWS) Standardization
- General category applicants eligible for EWS reservation are flagged with `category = 'EWS'`.
- The allotment category (`seat_allotted_category`) preserves the exact seat quota under which the convener allotted the seat (e.g., `REG_EWS_OPEN`, `REG_BC_B_GIRLS`).
- Fee reimbursement eligibility (`fee_reimbursement: YES | NO | GOV`) is checked against income thresholds (up to ₹2,00,000 for SC/ST and ₹1,00,000/₹2,00,000 for EWS/BC depending on state notification).

---

## 6. PII Security, Consent & Encryption Architecture

Student data privacy is enforced through field-level encryption, blind indexing, and cryptographic consent recording.

```mermaid
graph LR
    Sub[Submitted Plaintext PII] --> AES[AES-256-GCM Encryption]
    Sub --> HMAC[HMAC-SHA256 Blind Index]
    
    AES --> EncCol[(Encrypted Columns:\nstudent_mobile\nguardian_mobile\naadhaar_no)]
    HMAC --> HashCol[(Searchable Hash Columns:\nmobile_hash\naadhaar_hash)]
```

### Cryptographic Security Controls
1. **AES-256-GCM Encryption**: Sensitive fields (`student_mobile`, `guardian_mobile`, `aadhaar_no`) are encrypted prior to storage in MySQL using the system encryption key (`ENCRYPTION_KEY`). Plaintext phone numbers or Aadhaar numbers are never stored in raw text.
2. **Blind Indexing (`hashForIndex`)**: To enable database lookups for uniqueness checks without decrypting all rows, the system creates deterministic HMAC-SHA256 hashes stored in `mobile_hash` and `aadhaar_hash`.
3. **Consent Timestamping**: The exact server timestamp of legal policy agreement is saved in `data_policy_consented_at` using `getNow()`.

---

## 7. Atomic Finalization & Student Provisioning

When an admission staff member finalizes a verified draft via `POST /api/staff/admission/drafts/[id]/finalize`, the system executes an atomic transaction.

```javascript
// Source: src/app/api/staff/admission/drafts/[id]/finalize/route.js
const result = await db.transaction(async (tx) => {
  // 1. Lock draft row for update
  const draft = await tx.select().from(studentAdmissionDrafts)
    .where(eq(studentAdmissionDrafts.id, id))
    .for('update');

  // 2. Validate roll number branch & admission type consistency
  const parsed = validateRollNo(rollNo);
  if (parsed.branch !== draft.branch) throw new Error('ROLL_BRANCH_MISMATCH');

  // 3. Upsert active student records
  const studentId = await StudentService.upsertStudent(studentData, clerkId, tx);

  // 4. Promote temporary draft assets to permanent storage
  await MediaPromotionService.promoteAdmissionMedia({ studentId, pfp: draft.pfp, signature: draft.signature }, tx);

  // 5. Update draft status & purge staging assets
  await tx.update(studentAdmissionDrafts)
    .set({ status: 'FINALIZED', pfp: null, signature: null })
    .where(eq(studentAdmissionDrafts.id, id));

  return { studentId, rollNo };
});
```

### Post-Finalization Automated Actions
- **Idempotency Guard**: Protects against double-submits via `idempotency-key` HTTP headers managed by `IdempotencyService`.
- **Welcome Email Dispatch**: Asynchronously sends an institutional onboarding email with login credentials (default password set to Date of Birth `YYYY-MM-DD`).
- **Audit Logging**: Inserts an immutable log entry into audit tables (`action: 'FINALIZE_ADMISSION'`).

---

## 8. Finalize Admissions Workspace & Scoped Branch Filter

On `/staff/admission/finalize`, clerks perform final enrollment, verify physical certificates, assign institutional roll numbers, and promote student drafts into active database tables.

### Scoped Branch Selection Invariant (`allowAllBranches={false}`)

1. **Cohort-Specific Operational Requirement**:
   - Finalizing admissions requires focused batch processing by specific engineering department cohorts (e.g. `CSE`, `CSD`, `ECE`, `EEE`, `CIVIL`, `IT`, `MECH`).
   - Selecting "All Branches" during finalization causes roll-number allocation confusion and cross-branch batching errors.
2. **Targeted UI Isolation**:
   - `AdmissionWorkspaceFilter.js` accepts the prop `allowAllBranches={false}` on `/staff/admission/finalize`.
   - The dropdown strictly renders only the individual engineering branches (`CSE`, `CSD`, `ECE`, `EEE`, `CIVIL`, `IT`, `MECH`) without "All Branches".
   - It defaults gracefully to the first department cohort (`CSE`), loading eligible finalizable students immediately upon page load.
3. **Global Preservation Guarantee**:
   - "All Branches" is strictly preserved across all other admission and reporting pages:
     - Student Registry (`/staff/admission/registry`)
     - Admission Requests (`/staff/admission/requests`)
     - Admission Dashboard & Reports (`/staff/admission/dashboard`)
     - Draft Admissions Workspace (`/staff/admission/drafts`)
     - Finalized Students Directory (`/staff/admission/finalized`)
     - Super Admin and Student Console filters

---

## 9. Admission Draft Sorting Toggle (Admission Intake Only)

In `/staff/admission/requests` under the **Admission Intake** (`mode === 'DRAFT'`) tab, admission clerks can toggle the presentation order of student applications.

### Operational Requirements & Invariants
1. **Scope Restriction**: The sorting toggle is strictly rendered **ONLY** on the Admission Draft / Admission Intake tab (`/staff/admission/requests?tab=admissions`). It is explicitly forbidden and absent from:
   - Finalize Admissions (`/staff/admission/finalize`)
   - Finalized Students directory (`/staff/admission/finalized`)
   - Student Registry & other administrative tables
2. **Default State**: Latest First (`sortMode = 'latest'`). Student applications are ordered by `created_at DESC, id DESC`.
3. **Alphabetical State**: Name A to Z (`sortMode = 'name'`). Student applications are ordered alphabetically by student name (`name ASC, id ASC`) using deterministic case-insensitive collation.
4. **Universal Branch Support**: Operates consistently across `All Branches` as well as individual department cohorts (`CSE`, `CSD`, `ECE`, `EEE`, `CIVIL`, `IT`, `MECH`).
5. **Composability**: Integrates seamlessly with all workspace filters:
   - Intake Exam (`TG EAPCET`, `TG ECET`, etc.)
   - Target Branch
   - Entry Year
   - Real-time text search
6. **State Preservation**: The active sort preference (`sortMode`) is preserved across branch switches, exam filter adjustments, and manual workspace synchronizations without resetting to default.

---

## 10. Canonical Gender Enum (`MALE` / `FEMALE`) & Excel Photo Export

### Canonical Gender Enum Enforcement (Migration `0024`)
To prevent data corruption and reporting anomalies across government compliance exports (such as TG EAPCET / TG ECET quotas):
- Gender column in `students`, `student_admission_drafts`, and `archive_students` is strictly constrained to `'MALE' | 'FEMALE'`.
- All legacy lowercase or whitespace-padded inputs are normalized before persistence via `canonicalGender()` validation.
- All admission API endpoints and Zod schemas reject non-canonical gender inputs with explicit validation errors.

### Excel Export with Embedded Student Photos
The admission export engine (`/api/staff/admission/export`) supports high-fidelity spreadsheet generation:
- Resolves student profile photos from the canonical StorageProvider.
- Embeds compressed image thumbnails directly inside the Excel workbook cells alongside roll numbers, academic records, and reservation categories.
- Handles blood group normalization and eliminates 500 error scenarios during sparse record exports.

---

## 11. Canonical Area Status (`Local` / `Non-Local`) & Finalization Reliability

### Canonical Area Status Contract
Admission rules enforce strict geographical classification for state quota compliance:
- **Canonical Values**: `'Local'` and `'Non-Local'` (defined in `AREA_STATUSES` within `@/lib/college-config.js`).
- **Database Schema**: `student_personal_details.area_status` is defined as `enum('Local', 'Non-Local')`.
- **Normalization Invariant**: All input sources (public admission portal, staff draft updates, and Excel imports) route through `normalizeAreaStatus()`. Loose formats such as `"Non Local"`, `"non-local"`, `"NON-LOCAL"`, `"LOCAL"`, or padded whitespace are automatically canonicalized before hitting the database.
- **Fail-Fast Validation**: Unknown or unrecognized strings are rejected with HTTP 400 (`INVALID_AREA_STATUS`) rather than causing runtime database truncation crashes (`WARN_DATA_TRUNCATED`, MySQL 1265).

### MediaPromotionService Asset Path Normalization
During finalization, staged candidate photographs and signatures are promoted from `admission_drafts/` to permanent student storage (`students/`):
- URLs or keys containing internal routing prefixes (such as `/api/assets/view/kucet/...`) are automatically cleaned via `cleanKey()` before triggering storage operations.
- This guarantees path compatibility across both local disk storage (`/var/www/kucet-storage`) and Cloudinary without throwing path resolution errors.

### Timezone-Safe Date of Birth Invariant
All student birth dates are formatted via `toMySQLDate(val)` from `@/lib/date` to avoid UTC-midnight timezone shifts that could alter student birth dates by -1 day in non-IST or negative timezone offsets.

---

## 12. Student Photograph and Signature Upload Guidance (On-Demand Popups)

To ensure student submissions meet institutional standards for **physical KUCET identity card printing** and **examination identity verification**, the online admission form (`/admission`) integrates on-demand guidance modals.

### Core Architectural Invariants & Main Page UX
1. **Clean Main Page Invariant**: The main admission page does not permanently display large guidance galleries or permanent warning boxes. It renders only compact, symmetric cards for photograph and signature upload.
2. **On-Demand Modal Interaction**:
   - Clicking the photograph placeholder or "View Photo Requirements" opens `PhotoGuidanceModal`.
   - Clicking the signature placeholder or "View Signature Requirements" opens `SignatureGuidanceModal`.
   - Each modal operates independently with accessible focus trapping, keyboard navigation (`Escape` to close), and background scroll lock.
   - Closing either modal preserves all current form state.
3. **Physical ID Card Notice (Photograph)**:
   - *“Your uploaded photograph will be printed directly onto your official physical KUCET student ID card. Please ensure your photograph is clear, recent, sharp, and passport-style before submitting.”*
   - Displays 4 reference examples:
     - `CORRECT — Passport-Style Portrait` (`/assets/guidance/student-photo-correct.png`)
     - `INCORRECT — Printed Photo / ID Card` (`/assets/guidance/student-photo-printed-image.png`)
     - `INCORRECT — Full-Body or Distant Photo` (`/assets/guidance/student-photo-full-body.png`)
     - `INCORRECT — Casual Outdoor / Distracting Background` (`/assets/guidance/student-photo-casual-outdoor.png`)
4. **Examination Verification Notice (Signature)**:
   - *“Important: Your uploaded signature will be used to verify your identity during KUCET mid-semester and semester examinations. Please upload your own clear, complete and correctly oriented handwritten signature.”*
   - Displays 4 reference examples:
     - `✓ ACCEPTABLE — Clear signature` (`/assets/guidance/student-signature-acceptable-1.png`)
     - `✓ ACCEPTABLE — Properly framed signature` (`/assets/guidance/student-signature-acceptable-2.png`)
     - `✗ NOT ACCEPTABLE — Incorrect cropping` (`/assets/guidance/student-signature-incorrect-crop.png`)
     - `✗ NOT ACCEPTABLE — Wrong orientation` (`/assets/guidance/student-signature-incorrect-orientation.png`)
5. **Client-Side Safe Pre-Validation**:
   - `validateStudentPhotoFile(file)` and `validateStudentSignatureFile(file)` enforce non-empty files, supported mime types (`image/jpeg`, `image/png`, `image/webp`), pre-compression size bounds (<15MB), decodability via `window.Image()`, and minimum dimensions (Photo: 100x100px; Signature: 80x30px).
   - Signatures include non-destructive orientation heuristics alerting students if an image is vertically oriented (`height > width * 1.5`).
6. **Direct File Selection Integration**:
   - Selecting `Choose Photo` or `Choose Signature` from within the respective dialog triggers the underlying file picker seamlessly.

---

## 13. APAAR ID Registry Integration & Real-Time Validation

### Overview & Schema Integration (Migration `0028`)
In accordance with the Government of India's Automated Permanent Academic Account Registry (APAAR / One Nation One Student ID) initiative, the CMS integrates full APAAR tracking:
- **Database Schema**: Added `apaar_id varchar(20)` to `student_personal_details` and `student_admission_drafts`.
- **Format Constraint**: Enforces a strict 12-digit numeric identifier format (`^\d{12}$`).
- **Student Portal Submission (`/student/apaar`)**: Students can review and submit their official APAAR ID. Includes real-time client-side warning validation to prevent accidental keystroke errors or submitting invalid Aadhaar numbers as APAAR IDs.
- **Audit & Anti-Fraud Invariant**: Once committed to the registry, the student portal cannot edit or delete the APAAR ID to prevent fraudulent substitution. Any required demographic or ID correction must be routed through the KUCET Admission or Scholarship section with documentary proof.

---

## 14. Bulk Student Excel Import & Template Engine

To support batch onboarding of newly admitted cohorts from official convener allocation lists, the admission module provides automated spreadsheet ingestion (`/api/staff/admission/bulk-import`):

### 14.1 Official Bulk Import Template (`BulkImportTemplateService`)
The system dynamically generates the official KUCET Bulk Student Import Excel Workbook (`.xlsx`) via [`BulkImportTemplateService.generateWorkbook()`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/services/admission/BulkImportTemplateService.js):
- **Header Row Styling**: Kakatiya Navy (`#0B3578`) background with bold white typography, center alignment, and automated column width adjustment.
- **Dedicated Blood Group Column**: Includes a dedicated `Blood Group` column directly within the template, ensuring medical blood groups are captured during initial cohort ingestion.
- **Canonical 25-Column Roster**:
  1. `Roll Number` (`roll_no`)
  2. `Candidate Name` (`name`)
  3. `Gender` (`gender`)
  4. `Date of Birth` (`date_of_birth`)
  5. `Father Name` (`father_name`)
  6. `Category` (`category`)
  7. `Permanent Address` (`permanent_address`)
  8. `Contact Address` (`contact_address`)
  9. `Mobile` (`mobile`)
  10. `Email` (`email`)
  11. `Blood Group` (`blood_group`)
  12. `Mother Name` (`mother_name`)
  13. `Aadhaar No` (`aadhaar_no`)
  14. `Nationality` (`nationality`)
  15. `Religion` (`religion`)
  16. `Sub Caste` (`sub_caste`)
  17. `Area Status` (`area_status`)
  18. `Place of Birth` (`place_of_birth`)
  19. `Father Occupation` (`father_occupation`)
  20. `Annual Income` (`annual_income`)
  21. `Identification Marks` (`identification_marks`)
  22. `Medium of Instruction` (`medium_of_instruction`)
  23. `Ranks` (`ranks`)
  24. `Qualifying Exam` (`qualifying_exam`)
  25. `Previous College` (`previous_college`)

### 14.2 Robust Header Alias Normalization
[`buildHeaderMapping()`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/staff/admission/bulk-import/route.js) strips whitespace, symbols, and case variations, mapping diverse external column headers (e.g. `hall_ticket_no`, `ht_no`, `caste_category`, `bloodgroup`, `bg`, `dob`, `uid`) to the canonical database schema targets.

---

## 15. KUCET Admission Bridge Extension Integration

For transferring admitted student records from KUCET CMS into the Kakatiya University online registration portal (`https://kuonline.co.in/BTechsql/Btechreg.aspx`), admission staff utilize the **KUCET Admission Bridge Chrome Extension** (`./extension`):
- **Primary Details Autofill**: Automates demographic, residential, and identity field population.
- **5-Tier Lower-Boundary Income Mapping**: Strictly translates CMS income brackets to KU Online portal codes (`50000`, `100001`, `250001`, `500001`, `800001`).
- **Image Optimization**: Transcodes WebP photos and signatures into baseline JPEGs guaranteed to be under the 190 KiB ceiling (target 100–150 KiB).
- **Mandatory Exclusions**: In strict compliance with institutional policy, Email ID, Common Education, Fee Details, and Documentation upload sections are explicitly excluded from automated filling and remain subject to manual staff verification.

---

## 16. Official Admission Form Export (PDF & DOCX), Dynamic QR & Public Report Gate

*(Added in commits `a573f8ac`, `86686c21`, `bda9b444` — December 6–9, 2026)*

### 16.1 Dynamic Online Admission QR Utility (`src/lib/admission-qr.js`)
Generates environment-aware QR codes pointing directly to `/admission`:
- **`getAdmissionFormUrl(explicitBaseUrl)`**: Resolves the canonical public `/admission` URL using runtime `process.env['NEXT_PUBLIC_BASE_URL']`, `APP_URL`, `NEXT_PUBLIC_APP_URL`, or `getPublicBaseUrl()`, normalizing protocol (`http://` for `localhost`, `https://` otherwise) and stripping trailing slashes.
- **`generateAdmissionQrDataUrl(explicitBaseUrl)`**: Produces a `360px` PNG Data URL (`errorCorrectionLevel: 'M'`, `margin: 1`) for React-PDF embedding.
- **`generateAdmissionQrBuffer(explicitBaseUrl)`**: Produces a PNG `Buffer` for OpenXML `.docx` embedding.

### 16.2 PDF & DOCX Form Templates
- **PDF Template ([`AdmissionFormPDF.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/pdf/templates/AdmissionFormPDF.js))**:
  - Accepts `{ data, logoUrl, qrCodeUrl, admissionUrl }`.
  - Engineered to render on **strictly 1 A4 page** (`paddingTop: 18`, `paddingBottom: 12`, `minHeight: 13.5` wrapping address rows, `56x56` QR code) even with long realistic names, parent names, and 4-line addresses.
  - Prioritizes **black-and-white grayscale printing** (`#000000` high-contrast typography and `0.9pt` `#000000` borders on `#ffffff` background, zero ink-heavy fills) while remaining crisp in color.
  - Renders `data.signature` inside the bottom divider slot of the top-right photo box (`photoSignatureDivider`) and embeds the dynamic QR code in `footerQrCenter` with a `VectorQrFallback` SVG `<Path>` renderer if `qrCodeUrl` is omitted.
  - Consumed by `GET /api/staff/admission/admission-form/pdf` and `POST /api/public/admission/report/pdf`.
- **DOCX Generator ([`admission-form-docx.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/lib/admission-form-docx.js))**:
  - Converted to `async function generateAdmissionFormDocx(data = {}, options = {})` returning `Promise<Buffer>`.
  - Reuses shared `getInstitutionalLogoBuffer()` from `@/lib/institutional-logo`, embeds `word/media/image2.png` (`rIdQr`) in the footer, and adds `word/settings.xml` (`compatibilityMode="15"`, `dontUseHTMLParagraphAutoSpacing`) plus a 1pt trailing paragraph (`w:line="20"`) for single-page A4 Word/LibreOffice/Google Docs fidelity.
- **Staff Entry Points**: `AdmissionFormDownloadModal` is wired into [`AdmissionDashboardClient.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/staff/admission/dashboard/AdmissionDashboardClient.js), [`StaffStudentManagement.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/components/staff/StaffStudentManagement.js), and [`ViewEditStudent.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/components/staff/student-management/ViewEditStudent.js).

### 16.3 Public Admission Report PDF & Pre-Submission Gate (`POST /api/public/admission/report/pdf`)
- **Pre-Submission Gate & Application Reference ID (`APP-<id>`) ([`src/app/admission/page.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/admission/page.js))**:
  - In Review Mode, clicking **Download Report** (`handleDownloadReport()`) atomically allocates and persists the `student_admission_drafts` row via `POST /api/public/admission` (`is_final_submit: false`, binding `otp_codes` to `DRAFT:<id>`) if `submittedDraftId` is not yet set, then generates the pre-submission PDF via `POST /api/public/admission/report/pdf` with `No.: APP-<id>` in the header.
  - `handleDownloadReport()` verifies `Content-Type` includes `application/pdf`, `blob.size >= 5`, and `%PDF-` magic bytes before triggering the download (using `window.open` fallback on iOS Safari) and setting `hasDownloadedReport = true`. Failed or empty PDF responses leave **Confirm & Submit Application** disabled.
  - Clicking **Confirm & Submit Application** (`handleFinalSubmit()`) updates the same `student_admission_drafts` row (`draftId`, `is_final_submit: true`), locks the verification token (`CONSUMED`), and displays the identical `APP-<id>` on the confirmation screen.
  - Staff downloads (`GET /api/staff/admission/admission-form/pdf` and `docx`) resolve `APP-<id>` from `draft_id` or via linked `student_admission_drafts.roll_no` fallback when `students.admission_no` is empty.
  - Returning to **Edit Information** resets `hasDownloadedReport` to `false`.
  - Covered by Playwright E2E in `tests/admission.spec.js` (verifying disabled-before-download, actual browser PDF download, enabled-after-download, `APP-101` confirmation, and failed-PDF disabled guard).
- **API Endpoint ([`src/app/api/public/admission/report/pdf/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/public/admission/report/pdf/route.js))**:
  - Public unauthenticated `POST` endpoint rate-limited to `20` requests/hour via `checkRateLimit(getTieredKey(req, 'admission-report-pdf'), 20, 3600)`.
  - Enforces `4 MB` max payload (`413`), Zod schema (`admissionReportSchema`), `1.5 MB` decoded image cap, `4096x4096` / `16M` pixel bounds via `sharp`, and mandatory JPEG/PNG re-encoding before rendering `AdmissionFormPDF`.
- **Localhost Dev-OTP Fallback ([`src/app/api/public/admission/email/send-otp/route.js`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/app/api/public/admission/email/send-otp/route.js))**: Restricted strictly to `NODE_ENV === 'development'`, `NEXT_PUBLIC_WORKING_ENV !== 'staging'`, and direct `host` header matching `localhost`/`127.0.0.1`/`::1` (never trusts `x-forwarded-host`).

### 16.4 Photo & Signature Guidance Layout
Both shared components ([`StudentPhotoGuidance.jsx`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/components/admission/StudentPhotoGuidance.jsx) and [`StudentSignatureGuidance.jsx`](file:///run/media/admino/New%20Volume/User/Desktop/CMS/src/components/admission/StudentSignatureGuidance.jsx)) render **Visual Reference Examples at the top** and the **Warning Notice + Accepted/Rejected Checklist below**, preserving all existing wording and validation rules across all consumers (`src/app/admission/page.js`, `src/components/student/UploadWarningModal.jsx`, and `src/app/student/settings/edit-profile/page.js`).

---

## 17. Cross-References

- Database Schemas: [schema.md](../database/schema.md)
- Student ID Card Generation: [id-card-generation.md](./id-card-generation.md)
- Storage Lifecycle & Media Promotion: [requests.md](./requests.md)
- Institutional Certificates: [certificates.md](./certificates.md)
- Identity & User Management: [authentication.md](../authentication/authentication.md)
- Admission Bridge Architecture: [kucet-admission-bridge-phase-2-primary-details.md](./kucet-admission-bridge-phase-2-primary-details.md)

