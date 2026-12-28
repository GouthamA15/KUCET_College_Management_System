# KUCET CMS — Implementation Report
## Intelligent Student Profile Photo & Signature Validation System

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Branch:** `testvanilla`  
**Date:** 2026-12-25  
**Discovery Reference:** [STUDENT_IMAGE_VALIDATION_DISCOVERY_AUDIT.md](./STUDENT_IMAGE_VALIDATION_DISCOVERY_AUDIT.md)  
**Database Migrations:** **None**  
**Existing Student Media Modified:** **None** (validates new uploads and explicit replacements only)

---

## 1. Executive Summary

Implemented a centralized, server-authoritative student profile-photo and signature validation pipeline powered by **Sharp (`^0.35.5`)**, integrated it across **all 7 student photo/signature upload API routes**, fixed the broken `storage.uploadFile()` defect in `IDCardDataService.updateStudentPhoto()`, fixed unsafe delete-before-upload replacement ordering across affected routes, and added manual 90° rotation + structured error feedback to the student/staff upload interfaces.

All targeted unit tests (`111/111`), admission/PDF regression tests (`34/34`), ESLint checks (`0` errors), and the Next.js 16 production standalone build (`343/343` pages) passed.

---

## 2. Implemented Architecture

```text
Client UI (advisory pre-check + WebP compression + manual 90° rotate)
   │
   ▼
7 Upload API Routes (existing auth, RBAC, ownership, rate limits preserved)
   │
   ▼
StudentMediaValidationService.validateAndNormalizeStudentMedia(input, { type, source })
   ├── Stage 1: Security & Decoding (size <= 1 MB, SVG/XML/HTML block, Sharp limitInputPixels 25 MP, JPEG/PNG/WebP magic-byte decode, max 6000 px)
   ├── Stage 2: Normalization (EXIF .rotate(), sRGB, alpha flatten on signatures, preserve aspect ratio <= 1200 px, strip metadata, WebP encode)
   ├── Stage 3: Photo Quality (min 100×100, empty, dark/bright, contrast, Laplacian blur proxy, extreme aspect ratio warning)
   └── Stage 4: Signature Quality (min 80×30, blank/faint ink ratio, adaptive bg contrast, tiny bbox, edge-touch crop, high noise, vertical orientation suspect)
   │
   ▼
isValidationPersistable(result) === true  (ACCEPT or AUTO_CORRECT only)
   │
   ▼
Safe Storage Replacement: upload new -> DB upsert/update -> delete old (rollback new on DB failure)
```

---

## 3. Shared Validation Service Design

File: `src/services/media/StudentMediaValidationService.js`

- **Exports:**
  - `validateAndNormalizeStudentMedia(input, options)` — accepts `Buffer`, Base64 data URI string, or `File`/Blob-like object.
  - `parseMediaInputToBuffer(input, maxBytes)` — strict data URI & encoded size parser.
  - `buildValidationErrorPayload(result, mediaLabel)` — safe JSON error builder (never exposes paths, stack traces, internal keys, or Base64).
  - `isValidationPersistable(result)` — allows only `ACCEPT` and `AUTO_CORRECT` without security failures.
  - `toNormalizedDataUri(result)` — serializes normalized output with canonical `image/webp` MIME type for full compatibility across Local, Cloudinary, S3/R2, and Failover storage providers.
  - `MEDIA_STATUS`, `MEDIA_ISSUE_CODES`, `MEDIA_ISSUE_MESSAGES`, `VALIDATION_THRESHOLDS`.
- **Return shape:** `{ status, isSecurityFailure, issues, normalizedBuffer, mimeType, extension, width, height, metrics, wasAutoCorrected }`.
- **Status values:** `ACCEPT`, `AUTO_CORRECT`, `RETRY`, `MANUAL_REVIEW`.
- **Concurrency:** `sharp.concurrency(2)` configured to bound CPU/memory inside standalone containers.

---

## 4. Exact Routes Integrated

All 7 upload/replacement routes now validate through `StudentMediaValidationService` before any storage write or DB update:

