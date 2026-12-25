# KUCET CMS — Targeted Signature Validation Correction Report

**Repository:** `GouthamA15/KUCET_College_Management_System`  
**Branch:** `testvanilla`  
**Date:** 2026-12-25  
**Reference:** [STUDENT_IMAGE_VALIDATION_REAL_DATASET_TEST_REPORT.md](./STUDENT_IMAGE_VALIDATION_REAL_DATASET_TEST_REPORT.md)

---

## 1. Root Cause of Both Defects

1. **False-positive `SIGNATURE_CROPPED` on `SIGNATURE-02`:**
   - The previous implementation used a single global threshold (`bgLuminance - 35 = 135`) on raw grayscale luminance.
   - Uneven paper shadows along the borders of `SIGNATURE-02` (warm/off-white phone photo) fell below `135` and were misclassified as signature ink, inflating `inkRatio` to `0.3496` and `borderInkFraction` to `0.3863` → false `SIGNATURE_CROPPED` (`MANUAL_REVIEW`, `persistable: false`).
2. **Missing `ORIENTATION_SUSPECT` on `SIGNATURE-04`:**
   - The previous rule checked only `height > width * 1.5`.
   - Standard 3:4 portrait phone photos (`900×1200`) have a ratio of `1.333`, so `SIGNATURE-04` bypassed `ORIENTATION_SUSPECT` and was flagged only for `SIGNATURE_CROPPED` (from the brown table border on the left edge).

---

## 2. Exact Source Files Changed

- `src/services/media/StudentMediaValidationService.js` (`VALIDATION_THRESHOLDS.SIGNATURE` and `analyzeSignatureQuality()`)
- `tests/unit/services/media/student-media-validation.test.js` (added 5 regression tests + updated synthetic cropped-signature SVG fixture)

No upload routes, API contracts, auth/RBAC, storage providers, DB schemas, migrations, PDF/ZIP modules, or UI files were modified.

---

## 3. Explanation of Corrected Algorithms

### A. Shadow-Aware Local Background Analysis (`SIGNATURE-02` fix)
- Estimates the smooth local paper background using `sharp(grayData).blur(15).raw()`.
- Classifies a pixel as **ink** only when it is meaningfully darker than its *local* neighborhood (`localBgData[idx] - val > 28`). Smooth paper warmth and shadow gradients cancel out near `0–10` and are no longer mistaken for ink.
- Keeps a **separate** raw dark-region check (`val < Math.min(115, bgLuminance - 55)`) to catch genuine dark background contamination and table edges (`rawDarkRatio > 0.28`, `borderRawDarkFraction > 0.45`, or `inkRatio > 0.40` → `SIGNATURE_NOISY`).
- Genuine edge-touching ink is still caught via `borderInkFraction >= 0.03` when background is not noisy/dark.

### B. Combined Orientation Detection (`SIGNATURE-04` fix)
- **Extreme portrait:** `height / width > 1.5` (when meaningful ink exists) → `ORIENTATION_SUSPECT`.
- **Rotated 3:4 phone photo:** `height / width >= 1.2` **AND** ink bounding-box orientation is vertical (`innerBboxHeightOverWidth >= 1.1` or `bboxHeightOverWidth >= 1.1`, where the inner region trims outer 15% horizontal / 10% vertical edges to reduce table-strip interference) → `ORIENTATION_SUSPECT`.
- Never silently auto-rotates based on aspect ratio; manual 90° rotation remains the correction mechanism.
- Blank portrait canvases do **not** emit `ORIENTATION_SUSPECT`.

---

## 4. Before-and-After Metrics & Statuses (All 8 Real Images)

| Test ID | Old Status | New Status | Old Issues | New Issues | Key Metric Changes |
|---|---|---|---|---|---|
| `PHOTO-01` | `ACCEPT` | `ACCEPT` | `[]` | `[]` | Unchanged (`113×150`, `meanLuminance: 211.73`) |
| `PHOTO-02` | `RETRY` | `RETRY` | `[PHOTO_TOO_SMALL]` | `[PHOTO_TOO_SMALL]` | Unchanged (`84×150`) |
| `PHOTO-03` | `RETRY` | `RETRY` | `[PHOTO_TOO_SMALL]` | `[PHOTO_TOO_SMALL]` | Unchanged (`68×150`) |
| `PHOTO-04` | `ACCEPT` | `ACCEPT` | `[]` | `[]` | Unchanged (documented non-ML limitation) |
| `SIGNATURE-01` | `ACCEPT` | **`ACCEPT`** | `[]` | `[]` | `inkRatio: 0.0366 → 0.0405`, `borderInk: 0 → 0`, `rawDark: 0.0267` |
| `SIGNATURE-02` | `MANUAL_REVIEW` | **`ACCEPT`** | `[SIGNATURE_CROPPED]` | **`[]`** | `inkRatio: 0.3496 → 0.1313`, `borderInk: 0.3863 → 0.0258`, `borderRawDark: 0.0064`, `innerBboxH/W: 0.25` |
| `SIGNATURE-03` | `MANUAL_REVIEW` | **`MANUAL_REVIEW`** | `[SIGNATURE_NOISY]` | **`[SIGNATURE_NOISY, ORIENTATION_SUSPECT]`** | `inkRatio: 0.513 → 0.337`, `rawDark: 0.4126`, `borderRawDark: 0.6669`, `innerBboxH/W: 1.514` |
| `SIGNATURE-04` | `MANUAL_REVIEW` | **`MANUAL_REVIEW`** | `[SIGNATURE_CROPPED]` | **`[SIGNATURE_CROPPED, ORIENTATION_SUSPECT]`** | `inkRatio: 0.1928 → 0.1768`, `bboxH/W: 1.563`, `innerBboxH/W: 1.267`, `borderRawDark: 0.297` |

