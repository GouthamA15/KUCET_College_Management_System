# KUCET CMS — Comprehensive Discovery & Technical Audit
## Intelligent Student Profile Photo and Signature Validation System

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Branch Audited:** `testvanilla`  
**Audit Date:** 2026-12-25  
**Phase:** Discovery & Technical Audit Only (No code, schema, dependency, storage, or production changes made)

---

### Evidence Classification Legend

- **VERIFIED**: Directly confirmed from repository source code, schema, lockfile, or configuration files inspected in this session.
- **INFERRED**: Strongly implied by code structure or naming conventions, but not executed or observed at runtime.
- **NOT VERIFIED**: Requires staging/production runtime access, VPS inspection, or benchmark execution.

---

## 1. Executive Summary

The KUCET College Management System already has **fragmented but functional** student photo and signature upload workflows, an **existing client-side guidance/validation layer**, and **an undeclared-but-installed `sharp` (`0.35.5`) image-processing library** used inside PDF/ID-card/fraud services.

Key findings from this audit:

1. **No centralized upload/validation service exists.** Seven distinct upload/mutation entry points handle student photos and/or signatures across public admission, student self-service, profile-update requests, admission staff CRUD, and ID card management. Every route performs its own ad-hoc Base64/MIME/size checks and invokes `storage.upload()` directly. (**VERIFIED**)
2. **Sharp `0.35.5` is already installed in `node_modules/` and imported in 7 source files + 2 scripts**, yet it is **NOT declared in `package.json` `dependencies`** and **NOT listed in `next.config.mjs` `serverExternalPackages`**. It is currently present only as an `optional: true` transitive entry in `package-lock.json`. This is a deployment-reproducibility risk and an immediate prerequisite fix before building server-side validation on Sharp. (**VERIFIED**)
3. **Existing `IDCardDataService.updateStudentPhoto()` calls `storage.uploadFile(...)`**, which does **not** exist on `StorageProvider` or `LocalStorageProvider` (which only expose `upload()`, `getUrl()`, `delete()`, `copyFile()`, `moveFile()`). This looks like a latent runtime defect on the ID-card photo upload route. (**VERIFIED**)
4. **Client-side guidance & pre-validation already exist** (`StudentPhotoGuidance.jsx`, `StudentSignatureGuidance.jsx`, `image-compressor.js`). However, server-side upload routes do **not** decode image buffers, do **not** check magic bytes, do **not** enforce dimensions/aspect ratio, do **not** normalize EXIF orientation, and do **not** run any quality or face/ink checks. (**VERIFIED**)
5. **Recommended architecture:** A **single shared Node.js validation pipeline** using `sharp` (declared explicitly in `package.json`) for format/magic-byte verification, decompression-bomb protection (`limitInputPixels`), EXIF auto-orientation, metadata stripping, brightness/contrast/blur/blank/ink checks, plus **lightweight local face detection** (ONNX Runtime Node with a small pretrained detector such as UltraFace/BlazeFace/YuNet, or MediaPipe/client-assisted pre-check) without requiring a separate Python microservice.

---

## 2. Verified Technology Stack

| Layer | Technology | Version / Config | Status | Source |
|---|---|---|---|---|
| Framework | Next.js (App Router) | `^16.4.5`, `output: 'standalone'`, `compress: false`, `reactCompiler: true` | **VERIFIED** | `package.json`, `next.config.mjs` |
| UI Library | React / React DOM | `^19.2.4` | **VERIFIED** | `package.json` |
| Styling | Tailwind CSS | `^4` (`@tailwindcss/postcss`) | **VERIFIED** | `package.json` |
| Database | MySQL 8.0 / Drizzle ORM | `mysql2 ^3.16.0`, `drizzle-orm ^0.45.1`, `drizzle-kit ^0.31.10` | **VERIFIED** | `package.json`, `docker-compose.yml` |
| Validation | Zod | `^4.6.7` | **VERIFIED** | `package.json` |
| Auth | JWT (`jose`) + cookies | `jose ^6.1.3`, `jsonwebtoken ^9.0.3` | **VERIFIED** | `package.json`, `src/app/api/*` |
| Rate Limiting | Upstash / custom helper | `@upstash/ratelimit ^2.0.8`, `src/lib/rate-limit.js` | **VERIFIED** | `package.json`, `src/app/api/public/admission/route.js` |
| Logging | Pino | `pino ^10.3.1` | **VERIFIED** | `package.json` |
| Storage Providers | Strategy pattern (`local`, `cloudinary`, `s3`, `r2`, failover) | Default: `local` | **VERIFIED** | `src/lib/providers/storage/factory.js` |
| Image Processing (explicit) | `jimp` | `^1.6.1` (in `dependencies` & `serverExternalPackages`) | **VERIFIED** | `package.json`, `next.config.mjs` |
| Image Processing (implicit) | `sharp` (`libvips 8.18.7`, `exif 0.6.26`, `mozjpeg`, `webp 1.6.0`, `heif 1.23.5`) | `0.35.5` in `node_modules` & `package-lock.json` (`optional: true`), **MISSING from `package.json`** | **VERIFIED** | `node_modules/sharp`, `package-lock.json` |
| Container Runtime | `node:20-alpine` (multi-stage standalone) | User `nextjs` (`uid 1001`, `gid 1001`) | **VERIFIED** | `Dockerfile` |
| Reverse Proxy | `nginx:alpine` | `client_max_body_size 0`, `X-Accel-Redirect` support | **VERIFIED** | `DEPLOYMENT_PACKAGE/nginx/nginx.conf`, `docker-compose.yml` |

**Note on `archiver`:** Also imported in `src/services/identity/IDCardDataService.js` and listed in `next.config.mjs` `serverExternalPackages`, present in `package-lock.json` but **missing from `package.json` `dependencies`**. (**VERIFIED**)

---

## 3. Complete Profile-Photo Upload Inventory

Every student profile/admission/ID-card photo upload or replacement entry point discovered:

| # | Workflow | UI Component | API Endpoint | Service | Auth / Ownership | Existing Server Validation | Storage Destination | DB Table / Column | Image Processing | Response |
|---|---|---|---|---|---|---|---|---|---|---|
| P1 | Public admission draft submission (new or draft update) | `src/app/admission/page.js` (uses `StudentPhotoGuidance.jsx` + `compressImage`) | `POST /api/public/admission` (`src/app/api/public/admission/route.js`) | Inline route handler → `storage.upload()` | Public + email OTP JWT (`student_admission_email`), IP rate limit (30/hr), per-applicant rate limit (10/hr) | Zod regex: `^data:image\/(jpeg\|png\|webp\|jpg);base64,` (nullable); provider enforces 1MB max | `STORAGE_FOLDERS.ADMISSION_DRAFTS_PFP` → `kucet/admission_drafts/pfp/<rand20>.<ext>` | `student_admission_drafts.pfp` | Client-only: `compressImage(file, 1200, 1200, 0.6)` → WebP. Server: **None** | `{ success, draftId, message }` or `apiError` |
| P2 | Student direct profile photo upload / removal | *(No active caller found in `src/app/` or `src/components/` — legacy/direct route)* (**VERIFIED**) | `POST /api/student/upload-photo` (`src/app/api/student/upload-photo/route.js`) | Inline route handler → `storage.upload()` / `storage.delete()` | `getAuthUser('student')` + `user.roll_no === roll_no` | Base64 prefix check (`jpeg`, `png`, `webp`); `pfp.length * 0.75 <= 1MB` | `STORAGE_FOLDERS.STUDENTS_PFP` → `kucet/students/pfp/<rand20>.<ext>` | `student_images.pfp` (upsert / delete) | Server: **None**. Deletes old file **before** upload completes | `{ success: true }` or `apiError` |
| P3 | Student profile photo update request (pending staff approval) | `src/app/student/settings/edit-profile/page.js` (uses `StudentPhotoGuidance.jsx`, `UploadWarningModal.jsx`, `compressImage`) | `POST /api/student/signature` (`src/app/api/student/signature/route.js`) | Inline route handler → `storage.upload()` | `getAuthUser('student')`, rate limit 5/day (`profile_req:${student_id}`) | Base64 byte-length check `<= 1,048,576` bytes; **no MIME allowlist in route** (relies on provider extension fallback to `.jpg`) | `STORAGE_FOLDERS.REQUESTS_PFP` → `kucet/requests/pfp/<rand20>.<ext>` | `student_profile_requests.new_pfp` (status `pending`) | Client-only: `compressImage(file, 1200, 1200, 0.6)`. Server: **None** | `{ success: true, message }` or `apiError` |
| P4 | Staff edits admission draft photo | `src/app/staff/admission/finalize/page.js`, `src/components/staff/requests/AdmissionRequestsPanel.js` | `PUT /api/staff/admission/drafts/[id]` (`src/app/api/staff/admission/drafts/[id]/route.js`) | Inline route handler → `storage.upload()` | `wrapHandler({ auth: 'admission' })` + role `admission` or `admin` | Checks `body.pfp.startsWith('data:image')`; provider enforces 1MB max. **No MIME allowlist or decode check** | `STORAGE_FOLDERS.ADMISSION_DRAFTS_PFP` → `kucet/admission_drafts/pfp/<rand20>.<ext>` | `student_admission_drafts.pfp` | Server: **None**. Deletes old file **before** uploading replacement | `{ success: true, message }` or `apiError` |
| P5 | Admission staff adds student directly | `src/components/staff/student-management/AddNewStudent.js` | `POST /api/staff/admission/students` (`src/app/api/staff/admission/students/route.js`) | `StudentService.upsertStudent()` → `StudentProfileService.upsertStudent()` → `MediaPromotionService.promoteAdmissionMedia()` | `wrapHandler({ auth: 'admission' })` + role `admission` or `admin` | Zod `studentCreateSchema`: `pfp: z.string().optional()` (**no format/MIME check**); checks `data.pfp.startsWith('data:image')` | Uploaded to `ADMISSION_DRAFTS_PFP`, then moved to `STUDENTS_PFP` | `student_images.pfp` | Client-only: `compressImage(file, 1200, 1200, 0.6)`. Server: **None** | `{ success, studentId, roll_no, message }` |
| P6 | Admission/Scholarship staff updates existing student photo | `src/components/staff/student-management/ViewEditStudent.js` | `PUT /api/staff/admission/students/[rollno]` (`src/app/api/staff/admission/students/[rollno]/route.js`) | Inline route handler inside `db.transaction` → `storage.upload()` | `getAuthUser('staff')` + roles: `admission`, `admission_clerk`, `scholarship`, `scholarship_clerk`, `admin`, `super_admin` | **No format, MIME, or size check in route** (only provider 1MB cap) | `STORAGE_FOLDERS.STUDENTS_PFP` → `kucet/students/pfp/<rand20>.<ext>` | `student_images.pfp` (upsert; old file **not** deleted → orphan risk) | Server: **None** | `{ success: true, message }` or `apiError` |
| P7 | Staff/Admin ID card photo upload/rectification | `src/components/staff/id-cards/IDCardManagementHub.js` | `POST /api/staff/id-cards/upload-photo` (`src/app/api/staff/id-cards/upload-photo/route.js`) | `IDCardDataService.updateStudentPhoto()` (`src/services/identity/IDCardDataService.js`) | `wrapHandler({ auth: ['staff', 'admin'] })` + `IDCardAuthorizationService.canManagePhotos()` + branch & first-year scope | Checks non-empty `fileBuffer` only. **No MIME allowlist, no size check in route** | Intended: `kucet/students/pfp/<uuid20>.<ext>` | `student_images.pfp` + `audit_logs` | Server: **None**. **BUG: calls non-existent `storage.uploadFile()`** | `{ success, message, rollNo, photoKey, photoUrl }` |
| P8 | Staff approves student profile update request (promotion, not raw upload) | `src/components/staff/requests/StudentUpdateRequestsPanel.js` *(inferred)* | `PUT /api/staff/admission/student-requests` (`src/app/api/staff/admission/student-requests/route.js`) | `MediaPromotionService.promoteRequestMedia()` | `getAuthUser('admission')` + role `admission` or `admin` | Checks request exists and status is `pending` | Moves `kucet/requests/pfp/*` → `kucet/students/pfp/*` | `student_images.pfp`, `student_profile_requests.status` | None (file move only) | `{ success: true }` |

**Total profile-photo upload/mutation entry points discovered: 7 upload routes + 1 promotion route = 8 total paths.**