1. `POST /api/public/admission` (`src/app/api/public/admission/route.js`) — validates `pfp` & `signature`.
2. `POST /api/student/upload-photo` (`src/app/api/student/upload-photo/route.js`) — validates `pfp` + safe replacement.
3. `POST /api/student/signature` (`src/app/api/student/signature/route.js`) — validates `pfp` & `signature` (proof doc still allows PDF/image with 1 MB cap).
4. `PUT /api/staff/admission/drafts/[id]` (`src/app/api/staff/admission/drafts/[id]/route.js`) — validates `pfp` & `signature` + safe replacement.
5. `POST /api/staff/admission/students` (`src/app/api/staff/admission/students/route.js`) — validates `pfp` & `signature` + rollback on upsert failure.
6. `PUT /api/staff/admission/students/[rollno]` (`src/app/api/staff/admission/students/[rollno]/route.js`) — validates `pfp` & `signature` before transaction + safe replacement.
7. `POST /api/staff/id-cards/upload-photo` (`src/app/api/staff/id-cards/upload-photo/route.js`) → via `IDCardDataService.updateStudentPhoto()`.

**Promotion flows (`MediaPromotionService.js`):** Inspected and left unchanged intentionally. All new media entering staging folders (`requests/*`, `admission_drafts/*`) is now validated on upload; promotion moves those already-validated files without reprocessing historical unvalidated images.

---

## 5. Security Checks

- Strict decoded format allowlist via Sharp (`jpeg`, `png`, `webp`) — never trusts extension or declared MIME type.
- Explicit rejection of SVG, XML, HTML, and `<script>` active content both in declared data URI MIME type and raw byte header.
- Strict Base64 data URI parsing and length validation.
- Encoded input size cap: `UPLOAD_LIMITS.IMAGE_MAX_BYTES` (`1 MB`).
- Decompression-bomb protection: `limitInputPixels: 25_000_000` (25 MP), max dimension `6000 px`, `failOn: 'truncated'`.
- Metadata stripping: EXIF/GPS/camera metadata is stripped automatically (Sharp is invoked without `.withMetadata()`).
- Structured Pino logging logs only metadata/issue codes/duration — never Base64 image data.
- Security failures set `isSecurityFailure: true` and always return HTTP `400` (`RETRY`), never `MANUAL_REVIEW`.

---

## 6. Normalization Behavior

- EXIF auto-orientation applied via `.rotate()` (sets `wasAutoCorrected: true` and `ORIENTATION_CORRECTED` info issue for EXIF orientations 2–8).
- Does **not** blindly rotate pixels based on width/height alone.
- Converts color space to `srgb`.
- Flattens transparent alpha channels on signatures onto white (`#ffffff`).
- Bounds max dimension to `1200 px` with `fit: 'inside', withoutEnlargement: true` (preserves aspect ratio; no aggressive crop or stretching).
- Encodes normalized output as WebP (`quality: 82` for photos, `quality: 90` for signatures).

---

## 7. Photo-Quality Checks

| Check | Threshold / Behavior | Result |
|---|---|---|
| Min dimensions | `< 100 × 100 px` | `PHOTO_TOO_SMALL` → `RETRY` |
| Empty / blank | Luminance stddev `< 5` | `PHOTO_EMPTY` → `RETRY` |
| Dark | Mean `< 35` / `< 55` | `PHOTO_TOO_DARK` → `RETRY` / `MANUAL_REVIEW` |
| Bright / overexposed | Mean `> 240` / `> 225` | `PHOTO_TOO_BRIGHT` → `RETRY` / `MANUAL_REVIEW` |
| Low contrast | Stddev `< 15` | `PHOTO_LOW_CONTRAST` → `MANUAL_REVIEW` |
| Blur proxy (Laplacian variance) | `< 15` / `< 40` | `PHOTO_TOO_BLURRY` → `RETRY` / `MANUAL_REVIEW` |
| Unusual aspect ratio | `> 2.2` or `< 0.45` | `PHOTO_ASPECT_RATIO_WARNING` → `MANUAL_REVIEW` |

No face-presence claim is made by Sharp.

---

## 8. Signature-Quality Checks

Deterministic pixel analysis (no ML, no biometric authentication):