*(Persistability: `SIGNATURE-01` & `SIGNATURE-02` = `true`; `SIGNATURE-03` & `SIGNATURE-04` = `false`.)*

---

## 5. False-Positive & False-Negative Regression Results

- **`SIGNATURE-02` false positive resolved:** Warm/shaded paper no longer triggers `SIGNATURE_CROPPED`.
- **`SIGNATURE-03` detection preserved (and strengthened):** Still flagged as `SIGNATURE_NOISY` (`rawDarkRatio: 0.4126`, `borderRawDarkFraction: 0.6669`) and now also notes `ORIENTATION_SUSPECT`.
- **`SIGNATURE-04` orientation warning resolved:** Now explicitly emits `ORIENTATION_SUSPECT` alongside `SIGNATURE_CROPPED`.
- **Synthetic regressions verified:**
  - Warm/off-white shaded paper gradient → `ACCEPT`.
  - Rotated 3:4 portrait phone signature → `MANUAL_REVIEW` with `ORIENTATION_SUSPECT`.
  - Blank portrait canvas → `RETRY` (`SIGNATURE_BLANK`), no false `ORIENTATION_SUSPECT`.
  - Square canvas with horizontal signature → no false `ORIENTATION_SUSPECT`.
  - Genuine ink touching borders → `SIGNATURE_CROPPED`.
  - Dark noisy background → `SIGNATURE_NOISY`.

---

## 6. Visual Comparison Sheet Paths

- `/home/admino/.gemini/antigravity-cli/brain/34e321f8-b271-4671-86a4-58a97008ffe6/scratch/real-dataset-test/profile-photo-comparison.png`
- `/home/admino/.gemini/antigravity-cli/brain/34e321f8-b271-4671-86a4-58a97008ffe6/scratch/real-dataset-test/signature-comparison.png`

Both sheets were visually inspected after re-running; `SIGNATURE-02` renders cleanly flattened from RGBA PNG to RGB WebP (611.5 KB → 39.6 KB) with crisp ink and no artifacts.

---

## 7. Unit Test, Lint, and Build Results

- **Unit suite (`tests/unit/services/media/student-media-validation.test.js`):** **`28/28` passed** (2.93s).
- **Broader regression run** (`StudentService`, `id-cards/`, `admission-token-single-use`, `admission-email-otp`, `student-profile-mobile-edit`, `admission-reference-id`, `student-admission-report-pdf`): **12/12 other test files passed (100%)**.
- **ESLint** (`StudentMediaValidationService.js`, `student-media-validation.test.js`): **`0` errors, `0` warnings**.
- **Production build** (`SKIP_ENV_VALIDATION=true npm run build`): **Passed** (`343/343` static pages + standalone prepared).

---

## 8. Docker Compatibility

**`NOT VERIFIED`.** Local Docker daemon is stopped (`docker daemon: DOWN`). Run `docker compose -f DEPLOYMENT_PACKAGE/docker-compose.staging.yml build app` in staging to verify `sharp 0.35.5` musl loading inside `node:20-alpine`.

---

## 9. Original-File SHA-256 Integrity Verification

All 8 files in `public/assets/guidance/` match their Phase A baseline checksums **byte-for-byte** (8/8 identical):

- `PHOTO-01`: `ba1463040ecb104afa46ef39e95991c27f603a9968102b3791a6f8464c1b8665` ✅
- `PHOTO-02`: `3aab1f61d0dc78a5edc77a17d1ef23a335ed1895e53a25c039ac80a0e535684c` ✅
- `PHOTO-03`: `20d077bcbddf8067af3054b9c869bfa7716ef048a4c34842ef4e0bfb0af313f4` ✅
- `PHOTO-04`: `7fe2ba4af6d3a6ad5dc9ecc913f6d5d9ea1b492f1915c0161d22e6cce83bb90c` ✅
- `SIGNATURE-01`: `357235d1a097c107f4a5180bea290ce3de79a3fc9dffafbf881c9999f7ea6e51` ✅
- `SIGNATURE-02`: `334faebba409b2e19ec30b6f1d72a4d1892d2763b7c9008ba9488c836051052c` ✅
- `SIGNATURE-03`: `347f6510d1923dd5fe6bfcaf898f7551a51b2611c49e6c94df11efac403cc42e` ✅
- `SIGNATURE-04`: `c6f7d6c9520dfd734781eb0b44bba5167cb070e6eb9d732e5b2ef16f2f4d9a47` ✅

---

## 10. Remaining Limitations

1. **No face detection** — `PHOTO-04` (casual outdoor candid photo) remains an acknowledged false accept until an optional face-detection phase is approved.
2. **Docker Alpine build unverified** locally (daemon stopped).
3. **Interactive browser UI tests** (manual 90° rotate click-through) should be performed in staging.

---

## 11. Final Recommendation

**`READY FOR STAGING WITH LIMITATIONS`**
