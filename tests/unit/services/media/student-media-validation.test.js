import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';
import {
  validateAndNormalizeStudentMedia,
  buildValidationErrorPayload,
  isValidationPersistable,
  toNormalizedDataUri,
  MEDIA_STATUS,
  MEDIA_ISSUE_CODES,
} from '@/services/media/StudentMediaValidationService';

/**
 * Generates a realistic synthetic portrait-like test buffer with strong contrast and sharp edges.
 */
async function makeSyntheticPortrait({ width = 300, height = 400, bg = '#dce6f2', format = 'jpeg', orientation = null } = {}) {
  const svg = Buffer.from(`
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="${bg}"/>
      <ellipse cx="${width / 2}" cy="${height * 0.36}" rx="${width * 0.22}" ry="${height * 0.19}" fill="#c68642" stroke="#3b2615" stroke-width="3"/>
      <circle cx="${width * 0.42}" cy="${height * 0.33}" r="${width * 0.03}" fill="#111111"/>
      <circle cx="${width * 0.58}" cy="${height * 0.33}" r="${width * 0.03}" fill="#111111"/>
      <rect x="${width * 0.43}" y="${height * 0.43}" width="${width * 0.14}" height="${height * 0.025}" fill="#5c2c16"/>
      <path d="M ${width * 0.2} ${height} Q ${width * 0.5} ${height * 0.56} ${width * 0.8} ${height} Z" fill="#1e3a5f" stroke="#0f172a" stroke-width="3"/>
      <rect x="${width * 0.1}" y="${height * 0.05}" width="${width * 0.8}" height="${height * 0.04}" fill="#ffffff"/>
    </svg>
  `);

  let pipeline = sharp(svg).resize(width, height);
  if (format === 'jpeg') {
    pipeline = pipeline.jpeg({ quality: 92 });
  } else if (format === 'png') {
    pipeline = pipeline.png();
  } else if (format === 'webp') {
    pipeline = pipeline.webp({ quality: 92 });
  }

  if (orientation) {
    pipeline = pipeline.withMetadata({ orientation });
  }

  return pipeline.toBuffer();
}

/**
 * Generates a synthetic handwritten signature image on a white background.
 */
async function makeSyntheticSignature({
  width = 400,
  height = 140,
  bg = '#ffffff',
  stroke = '#111827',
  strokeWidth = 4,
  pathD = 'M 50 90 C 90 25, 130 120, 170 60 C 200 30, 240 110, 290 55 C 320 40, 340 95, 360 75',
  format = 'png',
} = {}) {
  const svg = Buffer.from(`
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="${bg}"/>
      <path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round"/>
    </svg>
  `);

  let pipeline = sharp(svg).resize(width, height);
  if (format === 'png') pipeline = pipeline.png();
  else if (format === 'jpeg') pipeline = pipeline.jpeg({ quality: 92 });
  else pipeline = pipeline.webp({ quality: 92 });
  return pipeline.toBuffer();
}