---

## 4. Complete Signature Upload Inventory

Signatures are stored in a **separate database table (`student_signatures`)** and **separate storage folders (`*/signatures`)**, and there is **no standalone signature-drawing/canvas-capture component** found in the repository. All uploads accept image files. (**VERIFIED**)

| # | Workflow | UI Component | API Endpoint | Service | Auth / Ownership | Existing Server Validation | Storage Destination | DB Table / Column | Image Processing | Response |
|---|---|---|---|---|---|---|---|---|---|---|
| S1 | Public admission draft submission | `src/app/admission/page.js` (uses `StudentSignatureGuidance.jsx` + `compressImage`) | `POST /api/public/admission` | Inline route handler → `storage.upload()` | Public + email OTP JWT + IP/applicant rate limits | Zod: `signature: z.string().nullable().optional()` (**even weaker than `pfp` — no data URI MIME regex!**) | `STORAGE_FOLDERS.ADMISSION_DRAFTS_SIGNATURES` → `kucet/admission_drafts/signatures/<rand20>.<ext>` | `student_admission_drafts.signature` | Client-only: `compressImage(file, 1200, 1200, 0.6)`. Server: **None** | `{ success, draftId, message }` |
| S2 | Student signature update request (pending staff approval) | `src/app/student/settings/edit-profile/page.js` (uses `StudentSignatureGuidance.jsx` + `UploadWarningModal.jsx` + `compressImage`) | `POST /api/student/signature` | Inline route handler → `storage.upload()` | `getAuthUser('student')`, rate limit 5/day | Base64 byte-length check `<= 1,048,576` bytes; **no MIME allowlist in route** | `STORAGE_FOLDERS.REQUESTS_SIGNATURES` → `kucet/requests/signatures/<rand20>.<ext>` | `student_profile_requests.new_signature` | Client-only: `compressImage(file, 1200, 1200, 0.6)`. Server: **None** | `{ success: true, message }` |
| S3 | Staff edits admission draft signature | `src/app/staff/admission/finalize/page.js`, `src/components/staff/requests/AdmissionRequestsPanel.js` | `PUT /api/staff/admission/drafts/[id]` | Inline route handler → `storage.upload()` | `wrapHandler({ auth: 'admission' })` + role `admission` or `admin` | `startsWith('data:image')`; provider 1MB max | `STORAGE_FOLDERS.ADMISSION_DRAFTS_SIGNATURES` | `student_admission_drafts.signature` | Server: **None** | `{ success: true, message }` |
| S4 | Admission staff adds student directly | `src/components/staff/student-management/AddNewStudent.js` | `POST /api/staff/admission/students` | `StudentService.upsertStudent()` → `StudentProfileService.upsertStudent()` → `MediaPromotionService.promoteAdmissionMedia()` | `wrapHandler({ auth: 'admission' })` + role `admission` or `admin` | Zod: `signature: z.string().optional()` (**no format/MIME check**); `startsWith('data:image')` | Uploaded to `ADMISSION_DRAFTS_SIGNATURES`, then moved to `STUDENTS_SIGNATURES` | `student_signatures.signature` | Client-only: `compressImage`. Server: **None** | `{ success, studentId, roll_no, message }` |
| S5 | Admission/Scholarship staff updates student signature | `src/components/staff/student-management/ViewEditStudent.js` | `PUT /api/staff/admission/students/[rollno]` | Inline route handler inside `db.transaction` | `getAuthUser('staff')` + admission/scholarship/admin roles | **None in route** (provider 1MB max only) | `STORAGE_FOLDERS.STUDENTS_SIGNATURES` | `student_signatures.signature` (old file **not** deleted → orphan risk) | Server: **None** | `{ success: true, message }` |
| S6 | Staff approves student signature update request (promotion) | `StudentUpdateRequestsPanel.js` *(inferred)* | `PUT /api/staff/admission/student-requests` | `MediaPromotionService.promoteRequestMedia()` | `getAuthUser('admission')` + role `admission` or `admin` | Checks request exists and status is `pending` | Moves `kucet/requests/signatures/*` → `kucet/students/signatures/*` | `student_signatures.signature`, `student_profile_requests.status` | None (file move only) | `{ success: true }` |

**Total signature upload/mutation entry points discovered: 5 upload routes + 1 promotion route = 6 total paths.**  
*(All 5 signature upload routes are shared endpoints that also handle profile photos — there is no dedicated signature-only upload service.)*

---

## 5. Workflow Diagrams

### 5.1 Profile Photograph Lifecycle

```mermaid
flowchart TD
    A["Student / Staff UI<br/>(admission, edit-profile, AddNewStudent, ViewEditStudent, IDCardManagementHub)"] --> B["Optional Client Pre-check<br/>validateStudentPhotoFile() + compressImage() -> WebP"]
    B --> C{"Upload Entry Point"}
    C -->|Public Admission| D["POST /api/public/admission"]
    C -->|Profile Update Req| E["POST /api/student/signature"]
    C -->|Direct Student API| F["POST /api/student/upload-photo"]
    C -->|Staff Draft Edit| G["PUT /api/staff/admission/drafts/[id]"]
    C -->|Staff Add Student| H["POST /api/staff/admission/students"]
    C -->|Staff Edit Student| I["PUT /api/staff/admission/students/[rollno]"]
    C -->|ID Card Upload| J["POST /api/staff/id-cards/upload-photo"]

    D --> K["LocalStorageProvider.upload()<br/>kucet/admission_drafts/pfp/*.ext"]
    E --> L["LocalStorageProvider.upload()<br/>kucet/requests/pfp/*.ext"]
    G --> K
    H --> K
    F --> M["LocalStorageProvider.upload()<br/>kucet/students/pfp/*.ext"]
    I --> M
    J -.->|"BUG: uploadFile() missing"| M

    K --> N["DB: student_admission_drafts.pfp"]
    L --> O["DB: student_profile_requests.new_pfp"]
    N -->|"AdmissionDraftFinalizeService<br/>-> MediaPromotionService"| M
    O -->|"PUT /api/staff/admission/student-requests<br/>-> MediaPromotionService"| M
    M --> P["DB: student_images.pfp"]

    P --> Q["Consumers:<br/>/api/assets/view/[...path]<br/>/api/student/image/[rollno]<br/>/api/staff/admission/bridge/students/[rollno]/photo<br/>AdmissionFormDownloadService (PDF, sharp)<br/>IDCardDataService & BulkIdCardService (sharp)<br/>Hall Ticket & Profile UI"]
```

