# KUCET CMS — Admission Form Download Discovery Report

**Phase:** 1 — Repository and Architecture Discovery  
**Status:** Complete (no application files modified during discovery)

---

## 1. Relevant Source Files and Routes

### Pages & UI Components
| Purpose | File Path |
| :--- | :--- |
| Public student admission form (submit + download report) | `src/app/admission/page.js` |
| Staff Admission Dashboard | `src/app/staff/admission/dashboard/page.js`, `AdmissionDashboardClient.js` |
| Admission Requests Center (hosts Admission Draft tab) | `src/app/staff/admission/requests/page.js` |
| Admission Draft panel (`mode="DRAFT"` and `mode="REJECTED"`) | `src/components/staff/requests/AdmissionRequestsPanel.js` |
| Shared Admission Workspace Filter (exam, branch, year) | `src/components/staff/requests/AdmissionWorkspaceFilter.js` |
| Admission Finalize page (`status='PROCESSED'` queue) | `src/app/staff/admission/finalize/page.js` |
| Draft/Finalize detail & edit modal | `src/components/ui/edit-modals/AdmissionModal.js` |
| Official Admission Form Download Modal (dashboard/student mgmt) | `src/components/staff/admission/AdmissionFormDownloadModal.js` |
| Bulk Finalize Preview Modal | `src/components/staff/admission/FinalizeAllPreviewModal.js` |

### API Routes
| Purpose | File Path |
| :--- | :--- |
| Student post-submission PDF report (canonical reference) | `src/app/api/public/admission/report/pdf/route.js` |
| Existing staff single PDF (blank/roll_no/draft_id) | `src/app/api/staff/admission/admission-form/pdf/route.js` |
| Existing staff single DOCX | `src/app/api/staff/admission/admission-form/docx/route.js` |
| List admission drafts (filtered by workspace & status) | `src/app/api/staff/admission/drafts/route.js` |
| Get/Update/Reject single draft | `src/app/api/staff/admission/drafts/[id]/route.js` |
| Finalize single verified draft | `src/app/api/staff/admission/drafts/[id]/finalize/route.js` |
| Bulk finalize verified drafts | `src/app/api/staff/admission/drafts/bulk-finalize/route.js` |
| Bulk ID card ZIP download (reference pattern) | `src/app/api/staff/admission/id-cards/bulk/download/[jobId]/route.js` |
| Bulk internship ZIP download (reference pattern) | `src/app/api/staff/internship/bulk-download/route.js` |

### Core Services, Schemas & Libraries
| Purpose | File Path |
| :--- | :--- |
| Canonical Admission Form PDF template | `src/pdf/templates/AdmissionFormPDF.js` |
| Institutional logo loader (allowlisted `public/assets/`) | `src/lib/institutional-logo.js` |
| Admission portal QR generator | `src/lib/admission-qr.js` |
| Admission draft finalization service | `src/services/admission/AdmissionDraftFinalizeService.js` |
| Student profile service | `src/services/identity/StudentService.js` |
| Database schema (`studentAdmissionDrafts`, `studentImages`, `studentSignatures`) | `src/db/schema/registry.js` |
| Workspace filter/validation/condition helper | `src/lib/admission-workspace.js` |
| Role/Permission definitions (RBAC) | `src/lib/rbac.js` |
| Auth & API wrapper (`getAuthUser`, `wrapHandler`, `logAudit`) | `src/lib/api-utils.js` |
| Field encryption/decryption (`student_mobile`, `guardian_mobile`, `aadhaar_no`) | `src/lib/encryption.js` |
| Address composition helpers | `src/lib/address-utils.js` |
| College/branch config (`COLLEGE_CONFIG.branches`) | `src/lib/college-config.js` |
| Roll number validation | `src/lib/rollNumber.js` |

---

## 2. Existing PDF-Generation Architecture