describe('StudentMediaValidationService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Stage 1 — File security and decoding', () => {
    it('accepts valid JPEG, PNG, and WebP photographs', async () => {
      for (const fmt of ['jpeg', 'png', 'webp']) {
        const buf = await makeSyntheticPortrait({ format: fmt });
        const result = await validateAndNormalizeStudentMedia(buf, { type: 'photo', source: 'unit_test' });
        expect(result.isSecurityFailure).toBe(false);
        expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
        expect(result.mimeType).toBe('image/webp');
        expect(result.extension).toBe('webp');
        expect(Buffer.isBuffer(result.normalizedBuffer)).toBe(true);
        const meta = await sharp(result.normalizedBuffer).metadata();
        expect(meta.hasAlpha).toBe(false);
        expect(isValidationPersistable(result)).toBe(true);
      }
    });

    it('rejects SVG disguised as image/jpeg data URI', async () => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><script>alert(1)</script></svg>';
      const spoofedDataUri = `data:image/jpeg;base64,${Buffer.from(svg).toString('base64')}`;
      const result = await validateAndNormalizeStudentMedia(spoofedDataUri, { type: 'photo' });

      expect(result.isSecurityFailure).toBe(true);
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT);
      expect(result.normalizedBuffer).toBeNull();
      expect(isValidationPersistable(result)).toBe(false);
    });

    it('rejects SVG MIME type declared in data URI', async () => {
      const svgUri = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`;
      const result = await validateAndNormalizeStudentMedia(svgUri, { type: 'signature' });

      expect(result.isSecurityFailure).toBe(true);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT);
    });

    it('rejects invalid Base64 and malformed data URIs', async () => {
      const result = await validateAndNormalizeStudentMedia('not-a-valid-data-uri', { type: 'photo' });
      expect(result.isSecurityFailure).toBe(true);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.INVALID_DATA_URI);
    });

    it('rejects corrupted binary content', async () => {
      const garbage = Buffer.from('this is definitely not a valid raster image file header');
      const result = await validateAndNormalizeStudentMedia(garbage, { type: 'photo' });
      expect(result.isSecurityFailure).toBe(true);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED);
    });

    it('rejects truncated JPEG buffer', async () => {
      const validJpeg = await makeSyntheticPortrait({ format: 'jpeg' });
      const truncated = validJpeg.subarray(0, Math.floor(validJpeg.length * 0.35));
      const result = await validateAndNormalizeStudentMedia(truncated, { type: 'photo' });
      expect(result.isSecurityFailure).toBe(true);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED);
    });

    it('rejects oversized uploads exceeding 1 MB', async () => {
      const oversized = Buffer.alloc(1024 * 1024 + 10, 0xaa);
      const result = await validateAndNormalizeStudentMedia(oversized, { type: 'photo' });
      expect(result.isSecurityFailure).toBe(true);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.IMAGE_TOO_LARGE);
    });

    it('rejects images exceeding maximum dimension limit', async () => {
      const huge = await sharp({
        create: { width: 6500, height: 100, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .webp({ lossless: true })
        .toBuffer();

      const result = await validateAndNormalizeStudentMedia(huge, { type: 'photo' });
      expect(result.isSecurityFailure).toBe(true);
      expect(result.issues[0].code).toBe(MEDIA_ISSUE_CODES.IMAGE_DIMENSIONS_TOO_LARGE);
    });

    it('formats safe validation error payload without exposing raw buffers', async () => {
      const result = await validateAndNormalizeStudentMedia('bad-uri', { type: 'photo' });
      const payload = buildValidationErrorPayload(result, 'Photograph');
      expect(payload).toMatchObject({
        validationStatus: MEDIA_STATUS.RETRY,
        isSecurityFailure: true,
        code: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
      });
      expect(payload.error).toBeTruthy();
      expect(Array.isArray(payload.issues)).toBe(true);
    });

    it('serializes normalized buffer to canonical data URI', async () => {
      const buf = await makeSyntheticPortrait({ format: 'png' });
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'photo' });
      const dataUri = toNormalizedDataUri(result);
      expect(dataUri.startsWith('data:image/webp;base64,')).toBe(true);
    });
  });

  describe('Stage 2 — EXIF orientation normalization & metadata stripping', () => {
    it('auto-corrects EXIF orientation 3, 6, and 8 and strips metadata', async () => {
      const orient3 = await makeSyntheticPortrait({ width: 300, height: 400, orientation: 3 });
      const res3 = await validateAndNormalizeStudentMedia(orient3, { type: 'photo' });
      expect(res3.wasAutoCorrected).toBe(true);
      expect(res3.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(res3.width).toBe(300);
      expect(res3.height).toBe(400);
      const meta3 = await sharp(res3.normalizedBuffer).metadata();
      expect(meta3.orientation).toBeUndefined();

      const orient6 = await makeSyntheticPortrait({ width: 300, height: 400, orientation: 6 });
      const res6 = await validateAndNormalizeStudentMedia(orient6, { type: 'photo' });
      expect(res6.wasAutoCorrected).toBe(true);
      expect(res6.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(res6.width).toBe(400);
      expect(res6.height).toBe(300);

      const orient8 = await makeSyntheticPortrait({ width: 300, height: 400, orientation: 8 });
      const res8 = await validateAndNormalizeStudentMedia(orient8, { type: 'photo' });
      expect(res8.wasAutoCorrected).toBe(true);
      expect(res8.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(res8.width).toBe(400);
      expect(res8.height).toBe(300);
    });
  });

  describe('Stage 3 — Profile photograph quality checks', () => {
    it('rejects low-resolution photograph', async () => {
      const small = await makeSyntheticPortrait({ width: 60, height: 80 });
      const result = await validateAndNormalizeStudentMedia(small, { type: 'photo' });
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.PHOTO_TOO_SMALL)).toBe(true);
    });

    it('rejects completely blank/empty photograph', async () => {
      const blank = await sharp({
        create: { width: 300, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .jpeg()
        .toBuffer();
      const result = await validateAndNormalizeStudentMedia(blank, { type: 'photo' });
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.PHOTO_EMPTY)).toBe(true);
    });

    it('rejects excessively dark photograph', async () => {
      const dark = await sharp({
        create: { width: 300, height: 400, channels: 3, background: { r: 8, g: 8, b: 10 } },
      })
        .composite([
          {
            input: await sharp({
              create: { width: 100, height: 100, channels: 3, background: { r: 30, g: 30, b: 35 } },
            }).png().toBuffer(),
            left: 100,
            top: 120,
          },
        ])
        .jpeg()
        .toBuffer();
      const result = await validateAndNormalizeStudentMedia(dark, { type: 'photo' });
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.PHOTO_TOO_DARK)).toBe(true);
    });

    it('rejects excessively bright / overexposed photograph', async () => {
      const bright = await sharp({
        create: { width: 300, height: 400, channels: 3, background: { r: 252, g: 252, b: 252 } },
      })
        .composite([
          {
            input: await sharp({
              create: { width: 120, height: 150, channels: 3, background: { r: 220, g: 220, b: 220 } },
            }).png().toBuffer(),
            left: 90,
            top: 100,
          },
        ])
        .jpeg()
        .toBuffer();
      const result = await validateAndNormalizeStudentMedia(bright, { type: 'photo' });
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.PHOTO_TOO_BRIGHT)).toBe(true);
    });

    it('flags heavily blurred photograph', async () => {
      const sharpPortrait = await makeSyntheticPortrait();
      const blurred = await sharp(sharpPortrait).blur(12).jpeg({ quality: 85 }).toBuffer();
      const result = await validateAndNormalizeStudentMedia(blurred, { type: 'photo' });
      expect([MEDIA_STATUS.RETRY, MEDIA_STATUS.MANUAL_REVIEW]).toContain(result.status);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.PHOTO_TOO_BLURRY)).toBe(true);
    });
  });

  describe('Stage 4 — Signature quality checks', () => {
    it('accepts a clear dark-ink handwritten signature on white background as transparent PNG', async () => {
      const sig = await makeSyntheticSignature();
      const result = await validateAndNormalizeStudentMedia(sig, { type: 'signature' });
      expect(result.isSecurityFailure).toBe(false);
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.mimeType).toBe('image/png');
      expect(result.extension).toBe('png');
      expect(isValidationPersistable(result)).toBe(true);
      expect(toNormalizedDataUri(result).startsWith('data:image/png;base64,')).toBe(true);

      const meta = await sharp(result.normalizedBuffer).metadata();
      expect(meta.format).toBe('png');
      expect(meta.hasAlpha).toBe(true);

      // Verify corner paper pixel is fully transparent (alpha === 0) and ink strokes exist (alpha > 200)
      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      expect(rgba[3]).toBe(0); // top-left corner paper pixel
      let opaqueInkPixels = 0;
      for (let i = 3; i < rgba.length; i += info.channels) {
        if (rgba[i] > 200) opaqueInkPixels++;
      }
      expect(opaqueInkPixels).toBeGreaterThan(100);
    });

    it('rejects a blank white signature image', async () => {
      const blank = await sharp({
        create: { width: 400, height: 140, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();
      const result = await validateAndNormalizeStudentMedia(blank, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.SIGNATURE_BLANK)).toBe(true);
    });

    it('flags a very faint low-contrast signature', async () => {
      const faint = await makeSyntheticSignature({ bg: '#f8f8f8', stroke: '#e2e2e2', strokeWidth: 2 });
      const result = await validateAndNormalizeStudentMedia(faint, { type: 'signature' });
      expect([MEDIA_STATUS.RETRY, MEDIA_STATUS.MANUAL_REVIEW]).toContain(result.status);
      expect(
        result.issues.some((i) =>
          [MEDIA_ISSUE_CODES.SIGNATURE_BLANK, MEDIA_ISSUE_CODES.SIGNATURE_TOO_FAINT, MEDIA_ISSUE_CODES.SIGNATURE_LOW_CONTRAST].includes(i.code)
        )
      ).toBe(true);
    });

    it('flags a tiny signature within a large blank canvas', async () => {
      const tiny = await makeSyntheticSignature({
        width: 400,
        height: 140,
        strokeWidth: 2,
        pathD: 'M 190 70 C 195 65, 200 75, 205 68',
      });
      const result = await validateAndNormalizeStudentMedia(tiny, { type: 'signature' });
      expect([MEDIA_STATUS.RETRY, MEDIA_STATUS.MANUAL_REVIEW]).toContain(result.status);
      expect(
        result.issues.some((i) =>
          [MEDIA_ISSUE_CODES.SIGNATURE_BLANK, MEDIA_ISSUE_CODES.SIGNATURE_TOO_FAINT, MEDIA_ISSUE_CODES.SIGNATURE_TOO_SMALL].includes(i.code)
        )
      ).toBe(true);
    });

    it('handles a cropped signature touching image boundaries safely', async () => {
      const cropped = await makeSyntheticSignature({
        width: 400,
        height: 140,
        strokeWidth: 12,
        pathD: 'M 0 0 L 140 12 M 260 138 L 400 128 M 0 70 C 100 0, 200 140, 400 70',
      });
      const result = await validateAndNormalizeStudentMedia(cropped, { type: 'signature' });
      expect(result.isSecurityFailure).toBe(false);
      expect([MEDIA_STATUS.AUTO_CORRECT, MEDIA_STATUS.MANUAL_REVIEW]).toContain(result.status);
    });

    it('auto-rotates a vertically oriented signature to horizontal AUTO_CORRECT', async () => {
      const vertical = await makeSyntheticSignature({
        width: 140,
        height: 400,
        pathD: 'M 70 40 C 30 120, 110 200, 70 300 C 50 330, 90 360, 70 375',
      });
      const result = await validateAndNormalizeStudentMedia(vertical, { type: 'signature' });
      expect(result.metrics.autoRotated90).toBe(true);
      expect(result.width).toBeGreaterThan(result.height);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.ORIENTATION_CORRECTED)).toBe(true);
    });

    it('flags an excessively noisy/dark signature image', async () => {
      const noisy = await sharp({
        create: { width: 400, height: 140, channels: 3, background: { r: 240, g: 240, b: 240 } },
      })
        .composite([
          {
            input: await sharp({
              create: { width: 320, height: 110, channels: 3, background: { r: 20, g: 20, b: 20 } },
            }).png().toBuffer(),
            left: 40,
            top: 15,
          },
        ])
        .png()
        .toBuffer();
      const result = await validateAndNormalizeStudentMedia(noisy, { type: 'signature' });
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.SIGNATURE_NOISY)).toBe(true);
    });

    it('accepts a clear signature on warm/off-white paper with smooth uneven shadow gradient', async () => {
      const svg = Buffer.from(`
        <svg width="600" height="220" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="paperShadow" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#a8a59e"/>
              <stop offset="50%" stop-color="#d8d4ca"/>
              <stop offset="100%" stop-color="#c4c0b6"/>
            </linearGradient>
          </defs>
          <rect width="100%" height="100%" fill="url(#paperShadow)"/>
          <path d="M 60 140 C 120 40, 180 180, 260 95 C 330 40, 410 175, 520 110" fill="none" stroke="#1b1f3b" stroke-width="6" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.SIGNATURE_CROPPED)).toBe(false);
    });

    it('auto-rotates a rotated 3:4 portrait phone image containing vertical signature strokes', async () => {
      const svg = Buffer.from(`
        <svg width="900" height="1200" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#ecebe6"/>
          <path d="M 450 180 C 310 360, 580 540, 420 740 C 340 860, 520 960, 440 1040" fill="none" stroke="#1e293b" stroke-width="22" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.metrics.autoRotated90).toBe(true);
      expect(result.width).toBeGreaterThan(result.height);
    });

    it('does not flag ORIENTATION_SUSPECT on a blank portrait signature canvas', async () => {
      const blankPortrait = await sharp({
        create: { width: 300, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();
      const result = await validateAndNormalizeStudentMedia(blankPortrait, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.RETRY);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.SIGNATURE_BLANK)).toBe(true);
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.ORIENTATION_SUSPECT)).toBe(false);
    });

    it('does not flag ORIENTATION_SUSPECT on a square canvas with horizontal signature', async () => {
      const square = await makeSyntheticSignature({
        width: 400,
        height: 400,
        pathD: 'M 40 200 C 120 150, 220 240, 360 190',
      });
      const result = await validateAndNormalizeStudentMedia(square, { type: 'signature' });
      expect(result.issues.some((i) => i.code === MEDIA_ISSUE_CODES.ORIENTATION_SUSPECT)).toBe(false);
    });

    it('detects real-dataset SIGNATURE-01..04 expectations accurately', async () => {
      const fs = await import('fs');
      const sig1 = await validateAndNormalizeStudentMedia(fs.readFileSync('public/assets/guidance/student-signature-acceptable-1.png'), { type: 'signature' });
      const sig2 = await validateAndNormalizeStudentMedia(fs.readFileSync('public/assets/guidance/student-signature-acceptable-2.png'), { type: 'signature' });
      const sig3 = await validateAndNormalizeStudentMedia(fs.readFileSync('public/assets/guidance/student-signature-incorrect-crop.png'), { type: 'signature' });
      const sig4 = await validateAndNormalizeStudentMedia(fs.readFileSync('public/assets/guidance/student-signature-incorrect-orientation.png'), { type: 'signature' });

      expect(sig1.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(sig2.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(sig2.issues.some((i) => i.code === MEDIA_ISSUE_CODES.SIGNATURE_CROPPED)).toBe(false);
      expect(sig3.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(sig3.metrics.clutterRemoved).toBe(true);
      expect(sig3.metrics.autoDeskewed).toBe(true);
      expect(Math.abs(sig3.metrics.thetaAfter)).toBeLessThan(2.5);
      expect(sig3.width / sig3.height).toBeGreaterThanOrEqual(3.0);
      expect(sig4.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(sig4.metrics.autoRotated90).toBe(true);
      expect(sig4.metrics.clutterRemoved).toBe(true);
      expect(Math.abs(sig4.metrics.thetaAfter)).toBeLessThan(2.5);
      expect(sig4.width / sig4.height).toBeGreaterThanOrEqual(1.9);
    });

    it('removes faint low-opacity gray smudge far above signature and crops tightly', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="500" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <ellipse cx="140" cy="70" rx="55" ry="22" fill="#d5d5d5" opacity="0.9"/>
          <path d="M 140 340 C 220 280, 320 390, 420 330 C 510 290, 600 385, 680 335" fill="none" stroke="#1e293b" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(isValidationPersistable(result)).toBe(true);
      expect(result.width / result.height).toBeGreaterThanOrEqual(2.5);
    });

    it('removes dark top/bottom border bands and tightly crops signature as AUTO_CORRECT', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="500" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <rect x="0" y="0" width="800" height="65" fill="#18181b"/>
          <rect x="0" y="435" width="800" height="65" fill="#18181b"/>
          <path d="M 160 270 C 230 190, 310 310, 410 240 C 490 200, 560 300, 640 245" fill="none" stroke="#1e293b" stroke-width="8" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.wasAutoCorrected).toBe(true);
      expect(isValidationPersistable(result)).toBe(true);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.height).toBeLessThan(320);

      // Top and bottom outer border rows must be fully transparent (zero clutter)
      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let borderOpaque = 0;
      for (let x = 0; x < info.width; x++) {
        if (rgba[x * 4 + 3] > 0) borderOpaque++;
        if (rgba[((info.height - 1) * info.width + x) * 4 + 3] > 0) borderOpaque++;
      }
      expect(borderOpaque).toBe(0);
    });

    it('deskews a tilted elongated signature (~15 degrees) as AUTO_CORRECT', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="450" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f8fafc"/>
          <g transform="rotate(-15 400 225)">
            <path d="M 120 230 C 190 170, 260 270, 340 215 C 420 175, 510 265, 670 220" fill="none" stroke="#0f172a" stroke-width="14" stroke-linecap="round"/>
          </g>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.metrics.autoDeskewed).toBe(true);
      expect(Math.abs(result.metrics.deskewAngleDeg)).toBeGreaterThanOrEqual(8);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);
      expect(isValidationPersistable(result)).toBe(true);
    });

    it('rotates a 90-degree vertical signature with left table strip to horizontal AUTO_CORRECT', async () => {
      const svg = Buffer.from(`
        <svg width="600" height="800" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f3f4f6"/>
          <rect x="0" y="0" width="85" height="800" fill="#5c3a21"/>
          <path d="M 320 140 C 260 230, 380 340, 315 440 C 275 520, 365 600, 310 660" fill="none" stroke="#1e293b" stroke-width="10" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.metrics.autoRotated90).toBe(true);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.width).toBeGreaterThan(result.height);
      expect(isValidationPersistable(result)).toBe(true);
    });

    it('preserves 100% opaque interiors in thick stroke junctions on shaded paper (no holes)', async () => {
      const svg = Buffer.from(`
        <svg width="400" height="160" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="shade" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#aba79f"/>
              <stop offset="100%" stop-color="#d2cec4"/>
            </linearGradient>
          </defs>
          <rect width="100%" height="100%" fill="url(#shade)"/>
          <line x1="120" y1="80" x2="280" y2="80" stroke="#182040" stroke-width="26"/>
          <line x1="200" y1="20" x2="200" y2="140" stroke="#182040" stroke-width="26"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.mimeType).toBe('image/png');

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      // Corner shaded paper must be fully transparent
      expect(rgba[3]).toBe(0);
      // Center of the thick junction must be solid opaque (alpha >= 240)
      const cx = Math.floor(info.width / 2);
      const cy = Math.floor(info.height / 2);
      for (let y = cy - 8; y <= cy + 8; y++) {
        for (let x = cx - 8; x <= cx + 8; x++) {
          const alpha = rgba[(y * info.width + x) * info.channels + 3];
          expect(alpha).toBeGreaterThanOrEqual(240);
        }
      }
    });

    it('preserves light-pressure blue-ink strokes on warm shaded paper while removing background', async () => {
      const svg = Buffer.from(`
        <svg width="400" height="160" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="warmPaper" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#b5b1a8"/>
              <stop offset="100%" stop-color="#d4d0c7"/>
            </linearGradient>
          </defs>
          <rect width="100%" height="100%" fill="url(#warmPaper)"/>
          <line x1="60" y1="80" x2="340" y2="80" stroke="#7d87a8" stroke-width="6"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.mimeType).toBe('image/png');

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      // Both shaded paper corners must be 100% transparent
      expect(rgba[3]).toBe(0);
      expect(rgba[((info.height - 1) * info.width + (info.width - 1)) * info.channels + 3]).toBe(0);
      // Center of the light-pressure blue stroke must remain opaque (alpha >= 200)
      const cx = Math.floor(info.width / 2);
      const cy = Math.floor(info.height / 2);
      const midAlpha = rgba[(cy * info.width + cx) * info.channels + 3];
      expect(midAlpha).toBeGreaterThanOrEqual(200);
    });

    it('removes detached fold hairlines & dust specks and centers signature symmetrically', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="500" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f6f6f4"/>
          <line x1="250" y1="60" x2="410" y2="120" stroke="#cfcfcf" stroke-width="5" stroke-linecap="round"/>
          <circle cx="710" cy="80" r="4" fill="#334155"/>
          <path d="M 180 410 C 260 355, 360 440, 460 390 C 540 360, 620 430, 690 395" fill="none" stroke="#1e293b" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(isValidationPersistable(result)).toBe(true);
      expect(result.width / result.height).toBeGreaterThanOrEqual(2.5);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let minX = info.width;
      let maxX = -1;
      let minY = info.height;
      let maxY = -1;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          if (rgba[(y * info.width + x) * info.channels + 3] >= 24) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const leftMargin = minX;
      const rightMargin = info.width - 1 - maxX;
      const topMargin = minY;
      const bottomMargin = info.height - 1 - maxY;
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(2);
      expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(2);
    });

    it('removes detached solid corner blotch before PCA and caps deskew at ±25° on a 38-degree tilted signature', async () => {
      const svg = Buffer.from(`
        <svg width="900" height="650" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <rect x="780" y="530" width="60" height="55" rx="8" fill="#5c3a21"/>
          <g transform="rotate(-38 380 300)">
            <path d="M 140 305 C 220 265, 310 340, 390 295 C 470 260, 560 335, 620 298" fill="none" stroke="#1e293b" stroke-width="18" stroke-linecap="round"/>
          </g>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(isValidationPersistable(result)).toBe(true);
      // With gentle deskew capped strictly at ±25°, a 38° slope is never twisted wildly
      expect(Math.abs(result.metrics.deskewAngleDeg)).toBeLessThanOrEqual(25);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      // Corner blotch must be completely gone (no opaque brown pixels in bottom-right)
      let brownCount = 0;
      let minX = info.width;
      let maxX = -1;
      let minY = info.height;
      let maxY = -1;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          const idx = (y * info.width + x) * info.channels;
          const r = rgba[idx];
          const g = rgba[idx + 1];
          const b = rgba[idx + 2];
          const a = rgba[idx + 3];
          if (a >= 24) {
            if (r > 70 && r > b + 20 && r > g + 10) brownCount++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      expect(brownCount).toBe(0);
      expect(Math.abs(minX - (info.width - 1 - maxX))).toBeLessThanOrEqual(2);
      expect(Math.abs(minY - (info.height - 1 - maxY))).toBeLessThanOrEqual(2);
    });

    it('removes embossed low-contrast paper indentations and keeps horizontal signature level', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="450" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <path d="M 160 320 C 260 220, 420 390, 620 260" fill="none" stroke="#d9d6cf" stroke-width="10" stroke-linecap="round"/>
          <path d="M 140 160 C 230 120, 340 190, 450 155 C 550 130, 620 185, 670 158" fill="none" stroke="#1e293b" stroke-width="12" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(isValidationPersistable(result)).toBe(true);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);
      expect(result.width / result.height).toBeGreaterThanOrEqual(2.8);
    });

    it('removes interior dark notebook L-frame shadow and crops tightly around signature', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="550" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f5f4f0"/>
          <path d="M 90 120 L 90 480 L 720 480" fill="none" stroke="#2f2a26" stroke-width="24" stroke-linecap="square"/>
          <path d="M 220 280 C 290 220, 380 320, 460 265 C 530 230, 600 310, 650 270" fill="none" stroke="#1e293b" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.width / result.height).toBeGreaterThanOrEqual(2.5);
      expect(result.height).toBeLessThan(260);
    });

    it('suppresses pink ruled notebook lines while preserving dark crossing pen strokes', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="400" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f7f5f2"/>
          <rect x="0" y="120" width="800" height="6" fill="#d97b93"/>
          <rect x="0" y="260" width="800" height="6" fill="#d97b93"/>
          <path d="M 160 110 L 160 275 M 160 110 L 220 110 M 260 210 C 310 130, 360 260, 420 190 C 480 140, 540 275, 610 195" fill="none" stroke="#1a2442" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(isValidationPersistable(result)).toBe(true);
      expect(result.metrics.clutterRemoved).toBe(true);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let pinkPixels = 0;
      let bluePixels = 0;
      for (let i = 0; i < info.width * info.height; i++) {
        const idx = i * info.channels;
        if (rgba[idx + 3] >= 24) {
          if (rgba[idx] - rgba[idx + 1] >= 20 && rgba[idx] >= rgba[idx + 2]) pinkPixels++;
          if (rgba[idx + 2] > rgba[idx]) bluePixels++;
        }
      }
      expect(pinkPixels).toBe(0);
      expect(bluePixels).toBeGreaterThan(2000);
    });

    it('suppresses tilted (3°) pink ruled notebook lines without deleting crossing letters or descenders', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="420" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f8f5f2"/>
          <g transform="rotate(3 400 210)">
            <rect x="-40" y="135" width="880" height="5" fill="#dc7d96"/>
            <rect x="-40" y="255" width="880" height="5" fill="#dc7d96"/>
          </g>
          <!-- Left: L. / Middle: J crossing top line / Right: cursive agan crossing bottom line with descender -->
          <path d="M 110 140 L 110 245 L 155 245" fill="none" stroke="#18224a" stroke-width="11" stroke-linecap="round"/>
          <circle cx="178" cy="240" r="6" fill="#18224a"/>
          <path d="M 250 120 L 340 120 M 305 120 L 305 240 C 305 280, 255 280, 250 250" fill="none" stroke="#18224a" stroke-width="11" stroke-linecap="round"/>
          <path d="M 380 220 C 410 175, 450 255, 485 205 C 510 185, 535 285, 515 305 C 495 315, 520 230, 560 205 C 595 180, 625 250, 680 215" fill="none" stroke="#18224a" stroke-width="11" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(isValidationPersistable(result)).toBe(true);
      expect(result.metrics.clutterRemoved).toBe(true);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let pinkPixels = 0;
      let leftInk = 0;
      let midInk = 0;
      let rightInk = 0;
      let lowerDescenderInk = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          const idx = (y * info.width + x) * info.channels;
          const r = rgba[idx];
          const g = rgba[idx + 1];
          const b = rgba[idx + 2];
          const a = rgba[idx + 3];
          if (a >= 24) {
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const sat = (maxC - minC) / Math.max(1, maxC);
            if (r - g >= 35 && r - b >= 12 && sat >= 0.25 && 0.299 * r + 0.587 * g + 0.114 * b >= 85) pinkPixels++;
            if (x < info.width / 3) leftInk++;
            else if (x < (2 * info.width) / 3) midInk++;
            else rightInk++;
            if (y > info.height * 0.72) lowerDescenderInk++;
          }
        }
      }
      expect(pinkPixels).toBe(0);
      expect(leftInk).toBeGreaterThan(200);
      expect(midInk).toBeGreaterThan(200);
      expect(rightInk).toBeGreaterThan(200);
      expect(lowerDescenderInk).toBeGreaterThan(100);
    });

    it('removes a top-right tan corner triangle (fillRatio ~0.50) and deskews a 22-degree slanted signature', async () => {
      const svg = Buffer.from(`
        <svg width="850" height="500" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f6f4ef"/>
          <polygon points="700,0 850,0 850,150" fill="#b48a62"/>
          <g transform="rotate(-22 400 280)">
            <path d="M 160 285 C 240 235, 340 325, 430 275 C 510 240, 580 315, 650 280" fill="none" stroke="#1e293b" stroke-width="14" stroke-linecap="round"/>
          </g>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.metrics.autoDeskewed).toBe(true);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let tanPixels = 0;
      for (let i = 0; i < info.width * info.height; i++) {
        const idx = i * info.channels;
        if (rgba[idx + 3] >= 24 && rgba[idx] > 140 && rgba[idx] > rgba[idx + 2] + 35) tanPixels++;
      }
      expect(tanPixels).toBe(0);
    });

    it('removes an interior full-width dark background horizon band above signature', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="500" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f5f4f0"/>
          <rect x="0" y="135" width="800" height="45" fill="#2c3539"/>
          <path d="M 180 320 C 260 265, 350 365, 450 310 C 530 275, 600 355, 650 315" fill="none" stroke="#1e293b" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect(result.status).toBe(MEDIA_STATUS.AUTO_CORRECT);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.width / result.height).toBeGreaterThanOrEqual(2.5);
      expect(result.height).toBeLessThan(220);
    });

    it('does not falsely rotate -90° on a portrait photo of a horizontal signature with distant top speck', async () => {
      const svg = Buffer.from(`
        <svg width="900" height="1600" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <rect x="380" y="60" width="90" height="35" rx="6" fill="#475569"/>
          <path d="M 180 1050 C 270 980, 380 1100, 490 1030 C 590 985, 670 1085, 740 1040" fill="none" stroke="#1e293b" stroke-width="28" stroke-linecap="round"/>
          <path d="M 210 1110 C 310 1090, 450 1125, 690 1095" fill="none" stroke="#1e293b" stroke-width="18" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.metrics.autoRotated90).toBe(false);
      expect(result.width).toBeGreaterThan(result.height);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);
    });

    it('strips hollow patterned top-edge cloth, avoids -90° rotation, and keeps spaced B. initial (B. Kavya Sri style)', async () => {
      const svg = Buffer.from(`
        <svg width="720" height="1400" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f5f4f0"/>
          <!-- Hollow patterned butterfly-like cloth touching top edge (fillRatio < 0.30) -->
          <path d="M 180 0 C 120 110, 260 220, 360 115 C 460 220, 600 110, 540 0" fill="none" stroke="#c26b45" stroke-width="14"/>
          <path d="M 240 40 C 210 95, 290 140, 360 80 C 430 140, 510 95, 480 40" fill="none" stroke="#9e4d2e" stroke-width="10"/>
          <!-- Thin horizontal paper-edge shadow below cloth -->
          <rect x="0" y="255" width="720" height="8" fill="#52525b"/>
          <!-- Horizontal signature with spaced B. initial + Kavya + Sri -->
          <path d="M 95 720 L 95 810 M 95 720 C 145 720, 145 762, 95 765 C 155 765, 155 810, 95 810" fill="none" stroke="#18224a" stroke-width="14" stroke-linecap="round"/>
          <circle cx="170" cy="804" r="9" fill="#18224a"/>
          <path d="M 265 730 L 265 808 M 305 735 L 265 772 L 315 808 M 335 768 C 365 745, 395 815, 430 765 C 455 745, 480 810, 505 770" fill="none" stroke="#18224a" stroke-width="14" stroke-linecap="round"/>
          <path d="M 555 740 C 520 735, 520 770, 558 775 C 585 778, 585 810, 545 808 M 605 755 L 605 808 M 632 762 L 632 808" fill="none" stroke="#18224a" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.metrics.autoRotated90).toBe(false);
      expect(result.width).toBeGreaterThan(result.height);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let orangeClothPixels = 0;
      let leftInk = 0;
      let midInk = 0;
      let rightInk = 0;
      let minX = info.width;
      let maxX = -1;
      let minY = info.height;
      let maxY = -1;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          const idx = (y * info.width + x) * info.channels;
          const r = rgba[idx];
          const b = rgba[idx + 2];
          const a = rgba[idx + 3];
          if (a >= 24) {
            if (r - b >= 30) orangeClothPixels++;
            if (x < info.width / 3) leftInk++;
            else if (x < (2 * info.width) / 3) midInk++;
            else rightInk++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      expect(orangeClothPixels).toBe(0);
      expect(leftInk).toBeGreaterThan(300);
      expect(midInk).toBeGreaterThan(300);
      expect(rightInk).toBeGreaterThan(300);
      expect(Math.abs(minX - (info.width - 1 - maxX))).toBeLessThanOrEqual(2);
      expect(Math.abs(minY - (info.height - 1 - maxY))).toBeLessThanOrEqual(2);
    });

    it('preserves thin ballpoint strokes (inkStrength ~30-45) while removing detached embossed paper dents', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="460" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <!-- Detached soft embossed paper curves (inkStrength ~28-32 below #f4f3ef) -->
          <path d="M 150 340 C 260 280, 420 400, 650 310" fill="none" stroke="#dad7d0" stroke-width="10" stroke-linecap="round"/>
          <!-- Horizontal signature mixing dark strokes (#1e293b) with thin lighter ballpoint strokes (#ccc9c0 -> ~40 drop) -->
          <path d="M 130 140 L 210 140 M 170 140 L 170 215" fill="none" stroke="#c8c5bc" stroke-width="6" stroke-linecap="round"/>
          <path d="M 170 140 L 170 145 M 240 210 L 265 138 L 295 205 L 330 140 L 355 212 C 390 170, 435 225, 470 175 C 510 145, 550 220, 610 175" fill="none" stroke="#1e293b" stroke-width="12" stroke-linecap="round"/>
          <path d="M 170 145 L 170 215" fill="none" stroke="#c6c3ba" stroke-width="5" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);
      expect(result.width / result.height).toBeGreaterThanOrEqual(3.0);

      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let leftThinInk = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < Math.round(info.width * 0.25); x++) {
          if (rgba[(y * info.width + x) * info.channels + 3] >= 100) leftThinInk++;
        }
      }
      expect(leftThinInk).toBeGreaterThan(150);
    });

    it('preserves detached thin ballpoint strokes (alpha ~140-200) next to dark strokes', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="420" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <!-- Thin detached T stem (inkStrength ~32-36 -> alpha ~165-200) -->
          <path d="M 110 155 L 185 155 M 148 155 L 148 235" fill="none" stroke="#d0cdc6" stroke-width="6" stroke-linecap="round"/>
          <path d="M 240 230 L 265 155 L 295 225 L 330 158 L 355 232 C 390 190, 435 245, 470 195 C 510 165, 550 240, 610 195" fill="none" stroke="#1e293b" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let leftThin = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < Math.round(info.width * 0.25); x++) {
          if (rgba[(y * info.width + x) * info.channels + 3] >= 100) leftThin++;
        }
      }
      expect(leftThin).toBeGreaterThan(200);
    });

    it('clears textured paper-grain specks & faint top shadow line without rotating portrait photo -90°', async () => {
      const specks = [];
      for (let i = 0; i < 40; i++) {
        const sx = 60 + ((i * 97) % 620);
        const sy = 140 + ((i * 173) % 1080);
        specks.push(`<rect x="${sx}" y="${sy}" width="2" height="2" fill="#c8c5bc"/>`);
      }
      const svg = Buffer.from(`
        <svg width="720" height="1400" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <rect x="110" y="180" width="460" height="12" fill="#dad7d0"/>
          ${specks.join('\n')}
          <path d="M 140 760 C 230 700, 340 820, 450 750 C 530 710, 600 800, 640 755" fill="none" stroke="#18224a" stroke-width="26" stroke-linecap="round"/>
          <path d="M 180 825 C 290 805, 420 840, 600 812" fill="none" stroke="#18224a" stroke-width="18" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.metrics.autoRotated90).toBe(false);
      expect(result.width).toBeGreaterThan(result.height);
      expect(Math.abs(result.metrics.thetaAfter)).toBeLessThan(2.5);
      expect(result.height).toBeLessThan(240);
    });

    it('does not erase thin ballpoint strokes on warm pinkish paper (T. Mahipal. style)', async () => {
      const svg = Buffer.from(`
        <svg width="800" height="360" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="rgb(225, 200, 205)"/>
          <path d="M 90 130 L 180 130 M 135 130 L 135 230" fill="none" stroke="rgb(138, 114, 118)" stroke-width="6" stroke-linecap="round"/>
          <path d="M 220 225 L 255 125 L 295 220 L 340 128 L 370 225 C 420 170, 470 235, 520 175 C 570 140, 620 220, 680 170" fill="none" stroke="rgb(95, 76, 80)" stroke-width="10" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      const { data: rgba, info } = await sharp(result.normalizedBuffer).raw().toBuffer({ resolveWithObject: true });
      let leftInk = 0;
      let midInk = 0;
      let rightInk = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          if (rgba[(y * info.width + x) * info.channels + 3] >= 100) {
            if (x < info.width / 3) leftInk++;
            else if (x < (2 * info.width) / 3) midInk++;
            else rightInk++;
          }
        }
      }
      expect(leftInk).toBeGreaterThan(250);
      expect(midInk).toBeGreaterThan(400);
      expect(rightInk).toBeGreaterThan(400);
    });

    it('drops detached upper shadow & vertical fold clusters above a horizontal signature (B. Kavya Sri style)', async () => {
      const svg = Buffer.from(`
        <svg width="760" height="1000" xmlns="http://www.w3.org/2000/svg">
          <rect width="100%" height="100%" fill="#f4f3ef"/>
          <!-- Upper horizontal edge shadow (left) & vertical cloth fold (right), far above signature -->
          <rect x="70" y="180" width="210" height="18" fill="#4b5563"/>
          <rect x="590" y="140" width="18" height="190" fill="#4b5563"/>
          <!-- Horizontal signature in lower half -->
          <path d="M 110 740 C 200 680, 310 795, 420 730 C 510 685, 595 785, 650 735" fill="none" stroke="#18224a" stroke-width="20" stroke-linecap="round"/>
          <path d="M 140 800 C 260 780, 420 815, 620 790" fill="none" stroke="#18224a" stroke-width="14" stroke-linecap="round"/>
        </svg>
      `);
      const buf = await sharp(svg).png().toBuffer();
      const result = await validateAndNormalizeStudentMedia(buf, { type: 'signature' });
      expect([MEDIA_STATUS.ACCEPT, MEDIA_STATUS.AUTO_CORRECT]).toContain(result.status);
      expect(result.metrics.clutterRemoved).toBe(true);
      expect(result.metrics.autoRotated90).toBe(false);
      expect(result.width).toBeGreaterThan(result.height);
      expect(result.height).toBeLessThan(240);
      expect(result.width / result.height).toBeGreaterThanOrEqual(2.8);
    });
  });
});