### 5.2 Signature Lifecycle

```mermaid
flowchart TD
    A["Student / Staff UI<br/>(admission, edit-profile, AddNewStudent, ViewEditStudent)"] --> B["Optional Client Pre-check<br/>validateStudentSignatureFile() + compressImage() -> WebP"]
    B --> C{"Upload Entry Point"}
    C -->|Public Admission| D["POST /api/public/admission"]
    C -->|Profile Update Req| E["POST /api/student/signature"]
    C -->|Staff Draft Edit| F["PUT /api/staff/admission/drafts/[id]"]
    C -->|Staff Add Student| G["POST /api/staff/admission/students"]
    C -->|Staff Edit Student| H["PUT /api/staff/admission/students/[rollno]"]

    D --> I["kucet/admission_drafts/signatures/*.ext"]
    E --> J["kucet/requests/signatures/*.ext"]
    F --> I
    G --> I
    H --> K["kucet/students/signatures/*.ext"]

    I --> L["DB: student_admission_drafts.signature"]
    J --> M["DB: student_profile_requests.new_signature"]
    L -->|"AdmissionDraftFinalizeService<br/>-> MediaPromotionService"| K
    M -->|"PUT /api/staff/admission/student-requests<br/>-> MediaPromotionService"| K
    K --> N["DB: student_signatures.signature"]

    N --> O["Consumers:<br/>/api/assets/view/[...path]<br/>/api/staff/admission/bridge/students/[rollno]/signature<br/>AdmissionFormDownloadService (PDF, sharp)<br/>/api/public/admission/report/pdf (sharp)<br/>/api/staff/admission/admission-form/pdf (sharp)<br/>Student Profile & Staff Review UI"]
```

---

## 6. API and Service Dependency Map

### Core Upload / Mutation Routes
- `src/app/api/public/admission/route.js` → `storage.upload()` → `studentAdmissionDrafts`
- `src/app/api/student/upload-photo/route.js` → `storage.upload()` → `studentImages`
- `src/app/api/student/signature/route.js` → `storage.upload()` → `studentProfileRequests`
- `src/app/api/staff/admission/drafts/[id]/route.js` → `storage.upload()` → `studentAdmissionDrafts`
- `src/app/api/staff/admission/students/route.js` → `storage.upload()` → `StudentService.upsertStudent()` → `StudentProfileService.upsertStudent()` → `MediaPromotionService.promoteAdmissionMedia()`
- `src/app/api/staff/admission/students/[rollno]/route.js` → `storage.upload()` → `studentImages` / `studentSignatures`
- `src/app/api/staff/admission/student-requests/route.js` → `MediaPromotionService.promoteRequestMedia()`
- `src/app/api/staff/id-cards/upload-photo/route.js` → `IDCardDataService.updateStudentPhoto()`

### Read / Media-Serving Consumers
- `src/app/api/assets/view/[...path]/route.js` (RBAC + ownership via `src/lib/asset-auth.js`, ETag, optional `X-Accel-Redirect`)
- `src/app/api/student/image/[rollno]/route.js` (**security note:** checks `getAuthUser()` only, no ownership/role scoping, sets `Cache-Control: public, max-age=86400`)
- `src/app/api/staff/admission/bridge/students/[rollno]/photo/route.js` (admission/admin role check, `private, no-cache`)
- `src/app/api/staff/admission/bridge/students/[rollno]/signature/route.js` (admission/admin role check, `private, no-cache`)
- `src/app/api/public/admission/report/pdf/route.js` (uses `sharp` with `limitInputPixels`)
- `src/app/api/staff/admission/admission-form/pdf/route.js` (uses `sharp` with `limitInputPixels`)
- `src/app/api/staff/id-cards/[rollno]/pdf/route.js` (uses `sharp().rotate().jpeg()`)
- `src/services/admission/AdmissionFormDownloadService.js` (uses `sharp` with `limitInputPixels`)
- `src/services/admission/id-card/BulkIdCardService.js` (uses `sharp().rotate().jpeg()`)
- `src/services/identity/IDCardDataService.js` (uses `sharp().rotate().jpeg()`, ExcelJS, ZIP)
- `src/services/identity/StudentService.js` (`getStudentProfile()`)
- `src/services/archive/OrphanMediaService.js` *(detected via grep, not read in full)*

---

## 7. Database Relationship Analysis

Verified from `src/db/schema/identity.js` and `src/db/schema/registry.js`:

| Table | Primary Key | Photo / Signature Columns | Relationship to `students` | Notes |
|---|---|---|---|---|
| `students` | `id` (auto-inc int) | *None* | Root entity (`uq_students_roll_no`) | No image columns directly on `students` |
| `student_images` | `student_id` (int PK) | `pfp` (`text`, nullable) | 1:1 with `students.id` (no SQL FK constraint declared in Drizzle schema) | Single active photo per student; **no `updated_at`, no metadata, no validation status** |
| `student_signatures` | `student_id` (int PK) | `signature` (`text`, nullable), `updated_at` (`timestamp`) | 1:1 with `students.id` | Single active signature per student; **no metadata, no validation status** |
| `student_admission_drafts` | `id` (auto-inc int) | `pfp` (`text`), `signature` (`text`) | Pre-finalization staging; cleared to `NULL` on `FINALIZED` (`AdmissionDraftFinalizeService.js`) | `status`: `DRAFT \| PROCESSED \| FINALIZED \| REJECTED` |
| `student_profile_requests` | `id` (auto-inc int) | `new_pfp` (`text`), `new_signature` (`text`), `proof_url` (`text`) | 1:N history with `students.id` (`idx_spr_student`) | `status`: `pending \| approved \| rejected`; supports active-pending overlap guard |

**Important schema observation:** Neither `student_images` nor `student_signatures` stores MIME type, width/height, file hash, validation status, validation warnings, or review notes. For an MVP targeting **new uploads only**, validation can be enforced synchronously at upload time **without any DB migration**. A migration is only needed if a persistent staff manual-review queue or stored validation audit columns are added in a later phase. (**VERIFIED**)

---

## 8. Storage Architecture and Permissions