The canonical student-facing admission form PDF is generated in `src/app/api/public/admission/report/pdf/route.js`:
1. Renders `AdmissionFormPDF` (`src/pdf/templates/AdmissionFormPDF.js`) using `@react-pdf/renderer`'s `renderToBuffer()`.
2. Embeds institutional branding via `getInstitutionalLogoDataUrl()` (`public/assets/ku-college-logo.png`, fallback `ku-logo.png`, cached in memory).
3. Embeds a scannable portal QR code via `generateAdmissionQrDataUrl()`.
4. Normalizes student photo to JPEG data URI and signature to PNG data URI using `sharp` (with dimension/pixel bounds).
5. Formats dates via `formatDate()`, addresses from structured columns, and Aadhaar spacing (`XXXX XXXX XXXX`).
6. Returns `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="..."`, and `Cache-Control: no-cache, no-store, must-revalidate`.

### Gaps Found in Existing Staff PDF Route (`src/app/api/staff/admission/admission-form/pdf/route.js`)
- Overly broad role list: includes `'staff'` (grants access to non-admission staff!).
- Does not decrypt `student_mobile`, `guardian_mobile`, or `aadhaar_no` for draft records.
- Omits `present_address`, `permanent_address`, `identification_mark_1/2`, `fee_reimbursement`, and `signature` for draft records.
- Reads `profile.student?.photo` instead of `profile.student?.pfp` (bug: finalized student photos are dropped).
- Does not enforce workflow status isolation (`DRAFT` vs `PROCESSED` vs `FINALIZED`).
- Uses `inline` instead of `attachment` disposition for download workflows.

Our new `AdmissionFormDownloadService` will **reuse** `AdmissionFormPDF`, `getInstitutionalLogoDataUrl`, `generateAdmissionQrDataUrl`, and `renderToBuffer` directly without creating a second PDF template or modifying the public student route.

---

## 3. Admission Draft and Admission Finalize Data Flows

The canonical status enum on `student_admission_drafts` (`src/db/schema/registry.js`) is:
`['DRAFT', 'PROCESSED', 'FINALIZED', 'REJECTED']`

1. **Admission Draft (`/staff/admission/requests?tab=admissions`)**:
   - Displays rows from `student_admission_drafts` with `status = 'DRAFT'`.
   - Supports workspace filtering by `branch` (including `ALL`), `entrance_exam` (`TG EAPCET` / `TG ECET`), and `entry_year` (prefix match on `admission_year`).
   - Supports instant client-side search (`name`, `id`, `roll_no`, `exam_rank`, `email`) and sort toggle (`latest` / `name`).
   - **No pagination** currently; API returns all matching rows.
   - Photos (`pfp`) and signatures (`signature`) live on `student_admission_drafts` as data URIs or relative storage keys.
2. **Admission Finalize (`/staff/admission/finalize`)**:
   - Staff verifies a `DRAFT` in Requests Center, moving it to `status = 'PROCESSED'`.
   - `/staff/admission/finalize` displays rows from `student_admission_drafts` with `status = 'PROCESSED'`.
   - Requires a specific branch (disallows `ALL` in current UI, though our export API can safely support branch-specific exports).
   - When a draft is finalized (`POST /api/staff/admission/drafts/[id]/finalize`), `AdmissionDraftFinalizeService` runs a DB transaction:
     - Calls `StudentService.upsertStudent()` to create the student in `students` + `student_personal_details` + `student_academic_background` + `student_images` + `student_signatures`.
     - Updates `student_admission_drafts` to `status = 'FINALIZED'` and clears `pfp` and `signature` to `null`.
     - Note: `student_admission_drafts.roll_no` is **not** populated on finalization; drafts are identified by their `id` (application number `APP-<id>`) and `email`.

### Workflow Discriminator Mapping
| UI Workflow | Query/Body Value | Allowed DB `student_admission_drafts.status` |
| :--- | :--- | :--- |
| Admission Draft | `'draft'` | `'DRAFT'` |
| Admission Finalize | `'finalize'` | `'PROCESSED'` |

