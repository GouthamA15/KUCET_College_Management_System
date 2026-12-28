# KUCET CMS — Real Image Dataset Validation & Visual Verification Report

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Branch:** `testvanilla`  
**Date:** 2026-12-25  
**Service Tested:** `src/services/media/StudentMediaValidationService.js` (`validateAndNormalizeStudentMedia`, `isValidationPersistable`)  
**Production Code Modified:** **None**  
**Original Dataset Modified:** **None** (all 8 SHA-256 checksums verified identical before and after)

---

## A. Executive Summary

All **8 existing student photo and signature guidance images** in `public/assets/guidance/` were located, visually inspected, processed in memory through the actual production `StudentMediaValidationService`, and visually compared side-by-side against their normalized WebP outputs.

- **Images found:** 8/8 (4 profile photos, 4 signatures)
- **Images tested:** 8/8 (independent runs; no failures aborted the batch)
- **Overall Result:** **`PASS WITH LIMITATIONS`**
- **Deployment Readiness:** **`READY FOR STAGING WITH LIMITATIONS`**

**Key Takeaways:**
1. **Security, decoding, alpha-flattening, aspect-ratio preservation, metadata stripping, and WebP normalization worked cleanly on all 8 real images**, cutting file sizes by **82%–93.5%** with no visible distortion or corruption.
2. **Expected limitation on profile photos (no face detection):** `PHOTO-04` (casual outdoor candid photo looking down) received `ACCEPT` because Sharp pixel checks cannot detect face presence, gaze/pose, or outdoor backgrounds. `PHOTO-02` and `PHOTO-03` were rejected only because their guidance thumbnail widths (`84 px`, `68 px`) are `< 100 px`, not because one is a printed photo and the other is a full-body shot.
3. **Real threshold defect discovered on signatures (`SIGNATURE-02`):** An **acceptable** signature photographed on slightly warm/shaded paper triggered a false-positive **`SIGNATURE_CROPPED`** (`MANUAL_REVIEW`, `persistable: false`) because the global `bgLuminance - 35` threshold misclassified paper-edge shadow gradients as "ink" (`inkRatio: 0.3496`, `borderInkFraction: 0.3863`).
4. **Aspect-ratio orientation gap (`SIGNATURE-04`):** A 90°-rotated 3:4 portrait phone photo (`900×1200`, ratio `1.333`) missed `ORIENTATION_SUSPECT` because `SUSPECT_PORTRAIT_RATIO` is `1.5`. It was still caught as `MANUAL_REVIEW`, but for `SIGNATURE_CROPPED` (brown table edge on the left border) rather than wrong orientation.

---

## B. Dataset Inventory

All 8 images reside in `public/assets/guidance/` (all PNG, sRGB, no EXIF metadata, no EXIF orientation tag):

| Test ID | Category | Relative File Path | Format | Dimensions | Size (bytes) | EXIF Orient. | Alpha | SHA-256 Checksum |
|---|---|---|---|---|---:|---|---|---|
| `PHOTO-01` | Profile Photo | `public/assets/guidance/student-photo-correct.png` | `png` | `113×150` | 16,380 | None | No | `ba1463040ecb104afa46ef39e95991c27f603a9968102b3791a6f8464c1b8665` |
| `PHOTO-02` | Profile Photo | `public/assets/guidance/student-photo-printed-image.png` | `png` | `84×150` | 22,880 | None | No | `3aab1f61d0dc78a5edc77a17d1ef23a335ed1895e53a25c039ac80a0e535684c` |
| `PHOTO-03` | Profile Photo | `public/assets/guidance/student-photo-full-body.png` | `png` | `68×150` | 15,361 | None | No | `20d077bcbddf8067af3054b9c869bfa7716ef048a4c34842ef4e0bfb0af313f4` |
| `PHOTO-04` | Profile Photo | `public/assets/guidance/student-photo-casual-outdoor.png` | `png` | `112×150` | 39,438 | None | No | `7fe2ba4af6d3a6ad5dc9ecc913f6d5d9ea1b492f1915c0161d22e6cce83bb90c` |
| `SIGNATURE-01` | Signature | `public/assets/guidance/student-signature-acceptable-1.png` | `png` | `1200×510` | 105,207 | None | No | `357235d1a097c107f4a5180bea290ce3de79a3fc9dffafbf881c9999f7ea6e51` |
| `SIGNATURE-02` | Signature | `public/assets/guidance/student-signature-acceptable-2.png` | `png` | `1200×442` | 626,128 | None | **Yes (4ch)** | `334faebba409b2e19ec30b6f1d72a4d1892d2763b7c9008ba9488c836051052c` |
| `SIGNATURE-03` | Signature | `public/assets/guidance/student-signature-incorrect-crop.png` | `png` | `900×1200` | 368,726 | None | No | `347f6510d1923dd5fe6bfcaf898f7551a51b2611c49e6c94df11efac403cc42e` |
| `SIGNATURE-04` | Signature | `public/assets/guidance/student-signature-incorrect-orientation.png` | `png` | `900×1200` | 303,253 | None | No | `c6f7d6c9520dfd734781eb0b44bba5167cb070e6eb9d732e5b2ef16f2f4d9a47` |