- **Canonical folders** (`src/lib/storage-config.js`, **VERIFIED**):
  - Permanent: `students/pfp`, `students/signatures`, `students/achievements`
  - Staging (profile requests): `requests/pfp`, `requests/signatures`, `requests/proofs`
  - Staging (admission drafts): `admission_drafts/pfp`, `admission_drafts/signatures`
- **Local storage base path** (`LocalStorageProvider.js`, **VERIFIED**): `process.env.LOCAL_STORAGE_PATH` or fallback `path.join(process.cwd(), 'public', 'uploads')`.
- **Docker mounts** (`docker-compose.yml`, **VERIFIED**):
  - App container (`nextjs`, UID/GID `1001`): `/var/www/kucet-storage:/app/storage` (read-write)
  - Nginx container: `/var/www/kucet-storage:/usr/share/nginx/html/storage:ro` (read-only)
- **File naming** (`LocalStorageProvider.js`, **VERIFIED**): `crypto.randomBytes(10).toString('hex') + extension` (e.g., `kucet/students/pfp/a1b2c3d4e5f678901234.webp`). No roll numbers or PII in filenames.
- **Database key format** (`src/lib/assets.js`, **VERIFIED**): Relative canonical keys `kucet/<category>/<subfolder>/<rand>.<ext>`.
- **Replacement / Orphan behavior** (**VERIFIED**):
  - `POST /api/student/upload-photo`: Deletes old file **before** uploading new file (risk: if upload fails, old photo is lost!).
  - `PUT /api/staff/admission/drafts/[id]`: Deletes old file **before** uploading new file (same risk).
  - `PUT /api/staff/admission/students/[rollno]`: Does **not** delete old file (creates orphans).
  - `MediaPromotionService.promoteRequestMedia()`: Moves staging file to permanent folder, deletes old permanent file, includes rollback move on DB error.
- **Nginx delivery** (`DEPLOYMENT_PACKAGE/nginx/nginx.conf`, **VERIFIED**):
  - `client_max_body_size 0` (unlimited body size at proxy layer!).
  - `/uploads/*` rewrites to `/api/assets/view/*`.
  - `/internal_uploads/` is `internal;` with `alias /usr/share/nginx/html/storage/kucet/;` and blocks script extensions (`.php`, `.pl`, `.py`, `.jsp`, `.sh`, `.cgi`).
- **Actual VPS permissions & disk space:** **NOT VERIFIED** (requires VPS SSH access). `LocalStorageProvider._writeWithFallback()` expects `chown -R 1001:1001 /var/www/kucet-storage && chmod -R 755 /var/www/kucet-storage`.

---

## 9. Existing Image-Processing Capabilities

| Library | Installed Version | Declared in `package.json`? | Runtime | Where Used | Notes |
|---|---|---|---|---|---|
| `sharp` | `0.35.5` (`libvips 8.18.7`, `exif 0.6.26`, `mozjpeg`, `webp 1.6.0`, `heif 1.23.5`) | **NO** (`optional: true` in `package-lock.json`) | Node.js | 7 files: `report/pdf`, `admission-form/pdf`, `id-cards/[rollno]/pdf`, `AdmissionFormDownloadService`, `BulkIdCardService`, `IDCardDataService`, `PaymentFraudService` | Already proven on this stack! Must be promoted to `dependencies` and added to `serverExternalPackages` in `next.config.mjs`. |
| `jimp` | `^1.6.1` | Yes | Node.js | Not imported in `src/` (only in `serverExternalPackages`) | Pure JS fallback; much slower than Sharp, lacks libvips EXIF handling. |
| HTML5 Canvas (`compressImage`) | Browser native | N/A | Browser | `admission/page.js`, `edit-profile/page.js`, `AddNewStudent.js`, `StudentAchievementModal.js`, `DevelopersClient.js` | Resizes to max 1200×1200, exports WebP `quality: 0.6`. **Does not inspect EXIF explicitly** (relies on browser decode behavior) and loses original metadata before upload. |
| OpenCV / MediaPipe / TF.js / ONNX Runtime / ImageMagick | **Not installed** | No | — | — | None present in `package.json` or lockfile search. |

### Current Transformations on Upload vs. Read
- **On upload (server-side):** **NONE** — raw bytes from Base64/FormData are written straight to disk. (**VERIFIED**)
- **On PDF/ID-card generation (read-side):** `sharp(buf, { limitInputPixels, failOn: 'truncated' })` is used in admission PDF routes; `sharp(buf).rotate().jpeg()` is used in ID card PDF/export services. (**VERIFIED**)
- **EXIF orientation normalization, resizing, cropping, compression, metadata stripping, quality checks on upload:** **All missing server-side.** (**VERIFIED**)

---

## 10. Existing Security and Validation Controls

| Control | Current Status | Gap / Finding |
|---|---|---|
| MIME allowlist | Partial | Checked in `POST /api/student/upload-photo` & `POST /api/public/admission` (`pfp` only). **Missing** in `POST /api/student/signature`, `PUT /api/staff/admission/drafts/[id]`, `POST /api/staff/admission/students`, `PUT /api/staff/admission/students/[rollno]`, `POST /api/staff/id-cards/upload-photo`, and `signature` in public admission. |
| Magic-byte / real format check | **Missing on upload** | Only checked on PDF read (`sharp.metadata().format`). Fake extension / spoofed `data:image/jpeg;base64,<svg>` can be uploaded. |
| SVG / active content blocking | **Missing on upload** | `LocalStorageProvider.upload()` explicitly maps `mimeType.includes('svg')` to `.svg`! Serving route forces `Content-Disposition: attachment` for `.svg`, which mitigates XSS on view, but SVGs should be rejected at upload for photos/signatures. |
| Upload size limit | Partial | `LocalStorageProvider` caps default folders at 1MB. Nginx has `client_max_body_size 0` (no edge cap for DoS protection). Client allows up to 15MB before browser compression. |
| Dimension / decompression-bomb limit | **Missing on upload** | No `limitInputPixels` or max width/height enforcement during upload. |
| Path traversal protection | Present | `LocalStorageProvider` generates random hex filenames; `/api/assets/view/[...path]` validates resolved path prefix with separator boundary. |
| Auth & ownership | Mostly strong | Most routes verify JWT + role/ownership. **Gap:** `GET /api/student/image/[rollno]` only checks `getAuthUser()` with no role/ownership check and returns `Cache-Control: public, max-age=86400`. |
| EXIF / metadata stripping | **Missing on upload** | GPS/camera EXIF metadata may persist on disk if a client bypasses `compressImage()`. |
| Safe replacement ordering | **Broken in 2 routes** | `POST /api/student/upload-photo` and `PUT /api/staff/admission/drafts/[id]` delete the old image **before** saving the new one. |