Strict isolation: A `PROCESSED` or `FINALIZED` record requested via `workflow='draft'` is rejected as ineligible; a `DRAFT` or `FINALIZED` record requested via `workflow='finalize'` is rejected as ineligible.

---

## 4. Current Staff Permission Model

- The system uses `role = 'admission'` (no legacy `clerk` role exists in `src/lib/rbac.js`).
- `getAuthUser('admission')` (`src/lib/api-utils.js`) validates JWT cookies/headers and permits `'admission'` and `'admin'`.
- `src/lib/rbac.js` grants `PERMISSIONS.REPORT_EXPORT` to `admin`, `super_admin`, `principal`, `hod`, `admission`, and `scholarship`.
- **Authorization policy for Admission Form Downloads:**
  - Allowed roles: `['admission', 'admin', 'super_admin', 'principal']` (explicitly matching the admission workflow owners and institutional leadership).
  - Denied roles: `staff` (generic), `faculty`, `hod`, `scholarship`, `student`, `internship_coordinator`, and unauthenticated callers.
  - Note: Admission staff in this CMS are institution-wide (not scoped to a single branch); they manage all branches via the workspace filter.

---

## 5. Student Identification and Branch Relationships

- **Draft & Finalize Queue Identifiers**:
  - Primary key: `student_admission_drafts.id` (canonical application reference rendered as `APP-<id>`).
  - `student_admission_drafts.roll_no` is nullable and usually empty until finalization (may exist for pre-assigned/imported drafts).
  - Custom list parsing must therefore match by:
    - Numeric draft ID or `APP-<id>` prefix (case-insensitive)
    - Normalized `roll_no` (uppercase, trimmed) if present on the record
- **Branch Identifiers**:
  - Stored as canonical uppercase branch name in `student_admission_drafts.branch` (e.g., `CSE`, `ECE`, `EEE`, `IT`, `CSD`, `CIVIL`, `MECH`), validated against `COLLEGE_CONFIG.branches`.

---

## 6. Recommended Implementation Architecture

### Backend Service: `src/services/admission/AdmissionFormDownloadService.js`
- `authorizeStaff(user)`: Strictly checks `['admission', 'admin', 'super_admin', 'principal']`.
- `validateWorkflow(workflow)`: Maps `'draft'` → `'DRAFT'` and `'finalize'` → `'PROCESSED'`.
- `parseCustomIdentifiers(rawInput)`: Splits newline/comma-separated input, trims, ignores blanks, normalizes uppercase, extracts numeric ID from `APP-<id>` or digits, detects duplicates.
- `resolveImageToDataUri(value, format)`: Handles `data:` URIs, local storage keys, buffers, and gracefully returns `null` if missing/corrupt/unreadable (never fails PDF generation for a missing photo). Uses `sharp` with size & pixel limits.
- `mapDraftToFormData(draft)`: Decrypts `student_mobile`, `guardian_mobile`, `aadhaar_no`, builds present/permanent addresses, normalizes photo/signature, formats DOB & Aadhaar, and produces the exact shape consumed by `AdmissionFormPDF`.
- `generateIndividualPdf(draft)`: Reuses `AdmissionFormPDF`, `getInstitutionalLogoDataUrl()`, `generateAdmissionQrDataUrl()`, and `renderToBuffer()`.
- `buildSafePdfFilename(draft, usedNames)`: Uses `roll_no` (when present) or `APP-<id>`, sanitized to `[A-Za-z0-9_-]`, guaranteed unique within a ZIP.
- `generateBulkZip({ workflow, mode, branch, entranceExam, entryYear, ids, identifiers, user })`:
  - `mode = 'branch'`: queries all eligible records for branch (and optional exam/year filters) with strict status match.
  - `mode = 'selected'`: revalidates every submitted draft ID against workflow status (and branch if provided).
  - `mode = 'custom'`: matches normalized identifiers (`APP-<id>`, numeric `id`, or `roll_no`), separates valid, duplicate, not-found, wrong-workflow, and wrong-branch entries.
  - Enforces `MAX_BULK_EXPORT_SIZE = 100` to protect memory and event-loop responsiveness.
  - Packages generated PDFs using **`pizzip`** (already a direct dependency in `package.json`, unlike `archiver` which is only transitive/undeclared).
  - Includes `EXPORT_SUMMARY.txt` in the ZIP only when there are skipped/failed/duplicate items (or always as a concise operational manifest containing counts and non-sensitive identifier lists — no PII).
  - Returns `{ buffer, filename, summary }` and never returns an empty ZIP (throws 404/422 if 0 PDFs could be generated).

