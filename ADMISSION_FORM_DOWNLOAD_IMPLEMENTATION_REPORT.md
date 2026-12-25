# KUCET CMS — Admission Form Download Implementation Report

**Status:** Complete (Individual + Bulk ZIP downloads for Admission Draft & Admission Finalize)  
**Database Migration Required:** None  
**New Dependencies Added:** None (reuses existing `pizzip`, `@react-pdf/renderer`, `sharp`, `zod`, `lucide-react`)

---

## 1. Summary of Changes

Implemented secure individual PDF and bulk ZIP admission-form downloads for authorized Admission Staff in both:
1. **Admission Draft** (`/staff/admission/requests?tab=admissions`, DB status `DRAFT`)
2. **Admission Finalize** (`/staff/admission/finalize`, DB status `PROCESSED`)

All downloads reuse the exact canonical `AdmissionFormPDF` template (`src/pdf/templates/AdmissionFormPDF.js`), `getInstitutionalLogoDataUrl()`, `generateAdmissionQrDataUrl()`, and `@react-pdf/renderer`'s `renderToBuffer()`. The public student-facing route (`src/app/api/public/admission/report/pdf/route.js`) and admission submission/finalization flows remain completely unchanged.

---

## 2. Modified and Created Files

### Created
- `ADMISSION_FORM_DOWNLOAD_DISCOVERY_REPORT.md` — Phase 1 architecture and security discovery report.
- `src/services/admission/AdmissionFormDownloadService.js` — Shared backend service for authorization, workflow validation, image normalization, PDF generation, identifier parsing, manifest generation, and ZIP packaging.
- `src/app/api/staff/admission/forms/[id]/download/route.js` — Protected `GET` endpoint for individual PDF downloads.
- `src/app/api/staff/admission/forms/bulk-download/route.js` — Protected `POST` endpoint for branch, selected-ID, and custom-list ZIP downloads.
- `src/app/api/staff/admission/forms/validate-identifiers/route.js` — Protected `POST` endpoint to pre-validate custom student lists and show counts/issues before download.
- `src/components/staff/admission/AdmissionFormExportToolbar.js` — Shared UI toolbar, Custom List modal, and `downloadIndividualAdmissionForm()` helper.
- `tests/unit/api/staff/admission-form-download.test.js` — 15 unit & security tests covering helpers, auth, workflow isolation, partial failures, ZIP integrity, and identifier validation.
- `ADMISSION_FORM_DOWNLOAD_IMPLEMENTATION_REPORT.md` — This report.

### Modified
- `src/components/staff/requests/AdmissionRequestsPanel.js` — Integrated export toolbar, checkbox selection, Select All Visible, and per-row Download PDF button (only when `mode === 'DRAFT'`).
- `src/app/staff/admission/finalize/page.js` — Integrated export toolbar, checkbox selection, Select All Visible, and per-row Download PDF button on both desktop table and mobile cards.

---

## 3. API Endpoint Details

### `GET /api/staff/admission/forms/[id]/download?workflow=draft|finalize`
- **Auth:** Strict role allowlist (`admission`, `admin`, `super_admin`, `principal`).
- **Behavior:** Fetches record from `student_admission_drafts`, enforces `status === 'DRAFT'` (for `draft`) or `status === 'PROCESSED'` (for `finalize`), decrypts sensitive fields, normalizes photo/signature, generates PDF, logs audit event (`DOWNLOAD_ADMISSION_FORM_PDF`), and returns `application/pdf` with `Content-Disposition: attachment; filename="<SAFE_ID>_Admission_Form.pdf"` and `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`.
- **Errors:** `401` unauthenticated, `403` unauthorized role or wrong branch, `404` not found, `409` wrong workflow status.

### `POST /api/staff/admission/forms/bulk-download`
- **Auth:** Same strict role allowlist + rate limit (`checkRateLimit`, 15 requests / 10 min per tiered key).
- **Body (Zod validated):**
  - `workflow`: `'draft' | 'finalize'`
  - `mode`: `'branch' | 'selected' | 'custom'`
  - `branch`: optional branch name/code or `'ALL'`
  - `entranceExam`: optional `'TG EAPCET' | 'TG ECET'`
  - `entryYear`: optional integer `2000–2100`
  - `ids`: optional array of draft IDs (`mode='selected'`)
  - `identifiers`: optional newline/comma-separated string or array (`mode='custom'`)
- **Response:** `application/zip` with `Content-Disposition: attachment`, `Cache-Control: private, no-store`, and base64-encoded JSON counts in `X-Export-Summary`. Logs `BULK_DOWNLOAD_ADMISSION_FORMS_ZIP` audit event.
- **Errors:** `400` validation error or exceeds `MAX_BULK_EXPORT_SIZE` (100), `401`, `403`, `404` no eligible records (never returns an empty ZIP), `429` rate limited, `500` if zero PDFs could be generated.

### `POST /api/staff/admission/forms/validate-identifiers`
- **Auth:** Same strict role allowlist.
- **Body:** `{ workflow, identifiers }`
- **Response:** `{ totalProvided, uniqueCount, validCount, duplicates, notFound, wrongWorkflow, wrongBranch, validIdentifiers }`

---

## 4. Authorization Decisions

- Allowed roles: `['admission', 'admin', 'super_admin', 'principal']`.
- Denied roles: generic `staff`, `faculty`, `hod`, `scholarship`, `student`, legacy `clerk`, and unauthenticated callers.
- No legacy `clerk` role or route was reintroduced.

---