| Check | Threshold / Behavior | Result |
|---|---|---|
| Min dimensions | `< 80 × 30 px` | `SIGNATURE_TOO_SMALL` → `RETRY` |
| Vertical / suspect orientation | `height > width × 1.5` | `ORIENTATION_SUSPECT` → `MANUAL_REVIEW` |
| Blank / near-blank | Adaptive ink ratio `< 0.002` | `SIGNATURE_BLANK` → `RETRY` |
| Faint / low contrast | Contrast delta `< 28` / `< 50` or ink ratio `< 0.005` | `SIGNATURE_TOO_FAINT` / `SIGNATURE_LOW_CONTRAST` |
| Tiny signature in large canvas | Bounding-box coverage `< 3%` & ink ratio `< 1.5%` | `SIGNATURE_TOO_SMALL` → `MANUAL_REVIEW` |
| Cropped / edge touching | Border ink fraction `>= 3%` | `SIGNATURE_CROPPED` → `MANUAL_REVIEW` |
| Noisy / dark background | Ink ratio `> 45%` | `SIGNATURE_NOISY` → `MANUAL_REVIEW` |

Since persistent manual-review queues are excluded from this phase, `MANUAL_REVIEW` responses are **not** silently accepted; routes return HTTP `400` with clear guidance so students can re-upload or rotate.

---

## 9. Student-Facing UI Changes

- Added `rotateImageDataUrl(dataUrl, degrees = 90, quality = 0.85)` to `src/lib/image-compressor.js`.
- Added manual **↻ Rotate 90°** buttons with live preview to:
  - `src/app/admission/page.js` (both photo & signature)
  - `src/app/student/settings/edit-profile/page.js` (both newly selected photo & signature)
- Updated error display to surface structured `issues[]` messages from server responses in:
  - `src/app/student/settings/edit-profile/page.js`
  - `src/components/staff/id-cards/IDCardManagementHub.js`
  - `src/components/staff/student-management/AddNewStudent.js`
  - `src/components/staff/student-management/ViewEditStudent.js`

---

## 10. Safe Replacement Behavior

Fixed in `POST /api/student/upload-photo`, `PUT /api/staff/admission/drafts/[id]`, `PUT /api/staff/admission/students/[rollno]`, `POST /api/staff/admission/students`, and `IDCardDataService.updateStudentPhoto()`:

1. Validate & normalize incoming image **before** any storage or DB mutation.
2. Upload normalized image to a new random storage key.
3. Update DB reference (inside transaction where applicable).
4. If DB write fails, delete the newly uploaded file and preserve the old image.
5. Only **after** the DB update succeeds, delete the old replaced file (if different).

---

## 11. ID-Card Upload Fix

- **Root defect:** `IDCardDataService.updateStudentPhoto()` called non-existent `storage.uploadFile(fileBuffer, relativeKey, mimeType)`.
- **Fix:** Validates through `StudentMediaValidationService`, uploads via `storage.upload(toNormalizedDataUri(validation), STORAGE_FOLDERS.STUDENTS_PFP)`, performs safe DB upsert with rollback, deletes previous key only after DB success, removes unused `crypto` import, and preserves all role/branch/first-year checks in `POST /api/staff/id-cards/upload-photo`.
- Route returns structured `validationPayload` with HTTP `400` on validation failures and `403` on first-year scope violations.

---

## 12. Files Created and Modified

**Created:**
- `src/services/media/StudentMediaValidationService.js`
- `tests/unit/services/media/student-media-validation.test.js`
- `STUDENT_IMAGE_VALIDATION_IMPLEMENTATION_REPORT.md`

**Modified:**
- `package.json` (`"sharp": "^0.35.5"` added to `dependencies`)
- `next.config.mjs` (`'sharp'` added to `serverExternalPackages`)
- `src/lib/image-compressor.js` (`rotateImageDataUrl`)
- `src/services/identity/IDCardDataService.js`
- `src/app/api/public/admission/route.js`
- `src/app/api/student/upload-photo/route.js`
- `src/app/api/student/signature/route.js`
- `src/app/api/staff/admission/drafts/[id]/route.js`
- `src/app/api/staff/admission/students/route.js`
- `src/app/api/staff/admission/students/[rollno]/route.js`
- `src/app/api/staff/id-cards/upload-photo/route.js`
- `src/app/admission/page.js`
- `src/app/student/settings/edit-profile/page.js`
- `src/components/staff/id-cards/IDCardManagementHub.js`
- `src/components/staff/student-management/AddNewStudent.js`
- `src/components/staff/student-management/ViewEditStudent.js`