---

## 11. Identified Technical Gaps

1. **No unified `StudentMediaValidationService`** — 7 routes duplicate/omit validation differently.
2. **`sharp` undeclared in `package.json`** and missing from `next.config.mjs` `serverExternalPackages`.
3. **Broken `storage.uploadFile()` call** in `IDCardDataService.updateStudentPhoto()`.
4. **No server-side decoding, magic-byte validation, or decompression-bomb protection** on any upload endpoint.
5. **No EXIF auto-rotation or metadata stripping** on upload.
6. **No automated quality checks:** sideways/upside-down pixels, blurry photos, dark/overexposed photos, blank/faint/cropped/tiny signatures, missing/multiple faces are all accepted server-side.
7. **Existing `student_images` / `student_signatures` tables have no metadata/review columns** (acceptable for MVP; needed only if persistent manual-review queue is added later).
8. **Nginx `client_max_body_size 0`** exposes upload routes to oversized JSON/multipart payloads reaching Node memory.

---

## 12. ML / Model Feasibility Comparison

For **profile-photo face detection** (not identity verification or recognition):

| Option | License | Model Size | Runtime | Node.js / VPS Fit | Capabilities | Recommendation |
|---|---|---|---|---|---|---|
| **Sharp only** (no ML) | Apache-2.0 | 0 MB (already installed) | Node.js (`libvips`) | Excellent — zero new infra | Format/magic bytes, EXIF rotate, dimensions, aspect ratio, Laplacian blur proxy, luminance/contrast, blank/ink coverage, bounding-box crop check | **Required baseline** for both photos and signatures |
| **ONNX Runtime Node + UltraFace / YuNet** | Apache-2.0 / MIT | ~1.2–1.5 MB (UltraFace) / ~230 KB (YuNet) | Node.js (`onnxruntime-node`, CPU) | **Good** — runs inside Next.js container, ~100–250 MB RAM overhead, **no Python service** | Face count, bounding box, position/size ratio, edge-margin cropping, approximate landmarks (YuNet gives 5 keypoints → coarse head roll/orientation) | **Recommended server-side ML option** for Phase 3 |
| **MediaPipe Tasks Vision (Face Detector / Landmarker)** | Apache-2.0 | ~2–4 MB (WASM/TFLite) | Primarily **browser** (WASM) | Great in browser for instant pre-check; awkward in Node.js standalone Alpine | Face count, bounding box, 6 keypoints / 478 landmarks (pose & roll angle) | **Good optional client-side pre-check** paired with server validation |
| **TensorFlow.js (`@tensorflow/tfjs-node`)** | Apache-2.0 | Larger native runtime (~50–150+ MB) | Node.js | Heavy for `node:20-alpine` Docker image & build RAM | Overkill for simple face detection | **Not recommended** |
| **Separate Python microservice (OpenCV + MediaPipe)** | Apache-2.0 | Extra container (~400–800 MB) | Python HTTP service | Adds operational complexity, memory, latency, failure domain | Rich CV capabilities | **Not recommended** unless VPS benchmarks prove Node CPU is insufficient |

### Signature Validation Feasibility
- **ML is NOT required for signatures.** Deterministic image processing with `sharp` (grayscale raw pixels) reliably measures:
  - Ink-pixel ratio (blank / near-blank detection)
  - Background luminance & ink/background contrast
  - Tight ink bounding-box dimensions, coverage ratio, and aspect ratio (detects tiny or vertically rotated signatures)
  - Edge-touching ink density (detects cropped signatures)
  - High-frequency noise / background clutter indicators
- Biometric signature authentication / handwriting recognition is explicitly out of scope.

### Automatic Rotation Feasibility
1. **EXIF orientation tag present (2–8):** Safe to auto-correct automatically with `sharp(buf).rotate()` (returns `AUTO_CORRECT`).
2. **Pixels rotated, EXIF missing:**
   - For **photos**, coarse face-landmark orientation (e.g., eye line vs. mouth in YuNet) can *suggest* rotation or flag `RETRY` — avoid silently rotating uncertain photos.
   - For **signatures**, aspect ratio (`height > width * 1.5`) can flag `RETRY` and prompt the student to rotate manually; never blindly auto-rotate.
3. **Ambiguous content:** Return `RETRY` or `MANUAL_REVIEW` and let the student confirm via preview/rotate UI.

---

## 13. Recommended Validation Architecture

**Hybrid (lightweight browser UX + authoritative Node.js server pipeline) — NO separate microservice:**

1. **Browser (existing `StudentPhotoGuidance.jsx`, `StudentSignatureGuidance.jsx`, `image-compressor.js`):**
   - Immediate format/size/dimension feedback, preview, optional manual 90° rotate button, and client-side WebP compression.
2. **Authoritative Server Pipeline (`src/services/media/StudentMediaValidationService.js`):**
   - Runs **before** writing to storage or DB in every upload route.
   - Uses `sharp` with `limitInputPixels: 25_000_000` (25 MP) and `failOn: 'truncated'`.
   - **Stage 1 (Security & Format):** Magic-byte decode, strict allowlist (`jpeg`, `png`, `webp`), reject SVGs/active content, cap decoded size.
   - **Stage 2 (Normalization):** `sharp.rotate()` (EXIF auto-orient), strip EXIF/ICC PII metadata, bound max dimension, encode clean WebP/JPEG.
   - **Stage 3 (Quality Heuristics):**
     - Photo: min resolution, aspect ratio, Laplacian variance blur indicator, luminance (dark/overexposed), contrast (dynamic range).
     - Signature: ink ratio (non-blank), contrast, ink bounding-box coverage, edge-touching crop check, aspect ratio orientation warning.
   - **Stage 4 (Optional ML — Phase 3):** ONNX face detector (YuNet/UltraFace) for face count (must be 1), face area ratio, centering/edge margin, coarse pose.
   - **Outcome contract:** `{ status: 'ACCEPT' | 'AUTO_CORRECT' | 'RETRY' | 'MANUAL_REVIEW', issues: [...], metrics: {...}, normalizedBuffer, mimeType, extension }`.
   - **Fail-safe rule:** Security checks (Stage 1–2) always fail **closed** (HTTP 400). If an optional ML model fails to load or times out, fall back to `MANUAL_REVIEW` rather than bypassing security checks or crashing uploads.