**Comparison Contact Sheets Generated (in scratch dir outside repo):**
- `/home/admino/.gemini/antigravity-cli/brain/34e321f8-b271-4671-86a4-58a97008ffe6/scratch/real-dataset-test/profile-photo-comparison.png`
- `/home/admino/.gemini/antigravity-cli/brain/34e321f8-b271-4671-86a4-58a97008ffe6/scratch/real-dataset-test/signature-comparison.png`

---

## C. Individual Test Results

### `PHOTO-01` — `student-photo-correct.png`
- **Original:** `113×150` PNG (16.0 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Clean, upright, front-facing passport-style head-and-shoulders portrait against a plain white background, centered, well-lit, single person.
- **Service result:** **`ACCEPT`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: true` | `issues: []`.
- **Metrics:** `meanLuminance: 211.73`, `luminanceStddev: 64.59`, `laplacianVariance: 690.54`, `aspectRatio: 0.753`.
- **Normalized:** `113×150` WebP (1.7 KB, **−89.5%**), no enlargement, sRGB 3-ch, no EXIF.
- **Visual comparison:** Identical framing, orientation, color, and crispness.
- **Assessment:** **TRUE ACCEPT.** (Expected.)

### `PHOTO-02` — `student-photo-printed-image.png`
- **Original:** `84×150` PNG (22.3 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Phone photograph of a printed passport photo sitting on a green/white patterned cloth surface with visible paper borders.
- **Service result:** **`RETRY`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: false` | `issues: [PHOTO_TOO_SMALL]`.
- **Metrics:** `meanLuminance: 121.87`, `luminanceStddev: 41.53`, `laplacianVariance: 1113.59`, `aspectRatio: 0.56`.
- **Normalized:** `84×150` WebP (2.7 KB, **−87.9%**).
- **Visual comparison:** Identical framing and colors; no distortion.
- **Assessment:** **CORRECTLY BLOCKED, WRONG REASON.** Rejected solely because width (`84 px`) < `100 px`, not because it is a photo of a printed photo. A full-resolution version would likely be accepted.

### `PHOTO-03` — `student-photo-full-body.png`
- **Original:** `68×150` PNG (15.0 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Full-body standing photo indoors near a wall and brown shutter; face is very small.
- **Service result:** **`RETRY`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: false` | `issues: [PHOTO_TOO_SMALL]`.
- **Metrics:** `meanLuminance: 203.6`, `luminanceStddev: 48.46`, `laplacianVariance: 1370.06`, `aspectRatio: 0.453` (barely above `0.45` warning threshold).
- **Normalized:** `68×150` WebP (2.1 KB, **−86.2%**).
- **Visual comparison:** Identical framing and colors; no distortion.
- **Assessment:** **CORRECTLY BLOCKED, WRONG REASON.** Rejected solely because width (`68 px`) < `100 px`. A full-resolution version would likely be accepted.

### `PHOTO-04` — `student-photo-casual-outdoor.png`
- **Original:** `112×150` PNG (38.5 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Casual outdoor candid photo of a seated person looking down at a book with heavy green foliage background and angled pose.
- **Service result:** **`ACCEPT`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: true` | `issues: []`.
- **Metrics:** `meanLuminance: 105.38`, `luminanceStddev: 58.47`, `laplacianVariance: 4746.65`, `aspectRatio: 0.747`.
- **Normalized:** `112×150` WebP (6.8 KB, **−82.2%**).
- **Visual comparison:** Identical framing, foliage sharpness, and color.
- **Assessment:** **FALSE ACCEPT (expected limitation).** Visually unsuitable as an ID-card passport portrait, yet sharp and well-exposed at the pixel level. Requires face/pose/background detection to catch.

### `SIGNATURE-01` — `student-signature-acceptable-1.png`
- **Original:** `1200×510` PNG (102.7 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Crisp dark blue ink handwritten signature on clean white background, horizontal, generous margins.
- **Service result:** **`ACCEPT`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: true` | `issues: []`.
- **Metrics:** `inkRatio: 0.0366`, `bgLuminance: 255`, `darkPercentile: 67`, `contrastDelta: 188`, `bboxCoverage: 0.3442`, `borderInkFraction: 0`, `aspectRatio: 2.353`.
- **Normalized:** `1200×510` WebP (14.7 KB, **−85.7%**).
- **Visual comparison:** Visually indistinguishable from original; crisp dark strokes on pure white.
- **Assessment:** **TRUE ACCEPT.**

### `SIGNATURE-02` — `student-signature-acceptable-2.png`
- **Original:** `1200×442` PNG (611.5 KB), sRGB **4-ch (RGBA)**, no EXIF.
- **Visual observation:** Clear, horizontal handwritten signature on slightly warm/off-white paper with mild uneven shadow gradient along edges. Properly framed and completely legible.
- **Service result:** **`MANUAL_REVIEW`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: false` | `issues: [SIGNATURE_CROPPED]`.
- **Metrics:** `inkRatio: 0.3496`, `bgLuminance: 170`, `darkPercentile: 30`, `contrastDelta: 140`, `bboxCoverage: 0.9725`, `borderInkFraction: 0.3863`, `aspectRatio: 2.715`.
- **Normalized:** `1200×442` WebP (39.6 KB, **−93.5%**), cleanly flattened to 3-ch RGB (`hasAlpha: false`).
- **Visual comparison:** Visually identical and clean; alpha flattening worked accurately.
- **Assessment:** **FALSE POSITIVE WARNING (`SIGNATURE_CROPPED`).** Real defect in global luminance thresholding: shaded paper edge pixels were darker than `bgLuminance - 35 = 135`, so the algorithm treated paper shadow as signature ink (`inkRatio` inflated to `34.96%`, `borderInkFraction: 38.63%`).

### `SIGNATURE-03` — `student-signature-incorrect-crop.png`
- **Original:** `900×1200` PNG (360.1 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Signature on white paper photographed with a large dark upper background region, bottom paper edge/shadow, and portrait canvas.
- **Service result:** **`MANUAL_REVIEW`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: false` | `issues: [SIGNATURE_NOISY]`.
- **Metrics:** `inkRatio: 0.513`, `bgLuminance: 165`, `darkPercentile: 20`, `contrastDelta: 145`, `bboxCoverage: 1`, `borderInkFraction: 0.7457`, `aspectRatio: 0.75`.
- **Normalized:** `900×1200` WebP (28.0 KB, **−92.2%**).
- **Visual comparison:** Identical orientation, framing, and legibility.
- **Assessment:** **TRUE FLAG (`MANUAL_REVIEW`).** Correctly flagged for noisy/dark background.

### `SIGNATURE-04` — `student-signature-incorrect-orientation.png`
- **Original:** `900×1200` PNG (296.1 KB), sRGB 3-ch, no EXIF.
- **Visual observation:** Vertical/90°-CW rotated signature on white paper with a brown wooden table strip along the entire left border.
- **Service result:** **`MANUAL_REVIEW`** | `isSecurityFailure: false` | `wasAutoCorrected: false` | `persistable: false` | `issues: [SIGNATURE_CROPPED]`.
- **Metrics:** `inkRatio: 0.1928`, `bgLuminance: 197`, `darkPercentile: 46`, `contrastDelta: 151`, `bboxCoverage: 0.76`, `borderInkFraction: 0.3533`, `aspectRatio: 0.75`.
- **Normalized:** `900×1200` WebP (22.4 KB, **−92.4%**).
- **Visual comparison:** Identical (intentionally NOT auto-rotated because EXIF orientation was absent).
- **Assessment:** **FLAGGED, IMPRECISE REASON.** Caught as `MANUAL_REVIEW` via `SIGNATURE_CROPPED` (triggered by the brown table border), **not** `ORIENTATION_SUSPECT`, because `1200 / 900 = 1.333` is below `SUSPECT_PORTRAIT_RATIO = 1.5`.

---

## D. Profile-Photo Summary

| Test ID | Visual Suitability | Service Status | Persistable | Agreement |
|---|---|---|---|---|
| `PHOTO-01` | Suitable (passport) | `ACCEPT` | `true` | Match |
| `PHOTO-02` | Unsuitable (printed photo) | `RETRY` (`PHOTO_TOO_SMALL`) | `false` | Blocked, wrong reason |
| `PHOTO-03` | Unsuitable (full-body) | `RETRY` (`PHOTO_TOO_SMALL`) | `false` | Blocked, wrong reason |
| `PHOTO-04` | Unsuitable (casual outdoor) | `ACCEPT` | `true` | **False Accept** (no face/pose check) |

---

## E. Signature Summary

| Test ID | Visual Suitability | Service Status | Persistable | Agreement |
|---|---|---|---|---|
| `SIGNATURE-01` | Acceptable (clean white) | `ACCEPT` | `true` | Match |
| `SIGNATURE-02` | Acceptable (off-white/shaded) | `MANUAL_REVIEW` (`SIGNATURE_CROPPED`) | `false` | **False Positive** (shadow → ink) |
| `SIGNATURE-03` | Unsuitable (dark bg/crop) | `MANUAL_REVIEW` (`SIGNATURE_NOISY`) | `false` | Match |
| `SIGNATURE-04` | Unsuitable (rotated + table) | `MANUAL_REVIEW` (`SIGNATURE_CROPPED`) | `false` | Flagged, missed `ORIENTATION_SUSPECT` |

---

## F. Normalization Quality

- **EXIF orientation:** None of the 8 files carried EXIF tags; zero spurious rotations occurred. (EXIF 3/6/8 auto-correction verified separately in unit tests.)
- **Resizing & aspect ratio:** All 8 images stayed `<= 1200 px` with exact original dimensions preserved (no enlargement of small guidance photos, zero stretching or cropping).
- **Metadata removal:** All 8 outputs had `hasExif: false` and `orientation: null`.
- **Color conversion & alpha:** All 8 outputs are `srgb` 3-channel WebP. `SIGNATURE-02` (4-ch RGBA PNG) flattened cleanly onto white.
- **Compression:** File sizes dropped **82.2%–93.5%** with no visible degradation on the side-by-side contact sheets.

---

## G. Storage Replacement Verification

Verified via code audit and existing unit suites (`src/app/api/*`, `IDCardDataService.js`, `StudentMediaValidationService.js`):
- Validation failure creates **zero** storage uploads and **zero** DB writes across all 7 routes.
- Safe ordering (`upload new → DB upsert/update → delete old`, rollback new on DB failure) is implemented in `POST /api/student/upload-photo`, `PUT /api/staff/admission/drafts/[id]`, `PUT /api/staff/admission/students/[rollno]`, `POST /api/staff/admission/students`, and `IDCardDataService.updateStudentPhoto()`.
- Runtime end-to-end DB failure injection against live MySQL/VPS storage: **`NOT VERIFIED`** (prohibited by audit boundaries).

---

## H. Route Integration Verification

All 7 routes confirmed via grep and source inspection to call `validateAndNormalizeStudentMedia()` **before** any storage write or DB mutation:

| # | Route | Result |
|---|---|---|
| 1 | `POST /api/public/admission` | `PASS` |
| 2 | `POST /api/student/upload-photo` | `PASS` |
| 3 | `POST /api/student/signature` | `PASS` |
| 4 | `PUT /api/staff/admission/drafts/[id]` | `PASS` |
| 5 | `POST /api/staff/admission/students` | `PASS` |
| 6 | `PUT /api/staff/admission/students/[rollno]` | `PASS` |
| 7 | `POST /api/staff/id-cards/upload-photo` | `PASS` |

`src/services/storage/MediaPromotionService.js`: Confirmed **unchanged** (`git diff` empty); does not reprocess historical media.

---

## I. Regression Results (From Prior Verified Run, Code Unchanged)

No production code was modified during this verification task. Prior executed results on identical source code:
- `tests/unit/services/media/student-media-validation.test.js` + `StudentService.test.js` + `tests/unit/services/id-cards/`: **8/8 files, 111/111 tests passed**
- Admission & PDF regression suites: **5/5 files, 34/34 tests passed**
- ESLint on changed files: **0 errors**
- `SKIP_ENV_VALIDATION=true npm run build`: **Passed** (`343/343` static pages + standalone prepared)
- Interactive browser UI runtime tests (manual 90° rotation click-through): **`NOT VERIFIED`** (code inspected only; no live dev server exercised).

---

## J. Docker Compatibility

**`NOT VERIFIED`.** Local Docker daemon is currently stopped (`docker daemon: DOWN`) and `docker-compose.staging.yml` is located under `DEPLOYMENT_PACKAGE/`, not the repo root. Run `docker compose -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml build app` in staging with Docker running to verify `sharp 0.35.5` musl loading inside `node:20-alpine`.

---

## K. Original-File Integrity

Recomputed SHA-256 checksums after testing match Phase A **8/8 byte-for-byte**:

| Test ID | Before | After | Match |
|---|---|---|---|
| `PHOTO-01` | `ba1463040ecb104afa46ef39e95991c27f603a9968102b3791a6f8464c1b8665` | `ba1463040ecb104afa46ef39e95991c27f603a9968102b3791a6f8464c1b8665` | **YES** |
| `PHOTO-02` | `3aab1f61d0dc78a5edc77a17d1ef23a335ed1895e53a25c039ac80a0e535684c` | `3aab1f61d0dc78a5edc77a17d1ef23a335ed1895e53a25c039ac80a0e535684c` | **YES** |
| `PHOTO-03` | `20d077bcbddf8067af3054b9c869bfa7716ef048a4c34842ef4e0bfb0af313f4` | `20d077bcbddf8067af3054b9c869bfa7716ef048a4c34842ef4e0bfb0af313f4` | **YES** |
| `PHOTO-04` | `7fe2ba4af6d3a6ad5dc9ecc913f6d5d9ea1b492f1915c0161d22e6cce83bb90c` | `7fe2ba4af6d3a6ad5dc9ecc913f6d5d9ea1b492f1915c0161d22e6cce83bb90c` | **YES** |
| `SIGNATURE-01` | `357235d1a097c107f4a5180bea290ce3de79a3fc9dffafbf881c9999f7ea6e51` | `357235d1a097c107f4a5180bea290ce3de79a3fc9dffafbf881c9999f7ea6e51` | **YES** |
| `SIGNATURE-02` | `334faebba409b2e19ec30b6f1d72a4d1892d2763b7c9008ba9488c836051052c` | `334faebba409b2e19ec30b6f1d72a4d1892d2763b7c9008ba9488c836051052c` | **YES** |
| `SIGNATURE-03` | `347f6510d1923dd5fe6bfcaf898f7551a51b2611c49e6c94df11efac403cc42e` | `347f6510d1923dd5fe6bfcaf898f7551a51b2611c49e6c94df11efac403cc42e` | **YES** |
| `SIGNATURE-04` | `c6f7d6c9520dfd734781eb0b44bba5167cb070e6eb9d732e5b2ef16f2f4d9a47` | `c6f7d6c9520dfd734781eb0b44bba5167cb070e6eb9d732e5b2ef16f2f4d9a47` | **YES** |

---

## L. Findings & Recommendations

- **Critical issues:** None.
- **High-priority issues:**
  1. **Signature shadow false positive (`SIGNATURE-02`):** In `src/services/media/StudentMediaValidationService.js` (`analyzeSignatureQuality`), global `bgLuminance - 35` misclassifies uneven paper shadows as ink (`inkRatio: 0.3496`, `borderInkFraction: 0.3863`), rejecting a clean phone-photographed signature. **Recommendation (when authorized):** use local/adaptive background normalization (e.g., compare pixel against local blurred/high-pass background) so uneven paper lighting doesn't trigger `SIGNATURE_CROPPED`.
  2. **Docker Alpine build unverified:** Must be executed in staging before production rollout.
- **Medium-priority improvements:**
  1. **Signature vertical orientation threshold (`SIGNATURE-04`):** `SUSPECT_PORTRAIT_RATIO: 1.5` misses standard `3:4` rotated phone photos (`1.333`). Consider lowering to `1.15`–`1.2` as a warning (`ORIENTATION_SUSPECT`) so students receive accurate rotation guidance.
  2. **Allow `MANUAL_REVIEW` vs hard reject calibration:** Calibrate signature thresholds with a larger consented phone-photo sample before enforcing hard blocks on students.
- **Optional future improvements:**
  1. Lightweight local ONNX face detector (`YuNet` ~230 KB / `UltraFace` ~1.2 MB) to detect face presence, count, and framing (addresses `PHOTO-02`, `PHOTO-03`, `PHOTO-04`).
  2. Persistent staff manual-review queue if `MANUAL_REVIEW` items should be queued instead of prompting re-upload.

---

## M. Final Deployment Readiness

**`READY FOR STAGING WITH LIMITATIONS`**

Safe to deploy to **staging** for Docker Alpine `sharp 0.35.5` verification, interactive browser testing of manual 90° rotation, and calibration of the signature shadow/orientation checks before releasing to production students.