---

## 13. Dependencies Changed

- `package.json`: Added `"sharp": "^0.35.5"` explicitly to `dependencies` (already installed at `0.35.5` in `node_modules/` and `package-lock.json`).
- **No new ML frameworks, Python services, or unapproved packages installed.**

---

## 14. Test Cases and Results

Executed via Vitest:
- **New & ID-card/Student suites** (`student-media-validation.test.js`, `StudentService.test.js`, `tests/unit/services/id-cards/`): **8 test files passed, 111/111 tests passed** (22.87s).
  - Covers valid JPEG/PNG/WebP, spoofed SVG-as-JPEG, SVG MIME rejection, invalid Base64, corrupt bytes, truncated JPEG, >1 MB oversized file, >6000 px dimensions, safe error payload, canonical data URI serialization, EXIF orientation 3/6/8 auto-correction & metadata stripping, photo low-res/blank/dark/bright/blurred, signature clear/blank/faint/tiny/cropped/noisy/vertical-suspect.
- **Admission & PDF regression suites** (`admission-token-single-use`, `admission-email-otp`, `student-profile-mobile-edit`, `admission-reference-id`, `student-admission-report-pdf`): **5 test files passed, 34/34 tests passed** (15.51s).

**Not executed in this environment:**
- Live end-to-end Playwright tests against a running DB/app server.
- Full Docker Alpine build (`docker build`) — verified locally on host Linux Node.js runtime only.

---

## 15. Lint Results

- Changed services, API routes, and test file: **0 errors, 2 warnings** (unused `crypto` import in `IDCardDataService.js` subsequently removed; pre-existing regex escape warning in `id-cards/upload-photo/route.js`).
- Changed UI files: **0 errors, 10 pre-existing warnings** (unused imports and `<img>` lint notices in `IDCardManagementHub.js`).

---

## 16. Build Results

- `SKIP_ENV_VALIDATION=true npm run build`: **Succeeded (exit code 0)**.
  - Compiled successfully in 85s.
  - Collected page data and generated `343/343` static pages.
  - `postbuild` standalone preparation copied `.next/static` and `public` cleanly.

---

## 17. Docker Compatibility Results

- **Not executed** in this session (avoids large image pull/build side effects). `sharp` is now declared in `package.json` `dependencies` and listed in `next.config.mjs` `serverExternalPackages`. Run `docker compose build app` in staging before production deployment to verify Alpine musl binary loading for `sharp 0.35.5`.

---

## 18. Known Limitations

1. **No face detection yet** — Sharp checks format, orientation, resolution, blur, luminance, and contrast only (does not detect faces or head count).
2. **No persistent `MANUAL_REVIEW` queue** — borderline warnings currently return HTTP `400` requesting a clearer image so uncertain media is not silently accepted.
3. **Threshold calibration** — initial quality thresholds are conservative and should be validated against a consented anonymized test set before tightening.
4. **Global Nginx `client_max_body_size 0`** — unchanged to avoid impacting bulk import routes.
5. **Pre-existing `GET /api/student/image/[rollno]`** — out of scope for this upload-validation task; still lacks ownership scoping.

---

## 19. Face-Detection Implementation Status

**Deferred (separate optional phase).** Not installed or bundled in this implementation. When approved, place a lightweight local ONNX detector (e.g., YuNet ~230 KB or UltraFace ~1.2 MB) behind a separate `FaceDetectionAdapter.js` interface with timeout, concurrency cap, and fail-safe fallback to `MANUAL_REVIEW`.

---

## 20. Deployment Instructions & Rollback Considerations

1. **Staging verification:** Run `docker compose -f docker-compose.staging.yml build app` and test uploading a valid photo, EXIF-rotated photo, valid signature, blank signature, and SVG renamed `.jpg`.
2. **Lockfile check:** Run `npm install --package-lock-only` in CI/staging if `sharp` needs its `optional` flag promoted to direct dependency in `package-lock.json`.
3. **Rollback:** Because **no DB migrations** were introduced and **existing stored images were not modified**, rollback requires only reverting the application code commit and rebuilding the app container.