---

## 14. Student-Facing UX Proposal

Reuse `StudentPhotoGuidance.jsx`, `StudentSignatureGuidance.jsx`, and `UploadWarningModal.jsx` to display:
- Side-by-side original vs. normalized preview (when `AUTO_CORRECT` applies, e.g., EXIF rotation).
- Inline validation badge (`Accepted`, `Needs Rotation`, `Please Re-upload`, `Needs Manual Review`).
- Clear, plain-language messages mapped from structured issue codes (e.g., `NO_FACE`, `MULTIPLE_FACES`, `FACE_TOO_CLOSE_TO_EDGE`, `TOO_BLURRY`, `TOO_DARK`, `SIGNATURE_BLANK`, `SIGNATURE_FAINT`, `SIGNATURE_CROPPED`, `ORIENTATION_SUSPECT`).
- Simple **Rotate 90°** button and optional crop/re-upload action before submitting.
- Never silently apply aggressive crops or overwrite a student's valid existing image when validation fails.

---

## 15. Staff-Review Proposal

Minimum viable extension:
- Reuse existing staff review queues (`StudentUpdateRequestsPanel.js` for profile-update requests and `AdmissionRequestsPanel.js` for admission drafts).
- Only add DB columns if `MANUAL_REVIEW` items must persist across sessions (e.g., nullable `validation_status` enum and `validation_flags` JSON on `student_admission_drafts` and `student_profile_requests`, keeping `student_images` / `student_signatures` untouched until approved).

---

## 16. Production Performance & Security Analysis

- **VPS CPU/RAM:** **NOT VERIFIED** (VPS specs not in repo). `sharp` is already running in production PDF/ID-card routes. Adding a 230 KB–1.5 MB ONNX face model adds modest memory (~100–250 MB) and ~50–250 ms/photo on CPU; bound concurrency with a simple in-process semaphore (e.g., max 2–4 concurrent validations).
- **Alpine compatibility:** `sharp 0.35.5` is already verified in `node_modules` locally; verify `node:20-alpine` musl prebuilds for both `sharp` and `onnxruntime-node` during staging Docker build (**NOT VERIFIED**).
- **Request limits:** Keep Nginx `client_max_body_size` tight on student upload routes (e.g., 5–10 MB) while leaving bulk-import routes separate.
- **Replacement safety:** Always upload new validated image **before** deleting the old file, and delete the new file if the DB write fails.
- **Logging:** Log structured validation metrics (`status`, `issueCodes`, `durationMs`) via Pino (`@/lib/logger`); **never** log Base64 image data or PII.
- **Existing images:** Strictly untouched — validation runs only on new/replacement uploads.

---

## 17. Comprehensive Testing Matrix

### Profile Photographs
- Valid frontal portrait → `ACCEPT`
- EXIF-rotated portrait (orientation 3/6/8) → `AUTO_CORRECT`
- Pixel-rotated portrait (no EXIF) → `RETRY` (or `MANUAL_REVIEW`)
- Upside-down portrait → `RETRY`
- No face → `RETRY`
- Multiple faces → `RETRY`
- Face too small / full-body shot → `RETRY`
- Face cropped / touching edge → `RETRY`
- Blurry / out-of-focus portrait → `RETRY`
- Severely dark / overexposed portrait → `RETRY`
- Low resolution (< min px) → `RETRY`
- Invalid / corrupted file → `400` reject
- Spoofed extension (e.g., HTML/SVG renamed `.jpg`) → `400` reject
- Oversized file (> 1 MB encoded / > max pixels) → `400` reject

### Signatures
- Clear dark-ink signature on white paper → `ACCEPT`
- Blank white image → `RETRY`
- Very faint / low-contrast signature → `RETRY`
- Dark / heavily shadowed background → `RETRY`
- Cropped strokes touching image edges → `RETRY`
- Sideways / vertically rotated signature → `RETRY`
- Very small signature in large empty canvas → `RETRY`
- Excessive background noise → `RETRY` / `MANUAL_REVIEW`
- Invalid / corrupted / SVG file → `400` reject

### Regression, Security & Concurrency
- Existing admission draft submission, finalization, and bulk PDF download continue working unchanged.
- Failed validation writes **zero** files to storage and **zero** DB rows.
- Failed replacement preserves the previous valid image on disk and in DB.
- Student A cannot upload/replace Student B's photo or signature (HTTP 403).
- Unauthenticated requests return HTTP 401.
- Concurrent uploads do not race or corrupt `student_images` / `student_signatures`.

### Threshold Calibration
- Measure **False Acceptance Rate (FAR)** and **False Rejection Rate (FRR)** against a small consented, anonymized test set representing typical mobile uploads (passport photos, phone-captured paper signatures, varied lighting) before tightening hard `RETRY` thresholds. Start uncertain checks as `MANUAL_REVIEW` / warnings until calibrated.

---

## 18. Phased Implementation Roadmap

