# KUCET CMS — Official Admission Form Pre-filled PDF Fix Report

**Status:** Fixed & Verified  
**Target Workflow:** Dashboard → **Official Admission Form** → **Pre-filled Student Record** → **Download PDF (Print-Ready)**

---

## 1. Exact Root Cause

Multiple defects were found in the pre-filled PDF path (`src/app/api/staff/admission/admission-form/pdf/route.js` and `src/components/staff/admission/AdmissionFormDownloadModal.js`):

1. **Wrong student photo property (`profile.student?.photo`):** `StudentService.getStudentProfile()` returns `pfp` and `signature`, not `photo`. Finalized student photographs were always dropped (`null`).
2. **Missing student signature:** `signature` was never passed to `AdmissionFormPDF` for either `roll_no` or `draft_id` lookups.
3. **Un-normalized image inputs:** Relative `/api/assets/view/...` URLs, storage keys, WebP images, or corrupt buffers were passed straight to `@react-pdf/renderer` without Sharp normalization, risking render failures or missing assets.
4. **Silent blank PDF on nonexistent `roll_no`:** When `StudentService.getStudentProfile(rollNo)` returned `null`, the route fell through and returned a `200 OK` **blank PDF** named after the requested roll number instead of a `404` error.
5. **Missing `academic_year` & email fallback for `linkedDraft`:** `academic_year` was omitted for `roll_no` records, and `student_admission_drafts` lookup only checked `roll_no` (often `null` after finalization) without falling back to `email`.
6. **Incomplete `draft_id` mapping:** Encrypted fields (`student_mobile`, `guardian_mobile`, `aadhaar_no`) were not decrypted, and `present_address`, `permanent_address`, `identification_mark_1/2`, `fee_reimbursement`, and `signature` were omitted.
7. **Blind anchor download in modal:** `AdmissionFormDownloadModal.js` triggered `<a href={endpoint} download>` without checking `res.ok`, so HTTP `404`/`500` JSON errors were silently downloaded as corrupt `.pdf` files with a success toast.

---

## 2. Files Inspected

- `src/components/staff/admission/AdmissionFormDownloadModal.js`
- `src/app/api/staff/admission/admission-form/pdf/route.js`
- `src/app/api/staff/admission/admission-form/docx/route.js`
- `src/services/identity/StudentService.js`
- `src/pdf/templates/AdmissionFormPDF.js`
- `tests/unit/pdf/admission-reference-id.test.js`

---

## 3. Files Modified & Created

### Modified
- `src/app/api/staff/admission/admission-form/pdf/route.js`
- `src/components/staff/admission/AdmissionFormDownloadModal.js`

### Created
- `tests/unit/api/staff/official-admission-form-prefill.test.js`
- `OFFICIAL_ADMISSION_FORM_PREFILLED_PDF_FIX_REPORT.md`

---

## 4. Specific Fix Implemented

### Backend (`src/app/api/staff/admission/admission-form/pdf/route.js`)
- Normalized `roll_no` (`.trim().toUpperCase()`).
- Return `404` JSON error when `StudentService.getStudentProfile(rollNo)` returns `null` (never returns a blank PDF for a missing student).
- Fixed `photo` mapping to read `s.pfp || s.photo || null` and added `signature: s.signature || null`.
- Added `normalizeImageForPdf()` using `sharp` (JPEG for photos, PNG for signatures, dimension/pixel bounds) supporting `data:` URIs, `Buffer`, HTTP(S) URLs, `/api/assets/view/...` paths, and local storage keys. Missing/unreadable images gracefully resolve to `null`.
- Populated `academic_year` and added email fallback lookup on `student_admission_drafts` when `roll_no` link is absent (still leaves `admission_no` blank for legacy students with no matching draft, preserving `admission-reference-id.test.js`).
- Formatted Aadhaar digits (`XXXX XXXX XXXX`) and decrypted `student_mobile`, `guardian_mobile`, `aadhaar_no` for `draft_id` lookups; added `present_address`, `permanent_address`, `identification_mark_1/2`, `fee_reimbursement`, and `signature`.
- Returned `400` for invalid `draft_id` and `404` for missing drafts.
- Preserved the exact `AdmissionFormPDF` template (strict single-page A4 layout, zero overflow, all 28 fields, emblem, photo/signature box, fee/postal grids, and QR code).

### Frontend (`src/components/staff/admission/AdmissionFormDownloadModal.js`)
- Switched PDF downloads to `fetch()` + `res.ok` check + blob download so server errors (`404`/`400`/`500`) display clear error toasts instead of saving corrupt `.pdf` files.
- Preserved blank template mode and Word (`.docx`) download behavior unchanged.

---

## 5. Untouched Workflows Confirmation

The following files were **NOT** modified:
- `src/services/admission/AdmissionFormDownloadService.js`
- `src/app/api/staff/admission/forms/[id]/download/route.js`
- `src/app/api/staff/admission/forms/bulk-download/route.js`
- `src/app/api/staff/admission/forms/validate-identifiers/route.js`
- `src/components/staff/admission/AdmissionFormExportToolbar.js`
- `src/components/staff/requests/AdmissionRequestsPanel.js`
- `src/app/staff/admission/finalize/page.js`
- `src/app/api/public/admission/report/pdf/route.js`
- `src/app/api/staff/admission/admission-form/docx/route.js`
- `src/pdf/templates/AdmissionFormPDF.js`

---

## 6. Verification Results

### Vitest Regression Suite
Command:
```bash
npx vitest run tests/unit/api/staff/official-admission-form-prefill.test.js tests/unit/pdf/admission-reference-id.test.js tests/unit/pdf/admission-form-render.test.js tests/unit/pdf/student-admission-report-pdf.test.js tests/unit/api/staff/admission-form-download.test.js
```
Result: **5/5 test files passed, 31/31 tests passed (exit code `0`)**:
- `official-admission-form-prefill.test.js` — 5/5 passed (blank A4 1-page PDF, 404 on missing `roll_no`, populated `26567T0942` PDF with WebP `pfp`/`signature` normalization & Aadhaar formatting & `APP-42001`, graceful missing/corrupt photo handling, blank & pre-filled DOCX regression).
- `admission-reference-id.test.js` — 4/4 passed.
- `admission-form-render.test.js` — 6/6 passed.
- `student-admission-report-pdf.test.js` — 1/1 passed.
- `admission-form-download.test.js` — 15/15 passed (new Admission Draft/Finalize ZIP workflow untouched).

### ESLint
Command:
```bash
npx eslint src/app/api/staff/admission/admission-form/pdf/route.js src/components/staff/admission/AdmissionFormDownloadModal.js tests/unit/api/staff/official-admission-form-prefill.test.js
```
Result: **0 errors, 0 warnings (exit code `0`)**.

---

## 7. Remaining Limitations

- Live browser testing against a real staging database record for `26567T0942` was not performed in this CLI session; automated verification used mocked profile records with real `@react-pdf/renderer`, `sharp`, `pdfinfo`, and `pdftotext` checks.