### API Endpoints
1. `GET /api/staff/admission/forms/[id]/download?workflow=draft|finalize`
   - Downloads a single student's admission form PDF (`attachment`).
2. `POST /api/staff/admission/forms/bulk-download`
   - Accepts Zod-validated JSON `{ workflow, mode: 'branch'|'selected'|'custom', branch?, entranceExam?, entryYear?, ids?, identifiers? }`.
   - Returns ZIP archive (`application/zip`, `Content-Disposition: attachment`, `Cache-Control: private, no-store`) plus `X-Export-Summary` header (base64/JSON safe counts) so the UI can display partial-failure feedback immediately.
3. `POST /api/staff/admission/forms/validate-identifiers`
   - Pre-validates a custom student list against the requested workflow (and optional branch) without generating PDFs yet, returning `{ total, uniqueCount, duplicates, validCount, notFound, wrongWorkflow, wrongBranch, validRecords }` for the UI summary before/during download.

### UI Integration
Create one shared, compact reusable component:
`src/components/staff/admission/AdmissionFormExportToolbar.js`
Integrate it into:
- `src/components/staff/requests/AdmissionRequestsPanel.js` (when `mode === 'DRAFT'`)
- `src/app/staff/admission/finalize/page.js` (verified `PROCESSED` queue)

Plus individual **Download Form** button per row and checkbox selection with clear "Select All Visible (N)" / "Clear" / "Download Selected Forms (N)" actions.

---

## 7. Potential Security and Performance Risks

1. **Memory Usage on Large ZIPs**: Rendering `@react-pdf/renderer` PDFs in memory is CPU/RAM intensive. Mitigation: cap bulk export at `100` records, render sequentially (or low concurrency = 2), use `DEFLATE` compression, and avoid retaining unnecessary buffers.
2. **Unauthorized Access to Confidential PII**: Admission forms contain Aadhaar numbers, addresses, phone numbers, and photos. Mitigation: strict server-side role allowlist, `Cache-Control: private, no-cache, no-store, must-revalidate`, `logAudit` on downloads, no sensitive data in URLs or logs.
3. **ZIP Path Traversal / Duplicate Entries**: Mitigation: strip all slashes/dots/unsafe characters via allowlist regex `[A-Za-z0-9_-]`, deduplicate entry names before calling `zip.file()`.
4. **Partial Failure Ambiguity**: Mitigation: never silently omit failed/ineligible records; return operational summary in both `X-Export-Summary` header and `EXPORT_SUMMARY.txt` manifest inside the ZIP, and fail cleanly if 0 PDFs succeed.
5. **Cross-Workflow Leakage**: Mitigation: always enforce `eq(studentAdmissionDrafts.status, expectedStatus)` in SQL and revalidate every selected/custom ID.

---

## 8. Database Migration Assessment

**Database Migration Required: NO.**  
All required tables (`student_admission_drafts`, `student_images`, `student_signatures`, `audit_logs`), columns, and statuses (`DRAFT`, `PROCESSED`, `FINALIZED`, `REJECTED`) already exist in the current Drizzle schema (`src/db/schema/registry.js`).