| Phase | Objective | Expected Files | Dependencies / Migrations | Risks & Rollback |
|---|---|---|---|---|
| **1. Prerequisites & Security Baseline** | Declare `sharp` (and `archiver`) in `package.json`, add `sharp` to `serverExternalPackages`, fix `IDCardDataService.updateStudentPhoto()` `storage.uploadFile()` bug, create unified Stage 1–2 validation (`magic bytes`, `limitInputPixels`, EXIF auto-orient, metadata strip, SVG rejection), fix safe delete-after-DB ordering | `package.json`, `next.config.mjs`, `src/services/identity/IDCardDataService.js`, new `src/services/media/StudentMediaValidationService.js`, upload routes (P1–P7) | None (Sharp already in lockfile). **No DB migration** | Low risk; feature flag or route-level revert |
| **2. Basic Quality Checks (Photo & Signature)** | Add Sharp-based blur, luminance, contrast, blank/ink ratio, bounding-box coverage, crop-edge, and aspect-ratio orientation checks | `StudentMediaValidationService.js`, unit tests | None. **No DB migration** | Calibrate thresholds in warn/`MANUAL_REVIEW` mode first |
| **3. Face Detection & Alignment** | Integrate lightweight ONNX face detector (YuNet/UltraFace) behind an adapter interface with concurrency cap & timeout fallback | New `src/services/media/FaceDetectionAdapter.js`, `StudentMediaValidationService.js`, `Dockerfile` (verify Alpine binary) | `onnxruntime-node` + small model (~0.2–1.5 MB). **No DB migration** | Verify Alpine musl compat in staging; fail-safe to `MANUAL_REVIEW` |
| **4. Student UX (Preview, Rotate, Clear Messages)** | Wire structured validation responses into `admission/page.js`, `edit-profile/page.js`, `AddNewStudent.js`, `ViewEditStudent.js`, `IDCardManagementHub.js` with manual 90° rotation & preview | Existing guidance components & upload pages | None | Keep client checks advisory; server stays authoritative |
| **5. Optional Staff Manual Review Queue** | Persist `MANUAL_REVIEW` flags for admission drafts & profile update requests | Schema + migration, `AdmissionRequestsPanel.js`, `StudentUpdateRequestsPanel.js` | Optional Drizzle migration (audit before migrating) | Revertible additive nullable columns |

---

## 19. Risks and Unresolved Questions

1. **VPS CPU/RAM & Disk Permissions (`NOT VERIFIED`):** Confirm available memory, CPU cores, and UID `1001:1001` ownership on `/var/www/kucet-storage`.
2. **Alpine Native Binary Compatibility (`NOT VERIFIED`):** Confirm `sharp` and any future `onnxruntime-node` package build/run cleanly in `DEPLOYMENT_PACKAGE/Dockerfile` (`node:20-alpine`).
3. **Orphaned Upload Route:** `POST /api/student/upload-photo` has no active UI caller in `src/app/` or `src/components/`. Confirm whether it is still used by external/mobile clients or should be kept in sync / deprecated.
4. **Public Cache Header on `/api/student/image/[rollno]`:** Currently lacks role/ownership scoping and uses `Cache-Control: public, max-age=86400`. Confirm if intentional or should be hardened in a separate security task.
5. **Existing `IDCardDataService.updateStudentPhoto()` bug:** Confirm runtime status of `POST /api/staff/id-cards/upload-photo` calling missing `storage.uploadFile()`.
6. **Exact policy for hard-block vs. `MANUAL_REVIEW`:** Confirm whether admission applicants with borderline blur/crop should be strictly blocked (`RETRY`) or allowed through with staff review flag.

---

## 20. Exact File Paths Relevant to Implementation

- `package.json`, `next.config.mjs`, `Dockerfile`, `DEPLOYMENT_PACKAGE/nginx/nginx.conf`
- `src/db/schema/identity.js`, `src/db/schema/registry.js`
- `src/lib/storage-config.js`, `src/lib/assets.js`, `src/lib/image-compressor.js`, `src/lib/validations/student.js`, `src/lib/asset-auth.js`
- `src/lib/providers/storage/StorageProvider.js`, `src/lib/providers/storage/LocalStorageProvider.js`, `src/lib/providers/storage/factory.js`
- `src/services/storage/MediaPromotionService.js`
- `src/services/identity/StudentService.js`, `src/services/identity/StudentProfileService.js`, `src/services/identity/IDCardDataService.js`
- `src/services/admission/AdmissionDraftFinalizeService.js`, `src/services/admission/AdmissionFormDownloadService.js`
- `src/services/finance/PaymentFraudService.js` (reference for existing `sharp` usage pattern)
- Upload APIs:
  - `src/app/api/public/admission/route.js`
  - `src/app/api/student/upload-photo/route.js`
  - `src/app/api/student/signature/route.js`
  - `src/app/api/staff/admission/drafts/[id]/route.js`
  - `src/app/api/staff/admission/students/route.js`
  - `src/app/api/staff/admission/students/[rollno]/route.js`
  - `src/app/api/staff/admission/student-requests/route.js`
  - `src/app/api/staff/id-cards/upload-photo/route.js`
- Read/Delivery APIs:
  - `src/app/api/assets/view/[...path]/route.js`
  - `src/app/api/student/image/[rollno]/route.js`
  - `src/app/api/staff/admission/bridge/students/[rollno]/photo/route.js`
  - `src/app/api/staff/admission/bridge/students/[rollno]/signature/route.js`
- UI Components:
  - `src/components/admission/StudentPhotoGuidance.jsx`
  - `src/components/admission/StudentSignatureGuidance.jsx`
  - `src/components/student/UploadWarningModal.jsx`
  - `src/app/admission/page.js`
  - `src/app/student/settings/edit-profile/page.js`
  - `src/components/staff/student-management/AddNewStudent.js`
  - `src/components/staff/student-management/ViewEditStudent.js`
  - `src/components/staff/id-cards/IDCardManagementHub.js`
  - `src/components/staff/admission/AdmissionFormDownloadModal.js`

---

## Implementation Handoff — Recommended First Phase

Start **Phase 1 (Prerequisites & Security Baseline)** immediately with zero DB migrations:
1. Explicitly add `sharp` (and `archiver`) to `package.json` `dependencies` and add `'sharp'` to `serverExternalPackages` in `next.config.mjs`.
2. Create `src/services/media/StudentMediaValidationService.js` reusing `sharp` patterns from `src/services/finance/PaymentFraudService.js` and `src/services/admission/AdmissionFormDownloadService.js` (`limitInputPixels`, `failOn: 'truncated'`, `metadata().format`, `rotate()`).
3. Fix the broken `storage.uploadFile()` call in `src/services/identity/IDCardDataService.js` to use `storage.upload()`.
4. Wire Stage 1–2 validation into all 7 upload routes (P1–P7 / S1–S5) and switch `POST /api/student/upload-photo` & `PUT /api/staff/admission/drafts/[id]` to delete old files **only after** the new upload and DB write succeed.
5. Leave `AdmissionDraftFinalizeService.js`, `AdmissionFormDownloadService.js`, `AdmissionFormDownloadModal.js`, and all existing student images/records untouched.