## 5. PDF & ZIP Generation Approach

- **PDF:** Reuses `src/pdf/templates/AdmissionFormPDF.js`, `getInstitutionalLogoDataUrl()`, `generateAdmissionQrDataUrl()`, and `@react-pdf/renderer`'s `renderToBuffer()`. Static logo & QR data URLs are computed once per bulk batch and shared across all PDFs in that export.
- **Photos & Signatures:** Supports `data:` URIs, Buffers, HTTP URLs, and relative storage keys resolved via `getStorageProvider()`. Verified and normalized with `sharp` (JPEG for photos, PNG for signatures, dimension/pixel limits). Missing or unreadable images gracefully resolve to `null` so PDF generation never fails solely due to a missing photo.
- **Field Parity:** Decrypts `student_mobile`, `guardian_mobile`, and `aadhaar_no`, formats Aadhaar digits, formats DOB via `formatDate()`, and builds permanent/present addresses with `getPermanentAddressFromDetails()` / `getContactAddressFromDetails()`.
- **ZIP:** Uses `PizZip` (already a direct dependency in `package.json`) with `DEFLATE` compression (level 6). All entry filenames are sanitized to `[A-Za-z0-9_-]` and deduplicated to prevent path traversal or collisions.

---

## 6. Draft & Finalize Workflow Isolation

| Workflow | DB Table | Required `status` |
| :--- | :--- | :--- |
| Admission Draft (`draft`) | `student_admission_drafts` | `DRAFT` |
| Admission Finalize (`finalize`) | `student_admission_drafts` | `PROCESSED` |

- Draft downloads never modify, verify, finalize, or reject any record.
- Finalize downloads strictly return `PROCESSED` records awaiting roll-number locking and never leak `DRAFT` or `FINALIZED` records.

---

## 7. Error Handling & Partial Failures

- If individual identifiers are not found, belong to another workflow, are duplicates (including alias duplicates such as `APP-301` + `301`), or fail PDF rendering:
  - Valid PDFs are still generated and packaged into the ZIP.
  - `EXPORT_SUMMARY.txt` (operational counts and non-sensitive identifiers only; no PII) is included inside the ZIP.
  - `X-Export-Summary` header returns counts so the frontend displays a clear warning toast.
- If zero eligible records exist or zero PDFs succeed, the server returns an explicit JSON error instead of an empty ZIP.

---

## 8. Verification Results

### Unit & Regression Tests (Vitest)
Command:
```bash
npx vitest run tests/unit/api/staff/admission-form-download.test.js tests/unit/pdf/student-admission-report-pdf.test.js tests/unit/pdf/admission-form-render.test.js tests/unit/pdf/admission-reference-id.test.js tests/unit/admission-workspace.test.js tests/unit/api/staff/admission-finalize-all.test.js tests/unit/api/staff/admission-draft-sorting.test.js tests/unit/api/staff/admission-soft-rejection-and-history.test.js
```
- **7 existing regression files passed (72/72 tests)** including `student-admission-report-pdf.test.js`, `admission-form-render.test.js`, `admission-reference-id.test.js`, `admission-workspace.test.js`, `admission-finalize-all.test.js`, `admission-draft-sorting.test.js`, and `admission-soft-rejection-and-history.test.js`.
- **New test file (`tests/unit/api/staff/admission-form-download.test.js`)**: Initially caught an alias-duplicate edge case (`APP-301` vs `301`). After updating `resolveCustomIdentifiers()`, re-run passed **15/15 tests** (exit code `0`).

### ESLint
- Initial run reported 2 `react-hooks/set-state-in-effect` errors in `finalize/page.js` and `AdmissionRequestsPanel.js` (0 errors in all new files). Fixed by clearing `selectedIds` inside `handleWorkspaceChange` instead of inside a `useEffect`. Re-run status reported in final summary.

---

## 9. Manual Staging Verification Checklist

- [ ] Sign in as an authorized Admission Staff user (`role = 'admission'`).
- [ ] Open **Admission Draft** (`/staff/admission/requests?tab=admissions`):
  - [ ] Download one individual student PDF; verify layout, photo, signature, and decrypted contact/Aadhaar fields match the student's PDF.
  - [ ] Select multiple rows and click **Download Selected Forms (N)**; confirm ZIP contains only selected PDFs.
  - [ ] Click **Download Branch Forms**; confirm ZIP contains all eligible drafts for the selected branch/exam/year.
  - [ ] Open **Custom List ZIP**, paste valid, invalid, duplicate, and wrong-workflow IDs; click **Validate List** and download ZIP; confirm `EXPORT_SUMMARY.txt` lists skipped/failed items.
- [ ] Open **Admission Finalize** (`/staff/admission/finalize`):
  - [ ] Repeat individual, branch, selected, and custom-list downloads for `PROCESSED` records.
  - [ ] Confirm `DRAFT` records are rejected when supplied to the Finalize export.
- [ ] Confirm downloading never alters any admission record's status.
- [ ] Sign in as a non-admission staff user (e.g., `faculty` or `scholarship`) and verify direct calls to `/api/staff/admission/forms/...` return `403`.
- [ ] Submit a public student admission form and confirm the student's post-submission PDF download still works identically.

---

## 10. Remaining Limitations

- Bulk ZIP exports are capped at **100 PDFs per request** and generated in memory using `PizZip`. If an intake batch exceeds 100 students for a single branch, filter by entrance exam/year or export via custom batches.
- Live browser visual verification and staging E2E downloads were not executed in this CLI session and should be completed using the checklist above.
