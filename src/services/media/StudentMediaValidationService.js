import sharp from 'sharp';
import logger from '@/lib/logger';
import { UPLOAD_LIMITS } from '@/lib/storage-config';

export const MEDIA_STATUS = Object.freeze({
  ACCEPT: 'ACCEPT',
  AUTO_CORRECT: 'AUTO_CORRECT',
  RETRY: 'RETRY',
  MANUAL_REVIEW: 'MANUAL_REVIEW',
});

export const MEDIA_ISSUE_CODES = Object.freeze({
  // Security / decoding (always fatal, never MANUAL_REVIEW)
  INVALID_IMAGE_FORMAT: 'INVALID_IMAGE_FORMAT',
  INVALID_DATA_URI: 'INVALID_DATA_URI',
  IMAGE_TOO_LARGE: 'IMAGE_TOO_LARGE',
  IMAGE_DIMENSIONS_TOO_LARGE: 'IMAGE_DIMENSIONS_TOO_LARGE',
  IMAGE_DECODE_FAILED: 'IMAGE_DECODE_FAILED',

  // Photo quality
  PHOTO_TOO_SMALL: 'PHOTO_TOO_SMALL',
  PHOTO_EMPTY: 'PHOTO_EMPTY',
  PHOTO_TOO_BLURRY: 'PHOTO_TOO_BLURRY',
  PHOTO_TOO_DARK: 'PHOTO_TOO_DARK',
  PHOTO_TOO_BRIGHT: 'PHOTO_TOO_BRIGHT',
  PHOTO_LOW_CONTRAST: 'PHOTO_LOW_CONTRAST',
  PHOTO_ASPECT_RATIO_WARNING: 'PHOTO_ASPECT_RATIO_WARNING',

  // Signature quality
  SIGNATURE_TOO_SMALL: 'SIGNATURE_TOO_SMALL',
  SIGNATURE_BLANK: 'SIGNATURE_BLANK',
  SIGNATURE_TOO_FAINT: 'SIGNATURE_TOO_FAINT',
  SIGNATURE_LOW_CONTRAST: 'SIGNATURE_LOW_CONTRAST',
  SIGNATURE_CROPPED: 'SIGNATURE_CROPPED',
  SIGNATURE_NOISY: 'SIGNATURE_NOISY',

  // Orientation & auto-correction
  ORIENTATION_CORRECTED: 'ORIENTATION_CORRECTED',
  ORIENTATION_SUSPECT: 'ORIENTATION_SUSPECT',
  SIGNATURE_AUTO_CROPPED: 'SIGNATURE_AUTO_CROPPED',
});

export const MEDIA_ISSUE_MESSAGES = Object.freeze({
  [MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT]: 'Unsupported image format. Please upload a valid JPG, PNG, or WebP image.',
  [MEDIA_ISSUE_CODES.INVALID_DATA_URI]: 'The uploaded image data is invalid or malformed. Please try selecting the file again.',
  [MEDIA_ISSUE_CODES.IMAGE_TOO_LARGE]: 'Image exceeds the maximum allowed file size of 1 MB.',
  [MEDIA_ISSUE_CODES.IMAGE_DIMENSIONS_TOO_LARGE]: 'Image resolution is too large to process safely. Please upload a smaller image.',
  [MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED]: 'Unable to read image. The file appears corrupted or incomplete.',

  [MEDIA_ISSUE_CODES.PHOTO_TOO_SMALL]: 'Image resolution is too low. Please upload a clearer photograph (at least 100×100 pixels).',
  [MEDIA_ISSUE_CODES.PHOTO_EMPTY]: 'The uploaded photograph appears blank or empty. Please upload a clear front-facing photograph.',
  [MEDIA_ISSUE_CODES.PHOTO_TOO_BLURRY]: 'Photograph appears blurry. Please upload a clearer, in-focus front-facing photograph.',
  [MEDIA_ISSUE_CODES.PHOTO_TOO_DARK]: 'Photograph is too dark. Please upload a well-lit front-facing photograph.',
  [MEDIA_ISSUE_CODES.PHOTO_TOO_BRIGHT]: 'Photograph is too bright or overexposed. Please upload a balanced front-facing photograph.',
  [MEDIA_ISSUE_CODES.PHOTO_LOW_CONTRAST]: 'Photograph contrast is very low. Please upload a clear front-facing photograph.',
  [MEDIA_ISSUE_CODES.PHOTO_ASPECT_RATIO_WARNING]: 'Photograph has unusual proportions. Please verify it is properly framed and not rotated sideways.',

  [MEDIA_ISSUE_CODES.SIGNATURE_TOO_SMALL]: 'Signature is too small within the image. Please crop closer to your signature on a clean background.',
  [MEDIA_ISSUE_CODES.SIGNATURE_BLANK]: 'Signature image appears blank. Please upload a clear handwritten signature on a clean background.',
  [MEDIA_ISSUE_CODES.SIGNATURE_TOO_FAINT]: 'Signature is too faint. Please upload a darker signature on a clean white background.',
  [MEDIA_ISSUE_CODES.SIGNATURE_LOW_CONTRAST]: 'Signature contrast against the background is low. Please upload a clearer signature on a clean background.',
  [MEDIA_ISSUE_CODES.SIGNATURE_CROPPED]: 'Signature appears cropped at the edge. Please upload the complete signature with some margin.',
  [MEDIA_ISSUE_CODES.SIGNATURE_NOISY]: 'Signature background appears noisy or dark. Please upload a clean signature on a plain light background.',

  [MEDIA_ISSUE_CODES.ORIENTATION_CORRECTED]: 'Image orientation was automatically corrected.',
  [MEDIA_ISSUE_CODES.ORIENTATION_SUSPECT]: 'Image appears sideways or rotated vertically. Please rotate it upright before uploading.',
  [MEDIA_ISSUE_CODES.SIGNATURE_AUTO_CROPPED]: 'Signature background clutter was removed and the image was tightly cropped.',
});

const ALLOWED_DECODED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const DEFAULT_MAX_BYTES = UPLOAD_LIMITS.IMAGE_MAX_BYTES; // 1 MB
const MAX_INPUT_PIXELS = 25_000_000; // 25 MP decompression-bomb limit
const MAX_INPUT_DIMENSION = 6000;
const OUTPUT_MAX_DIMENSION = 1200;

// Keep Sharp memory/CPU bounded inside standalone containers
sharp.concurrency(2);

/**
 * Thresholds calibrated for conservative initial rollout.
 * Borderline conditions emit warnings / MANUAL_REVIEW rather than aggressive hard rejection.
 */
export const VALIDATION_THRESHOLDS = Object.freeze({
  PHOTO: {
    MIN_WIDTH: 100,
    MIN_HEIGHT: 100,
    EMPTY_STDDEV: 5,
    DARK_RETRY_MEAN: 35,
    DARK_WARN_MEAN: 55,
    BRIGHT_RETRY_MEAN: 240,
    BRIGHT_WARN_MEAN: 225,
    LOW_CONTRAST_STDDEV: 15,
    BLUR_RETRY_VARIANCE: 15,
    BLUR_WARN_VARIANCE: 40,
    MAX_ASPECT_RATIO: 2.2,
    MIN_ASPECT_RATIO: 0.45,
  },
  SIGNATURE: {
    MIN_WIDTH: 80,
    MIN_HEIGHT: 30,
    BLANK_INK_RATIO: 0.002,
    FAINT_INK_RATIO: 0.005,
    NOISY_INK_RATIO: 0.40,
    RAW_DARK_NOISY_RATIO: 0.28,
    RAW_BORDER_DARK_NOISY_RATIO: 0.45,
    LOCAL_BG_BLUR_SIGMA: 15,
    LOCAL_INK_DELTA: 28,
    EXTRACT_TILE_SIZE: 32,
    EXTRACT_SOFT_BG_DELTA: 18,
    EXTRACT_FULL_INK_DELTA: 42,
    CONTRAST_RETRY: 28,
    CONTRAST_WARN: 50,
    TINY_BBOX_RATIO: 0.03,
    EDGE_TOUCH_FRACTION: 0.03,
    EXTREME_PORTRAIT_RATIO: 1.5,
    SUSPECT_PORTRAIT_RATIO: 1.2,
    VERTICAL_BBOX_RATIO: 1.1,
  },
});

/**
 * Detects active-content payloads (SVG, HTML, XML, scripts) in raw bytes.
 */
function looksLikeActiveContent(buffer) {
  if (!buffer || buffer.length === 0) return false;
  const head = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart().toLowerCase();
  return (
    head.startsWith('<svg') ||
    head.startsWith('<?xml') ||
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.includes('<svg ')
  );
}

/**
 * Parses a Buffer, Base64 data URI string, or File/Blob into a raw Buffer.
 */
export async function parseMediaInputToBuffer(input, maxBytes = DEFAULT_MAX_BYTES) {
  if (!input) {
    return {
      errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
      message: 'No image data provided.',
    };
  }

  // Browser File / Blob-like object
  if (typeof input === 'object' && typeof input.arrayBuffer === 'function') {
    const ab = await input.arrayBuffer();
    const buffer = Buffer.from(ab);
    if (buffer.length === 0) {
      return {
        errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
        message: 'The uploaded image file is empty.',
      };
    }
    if (buffer.length > maxBytes) {
      return {
        errorCode: MEDIA_ISSUE_CODES.IMAGE_TOO_LARGE,
        message: `Image exceeds the maximum allowed file size of ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      };
    }
    return { buffer, declaredMime: input.type || null };
  }

  // Raw Buffer
  if (Buffer.isBuffer(input)) {
    if (input.length === 0) {
      return {
        errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
        message: 'The uploaded image buffer is empty.',
      };
    }
    if (input.length > maxBytes) {
      return {
        errorCode: MEDIA_ISSUE_CODES.IMAGE_TOO_LARGE,
        message: `Image exceeds the maximum allowed file size of ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      };
    }
    return { buffer: input, declaredMime: null };
  }

  // Base64 Data URI string
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const match = trimmed.match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
      return {
        errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
        message: MEDIA_ISSUE_MESSAGES[MEDIA_ISSUE_CODES.INVALID_DATA_URI],
      };
    }

    const declaredMime = match[1].toLowerCase();
    // Explicit reject of SVG / XML / HTML declared MIME types
    if (declaredMime.includes('svg') || declaredMime.includes('xml') || declaredMime.includes('html')) {
      return {
        errorCode: MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT,
        message: MEDIA_ISSUE_MESSAGES[MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT],
      };
    }

    const cleanBase64 = match[2].replace(/\s+/g, '');
    if (cleanBase64.length === 0 || cleanBase64.length % 4 !== 0) {
      return {
        errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
        message: MEDIA_ISSUE_MESSAGES[MEDIA_ISSUE_CODES.INVALID_DATA_URI],
      };
    }

    // Approximate decoded size before allocating large buffers
    const padding = cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0;
    const approxBytes = Math.floor((cleanBase64.length * 3) / 4) - padding;
    if (approxBytes > maxBytes) {
      return {
        errorCode: MEDIA_ISSUE_CODES.IMAGE_TOO_LARGE,
        message: `Image exceeds the maximum allowed file size of ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      };
    }

    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0) {
      return {
        errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
        message: MEDIA_ISSUE_MESSAGES[MEDIA_ISSUE_CODES.INVALID_DATA_URI],
      };
    }
    if (buffer.length > maxBytes) {
      return {
        errorCode: MEDIA_ISSUE_CODES.IMAGE_TOO_LARGE,
        message: `Image exceeds the maximum allowed file size of ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      };
    }

    return { buffer, declaredMime };
  }

  return {
    errorCode: MEDIA_ISSUE_CODES.INVALID_DATA_URI,
    message: MEDIA_ISSUE_MESSAGES[MEDIA_ISSUE_CODES.INVALID_DATA_URI],
  };
}

/**
 * Helper to create a structured issue entry.
 */
function makeIssue(code, severity, message = null) {
  return {
    code,
    severity, // 'security' | 'error' | 'warning' | 'info'
    message: message || MEDIA_ISSUE_MESSAGES[code] || 'Image validation issue detected.',
  };
}

/**
 * Computes approximate Laplacian variance (sharpness indicator) on a grayscale buffer.
 */
function computeLaplacianVariance(data, width, height) {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lap =
        data[idx - width] +
        data[idx + width] +
        data[idx - 1] +
        data[idx + 1] -
        4 * data[idx];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Computes mean and standard deviation for a single-channel byte array.
 */
function computeChannelStats(data) {
  const n = data.length;
  if (n === 0) return { mean: 0, stddev: 0 };
  let sum = 0;
  for (let i = 0; i < n; i++) sum += data[i];
  const mean = sum / n;

  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = data[i] - mean;
    varSum += d * d;
  }
  return { mean, stddev: Math.sqrt(varSum / n) };
}

/**
 * Runs deterministic quality checks for a normalized profile photograph.
 */
async function analyzePhotoQuality(normalizedBuffer, width, height, exifOrientation) {
  const t = VALIDATION_THRESHOLDS.PHOTO;
  const issues = [];

  if (width < t.MIN_WIDTH || height < t.MIN_HEIGHT) {
    issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_SMALL, 'error'));
  }

  const aspectRatio = height > 0 ? width / height : 1;
  if (aspectRatio > t.MAX_ASPECT_RATIO || aspectRatio < t.MIN_ASPECT_RATIO) {
    issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_ASPECT_RATIO_WARNING, 'warning'));
  }

  // Downscale for fast, bounded CPU quality estimation
  const { data: grayData, info } = await sharp(normalizedBuffer)
    .grayscale()
    .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { mean: meanLuminance, stddev: luminanceStddev } = computeChannelStats(grayData);
  const laplacianVariance = computeLaplacianVariance(grayData, info.width, info.height);

  if (luminanceStddev < t.EMPTY_STDDEV) {
    issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_EMPTY, 'error'));
  } else {
    if (meanLuminance < t.DARK_RETRY_MEAN) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_DARK, 'error'));
    } else if (meanLuminance < t.DARK_WARN_MEAN) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_DARK, 'warning'));
    }

    if (meanLuminance > t.BRIGHT_RETRY_MEAN) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_BRIGHT, 'error'));
    } else if (meanLuminance > t.BRIGHT_WARN_MEAN) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_BRIGHT, 'warning'));
    }

    if (luminanceStddev < t.LOW_CONTRAST_STDDEV) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_LOW_CONTRAST, 'warning'));
    }

    if (laplacianVariance < t.BLUR_RETRY_VARIANCE) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_BLURRY, 'error'));
    } else if (laplacianVariance < t.BLUR_WARN_VARIANCE) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.PHOTO_TOO_BLURRY, 'warning'));
    }
  }

  return {
    issues,
    metrics: {
      meanLuminance: Number(meanLuminance.toFixed(2)),
      luminanceStddev: Number(luminanceStddev.toFixed(2)),
      laplacianVariance: Number(laplacianVariance.toFixed(2)),
      aspectRatio: Number(aspectRatio.toFixed(3)),
      exifOrientation: exifOrientation || 1,
    },
  };
}

/**
 * Runs deterministic quality checks for a normalized handwritten signature.
 * Does NOT perform biometric authentication or handwriting recognition.
 */
async function analyzeSignatureQuality(normalizedBuffer, width, height, exifOrientation) {
  const t = VALIDATION_THRESHOLDS.SIGNATURE;
  const issues = [];

  if (width < t.MIN_WIDTH || height < t.MIN_HEIGHT) {
    issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_TOO_SMALL, 'error'));
  }

  const { data: grayData, info } = await sharp(normalizedBuffer)
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .grayscale()
    .resize(400, 200, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const totalPixels = w * h;

  // Local blurred background estimate tracks smooth paper warmth & shadow gradients
  // so uneven illumination is NOT misclassified as signature ink.
  const { data: localBgData } = await sharp(grayData, {
    raw: { width: w, height: h, channels: 1 },
  })
    .blur(t.LOCAL_BG_BLUR_SIGMA)
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Estimate global paper luminance via histogram (85th percentile)
  const hist = new Uint32Array(256);
  for (let i = 0; i < totalPixels; i++) hist[grayData[i]]++;

  const findPercentile = (pct) => {
    const target = totalPixels * pct;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };

  const bgLuminance = findPercentile(0.85);
  const darkPercentile = findPercentile(0.02);
  const contrastDelta = Math.max(0, bgLuminance - darkPercentile);

  // Separate raw dark-background threshold (catches genuine dark surroundings / table edges)
  const rawDarkThreshold = Math.min(115, Math.max(0, bgLuminance - 55));

  let inkCount = 0;
  let rawDarkCount = 0;
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  let minXInner = w;
  let maxXInner = -1;
  let minYInner = h;
  let maxYInner = -1;
  let borderInkCount = 0;
  let borderRawDarkCount = 0;
  let borderTotalCount = 0;

  for (let y = 0; y < h; y++) {
    const isBorderY = y < 2 || y >= h - 2;
    const isInnerY = y >= h * 0.1 && y < h * 0.9;
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const isBorder = isBorderY || x < 2 || x >= w - 2;
      const isInner = isInnerY && x >= w * 0.15 && x < w * 0.85;
      const val = grayData[idx];
      const localDelta = localBgData[idx] - val;
      const isInk = localDelta > t.LOCAL_INK_DELTA;
      const isRawDark = val < rawDarkThreshold;

      if (isRawDark) rawDarkCount++;

      if (isBorder) {
        borderTotalCount++;
        if (isInk) borderInkCount++;
        if (isRawDark) borderRawDarkCount++;
      }

      if (isInk) {
        inkCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        if (isInner) {
          if (x < minXInner) minXInner = x;
          if (x > maxXInner) maxXInner = x;
          if (y < minYInner) minYInner = y;
          if (y > maxYInner) maxYInner = y;
        }
      }
    }
  }

  const inkRatio = totalPixels > 0 ? inkCount / totalPixels : 0;
  const rawDarkRatio = totalPixels > 0 ? rawDarkCount / totalPixels : 0;
  const bboxWidth = maxX >= minX ? maxX - minX + 1 : 0;
  const bboxHeight = maxY >= minY ? maxY - minY + 1 : 0;
  const bboxCoverage = totalPixels > 0 ? (bboxWidth * bboxHeight) / totalPixels : 0;
  const bboxAspectHeightOverWidth = bboxWidth > 0 ? bboxHeight / bboxWidth : 0;
  const innerBboxWidth = maxXInner >= minXInner ? maxXInner - minXInner + 1 : 0;
  const innerBboxHeight = maxYInner >= minYInner ? maxYInner - minYInner + 1 : 0;
  const innerBboxAspectHeightOverWidth = innerBboxWidth > 0 ? innerBboxHeight / innerBboxWidth : 0;
  const borderInkFraction = borderTotalCount > 0 ? borderInkCount / borderTotalCount : 0;
  const borderRawDarkFraction = borderTotalCount > 0 ? borderRawDarkCount / borderTotalCount : 0;
  const portraitRatio = width > 0 ? height / width : 1;

  const isNoisyOrDarkBackground =
    inkRatio > t.NOISY_INK_RATIO ||
    rawDarkRatio > t.RAW_DARK_NOISY_RATIO ||
    borderRawDarkFraction > t.RAW_BORDER_DARK_NOISY_RATIO;

  if (inkRatio < t.BLANK_INK_RATIO) {
    issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_BLANK, 'error'));
  } else {
    if (contrastDelta < t.CONTRAST_RETRY) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_TOO_FAINT, 'error'));
    } else if (contrastDelta < t.CONTRAST_WARN) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_LOW_CONTRAST, 'warning'));
    }

    if (inkRatio < t.FAINT_INK_RATIO) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_TOO_FAINT, 'warning'));
    }

    if (isNoisyOrDarkBackground) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_NOISY, 'warning'));
    }

    if (bboxCoverage > 0 && bboxCoverage < t.TINY_BBOX_RATIO && inkRatio < 0.015) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_TOO_SMALL, 'warning'));
    }

    if (borderInkFraction >= t.EDGE_TOUCH_FRACTION && !isNoisyOrDarkBackground) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_CROPPED, 'warning'));
    }

    // Orientation warning: combine canvas portrait ratio with inner/full ink bounding-box orientation
    // so rotated 3:4 phone photos (ratio 1.333) are flagged accurately without blindly auto-rotating.
    const isExtremePortrait = portraitRatio > t.EXTREME_PORTRAIT_RATIO;
    const isRotatedPortraitSignature =
      portraitRatio >= t.SUSPECT_PORTRAIT_RATIO &&
      (innerBboxAspectHeightOverWidth >= t.VERTICAL_BBOX_RATIO ||
        bboxAspectHeightOverWidth >= t.VERTICAL_BBOX_RATIO);

    if (isExtremePortrait || isRotatedPortraitSignature) {
      issues.push(makeIssue(MEDIA_ISSUE_CODES.ORIENTATION_SUSPECT, 'warning'));
    }
  }

  return {
    issues,
    metrics: {
      inkRatio: Number(inkRatio.toFixed(4)),
      rawDarkRatio: Number(rawDarkRatio.toFixed(4)),
      bgLuminance,
      darkPercentile,
      contrastDelta,
      bboxCoverage: Number(bboxCoverage.toFixed(4)),
      bboxHeightOverWidth: Number(bboxAspectHeightOverWidth.toFixed(3)),
      innerBboxHeightOverWidth: Number(innerBboxAspectHeightOverWidth.toFixed(3)),
      borderInkFraction: Number(borderInkFraction.toFixed(4)),
      borderRawDarkFraction: Number(borderRawDarkFraction.toFixed(4)),
      aspectRatio: Number((height > 0 ? width / height : 1).toFixed(3)),
      exifOrientation: exifOrientation || 1,
    },
  };
}

/**
 * Builds a smooth, ink-free local paper RGB illumination surface using per-tile
 * 88th-percentile sampling per channel (R, G, B), neighbor fallback for any dark
 * tile, smooth bilinear/bicubic upscaling, and a light Gaussian blur.
 *
 * Because paper is brighter than ink and strokes are thinner than a tile, thick
 * stroke junctions and dense letters do NOT contaminate the background estimate.
 */
async function estimateInkFreePaperSurfaceRgb(rgbBuffer, width, height, tileSize = 32) {
  const cols = Math.max(1, Math.ceil(width / tileSize));
  const rows = Math.max(1, Math.ceil(height / tileSize));
  const tileCount = cols * rows;
  const grid = Buffer.allocUnsafe(tileCount * 3);
  const tileLuma = new Float32Array(tileCount);

  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);

  const percentileFromHist = (hist, total, pct) => {
    const target = total * pct;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };

  for (let ty = 0; ty < rows; ty++) {
    const y0 = ty * tileSize;
    const y1 = Math.min(height, y0 + tileSize);
    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * tileSize;
      const x1 = Math.min(width, x0 + tileSize);
      histR.fill(0);
      histG.fill(0);
      histB.fill(0);
      let count = 0;

      for (let y = y0; y < y1; y++) {
        let pIdx = (y * width + x0) * 3;
        for (let x = x0; x < x1; x++) {
          histR[rgbBuffer[pIdx]]++;
          histG[rgbBuffer[pIdx + 1]]++;
          histB[rgbBuffer[pIdx + 2]]++;
          pIdx += 3;
          count++;
        }
      }

      const r = percentileFromHist(histR, count, 0.88);
      const g = percentileFromHist(histG, count, 0.88);
      const b = percentileFromHist(histB, count, 0.88);
      const tIdx = ty * cols + tx;
      grid[tIdx * 3] = r;
      grid[tIdx * 3 + 1] = g;
      grid[tIdx * 3 + 2] = b;
      tileLuma[tIdx] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  // Compute global median tile luminance to repair any rare tile covered mostly by thick ink
  const sortedLuma = Array.from(tileLuma).sort((a, b) => a - b);
  const medianLuma = sortedLuma[Math.floor(sortedLuma.length / 2)] || 255;
  const minValidTileLuma = medianLuma - 30;

  if (tileCount > 1) {
    const repaired = Buffer.from(grid);
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const tIdx = ty * cols + tx;
        if (tileLuma[tIdx] < minValidTileLuma) {
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = ty + dy;
            if (ny < 0 || ny >= rows) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = tx + dx;
              if (nx < 0 || nx >= cols || (dx === 0 && dy === 0)) continue;
              const nIdx = ny * cols + nx;
              if (tileLuma[nIdx] >= minValidTileLuma) {
                sumR += grid[nIdx * 3];
                sumG += grid[nIdx * 3 + 1];
                sumB += grid[nIdx * 3 + 2];
                n++;
              }
            }
          }
          if (n > 0) {
            repaired[tIdx * 3] = Math.round(sumR / n);
            repaired[tIdx * 3 + 1] = Math.round(sumG / n);
            repaired[tIdx * 3 + 2] = Math.round(sumB / n);
          }
        }
      }
    }
    repaired.copy(grid);
  }

  // Smoothly upscale coarse paper-color grid to full resolution
  const { data: paperRgb } = await sharp(grid, {
    raw: { width: cols, height: rows, channels: 3 },
  })
    .resize(width, height, { fit: 'fill', kernel: 'cubic' })
    .blur(4)
    .raw()
    .toBuffer({ resolveWithObject: true });

  return paperRgb;
}

/**
 * Extracts a transparent RGBA raw buffer containing signature ink strokes
 * using an ink-free tile-percentile RGB paper surface, color-aware channel-drop
 * detection (preserves thin/blue/light ballpoint strokes and thick stroke interiors),
 * and a stroke-preserving smoothstep anti-aliased alpha ramp (18 -> 42).
 *
 * Embossed paper indentations are filtered at the component level (using `highInkPixels`
 * and `maxAlpha` in `removeSignatureBorderClutter` / `isolateDominantSignatureCluster`)
 * rather than raising the global extraction floor.
 */
async function extractTransparentSignatureRgba(rgbBuffer, width, height) {
  const t = VALIDATION_THRESHOLDS.SIGNATURE;
  const softBg = t.EXTRACT_SOFT_BG_DELTA;
  const fullInk = t.EXTRACT_FULL_INK_DELTA;
  const span = Math.max(1, fullInk - softBg);

  const paperRgb = await estimateInkFreePaperSurfaceRgb(
    rgbBuffer,
    width,
    height,
    t.EXTRACT_TILE_SIZE
  );

  const totalPixels = width * height;
  const rgba = Buffer.allocUnsafe(totalPixels * 4);

  for (let i = 0; i < totalPixels; i++) {
    const pIdx = i * 3;
    const r = rgbBuffer[pIdx];
    const g = rgbBuffer[pIdx + 1];
    const b = rgbBuffer[pIdx + 2];

    const bgR = paperRgb[pIdx];
    const bgG = paperRgb[pIdx + 1];
    const bgB = paperRgb[pIdx + 2];

    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

    const dR = Math.max(0, bgR - r);
    const dG = Math.max(0, bgG - g);
    const dB = Math.max(0, bgB - b);
    const lumaDrop = Math.max(0, bgLuma - luma);

    // Max across luminance and RGB channel drops preserves blue/colored ballpoint strokes
    const inkStrength = Math.max(lumaDrop, dR, dG, dB);

    let alpha = 0;
    if (inkStrength >= fullInk) {
      alpha = 255;
    } else if (inkStrength > softBg) {
      const n = (inkStrength - softBg) / span;
      alpha = Math.round(255 * n * n * (3 - 2 * n));
    }

    const outIdx = i * 4;
    if (alpha === 0) {
      rgba[outIdx] = 0;
      rgba[outIdx + 1] = 0;
      rgba[outIdx + 2] = 0;
      rgba[outIdx + 3] = 0;
    } else if (alpha === 255) {
      // Interior ink pixels retain exact natural dark ink color (zero brightening/holes)
      rgba[outIdx] = r;
      rgba[outIdx + 1] = g;
      rgba[outIdx + 2] = b;
      rgba[outIdx + 3] = 255;
    } else {
      // Minimal safe un-premultiplication strictly for semi-transparent edge pixels
      const f = Math.max(0.45, alpha / 255);
      rgba[outIdx] = Math.max(0, Math.min(255, Math.round((r - bgR * (1 - f)) / f)));
      rgba[outIdx + 1] = Math.max(0, Math.min(255, Math.round((g - bgG * (1 - f)) / f)));
      rgba[outIdx + 2] = Math.max(0, Math.min(255, Math.round((b - bgB * (1 - f)) / f)));
      rgba[outIdx + 3] = alpha;
    }
  }

  return rgba;
}

/**
 * Color-aware ruled notebook line suppressor run BEFORE CCA.
 * 1) Tilt-invariant column-coverage detector for pink/magenta/red ruled lines
 *    (works at any tilt angle while keeping crossing dark/blue pen ink intact).
 * 2) Horizontal band detector (1..16 px tall, >= 75% row coverage) for flat
 *    light gray/cyan/pink ruled lines.
 */
function suppressRuledNotebookLines(rgba, width, height, alphaThreshold = 16) {
  let removed = false;
  const total = width * height;

  // --- Pass 1: Tilt-invariant pink/magenta/red ruled-line suppression ---
  const colPink = new Int32Array(width);
  const pinkMask = new Uint8Array(total);
  let totalPink = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      const o = idx * 4;
      if (rgba[o + 3] < alphaThreshold) continue;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = (maxC - minC) / Math.max(1, maxC);
      // Require true saturated pink/magenta ruled-line ink so warm/pinkish paper
      // and thin gray/brown ballpoint strokes (e.g. "T. Mahipal.") are never erased.
      if (luma >= 85 && r - g >= 35 && r - b >= 12 && sat >= 0.25) {
        pinkMask[idx] = 1;
        colPink[x]++;
        totalPink++;
      }
    }
  }

  let pinkCols = 0;
  const nonZeroColCounts = [];
  for (let x = 0; x < width; x++) {
    if (colPink[x] > 0) {
      pinkCols++;
      nonZeroColCounts.push(colPink[x]);
    }
  }

  if (pinkCols / width >= 0.55 && nonZeroColCounts.length > 0) {
    nonZeroColCounts.sort((a, b) => a - b);
    const medianThickness = nonZeroColCounts[nonZeroColCounts.length >> 1];
    if (medianThickness <= 28) {
      // Erase core pink/magenta ruled-line pixels
      for (let i = 0; i < total; i++) {
        if (!pinkMask[i]) continue;
        const o = i * 4;
        rgba[o] = 0;
        rgba[o + 1] = 0;
        rgba[o + 2] = 0;
        rgba[o + 3] = 0;
        removed = true;
      }

      // Erase softer anti-aliased pink halo strictly adjacent to erased pink pixels
      for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const idx = rowOff + x;
          if (pinkMask[idx]) continue;
          const o = idx * 4;
          if (rgba[o + 3] < alphaThreshold) continue;
          const r = rgba[o];
          const g = rgba[o + 1];
          const b = rgba[o + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = (maxC - minC) / Math.max(1, maxC);
          if (luma < 95 || b - r >= 12 || r - g < 20 || r - b < 6 || sat < 0.16) continue;

          let adjPink = false;
          for (let dy = -1; dy <= 1 && !adjPink; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= height) continue;
            const nRow = ny * width;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              if (nx < 0 || nx >= width) continue;
              if (pinkMask[nRow + nx]) {
                adjPink = true;
                break;
              }
            }
          }

          if (adjPink) {
            rgba[o] = 0;
            rgba[o + 1] = 0;
            rgba[o + 2] = 0;
            rgba[o + 3] = 0;
            removed = true;
          }
        }
      }
    }
  }

  // --- Pass 2: Horizontal ruled-line band detector (gray/cyan/residual pink) ---
  const rowOpaque = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let cnt = 0;
    for (let x = 0; x < width; x++) {
      if (rgba[(rowOff + x) * 4 + 3] >= alphaThreshold) cnt++;
    }
    rowOpaque[y] = cnt;
  }

  const minRowPixels = width * 0.75;
  let y = 0;

  while (y < height) {
    if (rowOpaque[y] < minRowPixels) {
      y++;
      continue;
    }
    const y0 = y;
    while (y < height && rowOpaque[y] >= minRowPixels) y++;
    const y1 = y - 1;
    const bandH = y1 - y0 + 1;
    if (bandH > 16) continue;

    // Sample candidate ruled-line RGB values (exclude very dark pen ink pixels)
    const rs = [];
    const gs = [];
    const bs = [];
    for (let ry = y0; ry <= y1; ry++) {
      const rowOff = ry * width;
      for (let x = 0; x < width; x++) {
        const o = (rowOff + x) * 4;
        if (rgba[o + 3] < alphaThreshold) continue;
        const r = rgba[o];
        const g = rgba[o + 1];
        const b = rgba[o + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        if (luma >= 85 || (r - g >= 18 && r >= b)) {
          rs.push(r);
          gs.push(g);
          bs.push(b);
        }
      }
    }

    if (rs.length < width * 0.25) continue;
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = rs.length >> 1;
    const medR = rs[mid];
    const medG = gs[mid];
    const medB = bs[mid];
    const medLuma = 0.299 * medR + 0.587 * medG + 0.114 * medB;

    const isPinkLine = medR - medG >= 18 && medR >= medB;
    const isLightLine = !isPinkLine && medLuma >= 115;
    if (!isPinkLine && !isLightLine) continue;

    const py0 = Math.max(0, y0 - 1);
    const py1 = Math.min(height - 1, y1 + 1);
    for (let ry = py0; ry <= py1; ry++) {
      const rowOff = ry * width;
      for (let x = 0; x < width; x++) {
        const o = (rowOff + x) * 4;
        if (rgba[o + 3] < alphaThreshold) continue;
        const r = rgba[o];
        const g = rgba[o + 1];
        const b = rgba[o + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const dist = Math.hypot(r - medR, g - medG, b - medB);

        const matchesLine = isPinkLine
          ? (r - g >= 14 && r >= b - 8) || (dist <= 45 && luma >= medLuma - 28)
          : dist <= 38 && luma >= medLuma - 22;

        if (matchesLine) {
          rgba[o] = 0;
          rgba[o + 1] = 0;
          rgba[o + 2] = 0;
          rgba[o + 3] = 0;
          removed = true;
        }
      }
    }
  }

  return removed;
}

/**
 * Computes 8-connected components on binary ink mask (`alpha >= threshold`),
 * removes border/table clutter bands and far-flung tiny dust specks while
 * keeping all signature letters, initials, and dots intact.
 */
function removeSignatureBorderClutter(rgba, width, height, alphaThreshold = 16) {
  const total = width * height;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const components = [];
  const edgeMargin = 10;

  let nextLabel = 1;
  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || rgba[start * 4 + 3] < alphaThreshold) continue;

    const label = nextLabel++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = label;

    let area = 0;
    let sumAlpha = 0;
    let maxAlpha = 0;
    let solidPixels = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let sumX = 0;
    let sumY = 0;
    let sumR = 0;
    let sumB = 0;
    let touchesTop = false;
    let touchesBottom = false;
    let touchesLeft = false;
    let touchesRight = false;

    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / width) | 0;
      const x = idx - y * width;
      const o = idx * 4;
      const a = rgba[o + 3];

      area++;
      sumAlpha += a;
      if (a > maxAlpha) maxAlpha = a;
      if (a >= 160) solidPixels++;
      sumX += x;
      sumY += y;
      sumR += rgba[o];
      sumB += rgba[o + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (y < edgeMargin) touchesTop = true;
      if (y >= height - edgeMargin) touchesBottom = true;
      if (x < edgeMargin) touchesLeft = true;
      if (x >= width - edgeMargin) touchesRight = true;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const rowOff = ny * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = rowOff + nx;
          if (labels[nIdx] === 0 && rgba[nIdx * 4 + 3] >= alphaThreshold) {
            labels[nIdx] = label;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    const bboxW = maxX - minX + 1;
    const bboxH = maxY - minY + 1;
    const fillRatio = area / Math.max(1, bboxW * bboxH);
    const touchesEdge = touchesTop || touchesBottom || touchesLeft || touchesRight;

    components.push({
      label,
      area,
      meanAlpha: sumAlpha / area,
      maxAlpha,
      solidPixels,
      solidRatio: solidPixels / area,
      minX,
      maxX,
      minY,
      maxY,
      bboxW,
      bboxH,
      cx: sumX / area,
      cy: sumY / area,
      avgR: sumR / area,
      avgB: sumB / area,
      fillRatio,
      touchesTop,
      touchesBottom,
      touchesLeft,
      touchesRight,
      touchesEdge,
    });
  }

  if (components.length === 0) {
    return { clutterRemoved: false, removedPixels: 0, remainingPixels: 0 };
  }

  // Locate main dark handwriting band (used for faint/embossed detachment, grain despeckling,
  // and top/bottom paper-edge shadow line removal)
  const darkCore = components.filter((c) => c.solidPixels >= 20 && c.maxAlpha >= 180);
  let coreMinX = 0;
  let coreMaxX = width - 1;
  let coreMinY = 0;
  let coreMaxY = height - 1;
  if (darkCore.length > 0) {
    coreMinX = width;
    coreMaxX = -1;
    coreMinY = height;
    coreMaxY = -1;
    for (const s of darkCore) {
      if (s.minX < coreMinX) coreMinX = s.minX;
      if (s.maxX > coreMaxX) coreMaxX = s.maxX;
      if (s.minY < coreMinY) coreMinY = s.minY;
      if (s.maxY > coreMaxY) coreMaxY = s.maxY;
    }
  }
  const coreBandH = Math.max(20, coreMaxY - coreMinY + 1);
  const faintDetachDist = Math.max(26, Math.round(coreBandH * 0.35));

  const distToCore = (c) => {
    const dx = Math.max(0, coreMinX - c.maxX, c.minX - coreMaxX);
    const dy = Math.max(0, coreMinY - c.maxY, c.minY - coreMaxY);
    return Math.hypot(dx, dy);
  };

  const removeLabels = new Set();
  for (const c of components) {
    // 0. Thin straight paper-fold / crease / edge hairline
    const isThinPaperEdgeLine =
      (c.bboxW > width * 0.40 && c.bboxH <= 26 && c.area / c.bboxW < 10) ||
      (c.bboxH > height * 0.40 && c.bboxW <= 26 && c.area / c.bboxH < 10);

    if (isThinPaperEdgeLine) {
      removeLabels.add(c.label);
      continue;
    }

    // 0b. Paper-grain despeckling: remove tiny isolated 1-8 px specks (maxAlpha < 190)
    //     not within 4 px of a real stroke (never touches thin strokes or punctuation dots).
    if (darkCore.length > 0 && c.area <= 8 && c.maxAlpha < 190 && distToCore(c) > 4) {
      removeLabels.add(c.label);
      continue;
    }

    // 0c. Top/bottom faint paper-edge shadow lines separated by >= 20 px from main handwriting
    const aspect = c.bboxW / Math.max(1, c.bboxH);
    if (
      darkCore.length > 0 &&
      c.bboxW >= width * 0.30 &&
      aspect >= 5 &&
      (c.meanAlpha < 160 || c.solidRatio < 0.35)
    ) {
      const vGap = Math.max(0, coreMinY - c.maxY, c.minY - coreMaxY);
      if (vGap >= 20) {
        removeLabels.add(c.label);
        continue;
      }
    }

    // 1. Faint/embossed component rule (stroke-preserving):
    //    Only drop as faint/embossed if BOTH faint everywhere (maxAlpha < 130)
    //    AND spatially detached from the dominant signature band.
    if (c.maxAlpha < 130 && (darkCore.length === 0 || distToCore(c) > faintDetachDist)) {
      removeLabels.add(c.label);
      continue;
    }

    // Never classify crisp, high-contrast handwritten ink strokes as L-frames, corner wedges, or horizon bands
    const isCrispInkWord = c.solidRatio >= 0.72 && c.meanAlpha >= 200 && c.fillRatio < 0.35;

    // 1b. Structural notebook spine / page-edge L-frame or long straight shadow bar
    const isLongShadowBar =
      c.touchesEdge &&
      ((aspect >= 7 && c.bboxW >= width * 0.40) ||
        (aspect <= 1 / 7 && c.bboxH >= height * 0.40));

    const isLargeSpan = c.bboxW >= width * 0.45 || c.bboxH >= height * 0.45;
    let isStructuralLFrame = false;
    if (isLargeSpan && (c.touchesEdge || (c.bboxW >= width * 0.45 && c.bboxH >= height * 0.35 && c.fillRatio < 0.15))) {
      // Check if a thin horizontal or vertical band (<= 12% of perp axis) holds > 60% of pixels
      const rowHist = new Int32Array(c.bboxH);
      const colHist = new Int32Array(c.bboxW);
      for (let ry = c.minY; ry <= c.maxY; ry++) {
        const ro = ry * width;
        for (let rx = c.minX; rx <= c.maxX; rx++) {
          if (labels[ro + rx] === c.label) {
            rowHist[ry - c.minY]++;
            colHist[rx - c.minX]++;
          }
        }
      }
      const winH = Math.max(4, Math.round(c.bboxH * 0.12));
      const winW = Math.max(4, Math.round(c.bboxW * 0.12));
      let bestRowBand = 0;
      let curR = 0;
      for (let i = 0; i < c.bboxH; i++) {
        curR += rowHist[i];
        if (i >= winH) curR -= rowHist[i - winH];
        if (curR > bestRowBand) bestRowBand = curR;
      }
      let bestColBand = 0;
      let curC = 0;
      for (let i = 0; i < c.bboxW; i++) {
        curC += colHist[i];
        if (i >= winW) curC -= colHist[i - winW];
        if (curC > bestColBand) bestColBand = curC;
      }
      const hasThinDominantBand = bestRowBand > c.area * 0.55 || bestColBand > c.area * 0.55;
      const isNonStrokeFrame = c.solidRatio < 0.35 || c.fillRatio > 0.38;
      const isHollowLFrame =
        c.bboxW >= width * 0.45 &&
        c.bboxH >= height * 0.45 &&
        c.fillRatio < 0.15 &&
        hasThinDominantBand;
      if (isHollowLFrame || (c.touchesEdge && isNonStrokeFrame && hasThinDominantBand)) {
        isStructuralLFrame = true;
      }
    }

    if (isLongShadowBar || isStructuralLFrame) {
      removeLabels.add(c.label);
      continue;
    }

    if (!c.touchesEdge) continue;

    // 1c. Corner triangle / table / cloth wedge (touches two adjacent edges).
    // Never drop full-span tightly-cropped crisp handwritten signatures (e.g. "Akshaya", "Rockson"),
    // while still stripping solid filled corner wedges (fillRatio >= 0.35).
    const touchesCorner =
      (c.touchesTop || c.touchesBottom) && (c.touchesLeft || c.touchesRight);
    const isRealCornerSignature =
      c.bboxW >= width * 0.75 && c.fillRatio < 0.30 && c.solidRatio >= 0.80 && c.meanAlpha >= 220;
    if (
      touchesCorner &&
      !isRealCornerSignature &&
      (c.fillRatio >= 0.30 || Math.min(c.bboxW, c.bboxH) >= 14)
    ) {
      removeLabels.add(c.label);
      continue;
    }

    // 1d. Interior or edge-touching full-width/full-height page-edge / background horizon band
    const isHorizonCandidate =
      !isCrispInkWord &&
      ((c.touchesLeft && c.touchesRight) ||
        (c.bboxW >= width * 0.65 && (c.touchesLeft || c.touchesRight)));
    if (isHorizonCandidate) {
      let thickBand = c.fillRatio >= 0.25;
      if (!thickBand) {
        const colCounts = [];
        for (let rx = c.minX; rx <= c.maxX; rx++) {
          let colCnt = 0;
          for (let ry = c.minY; ry <= c.maxY; ry++) {
            if (labels[ry * width + rx] === c.label) colCnt++;
          }
          if (colCnt > 0) colCounts.push(colCnt);
        }
        if (colCounts.length > 0) {
          colCounts.sort((a, b) => a - b);
          if (colCounts[colCounts.length >> 1] >= 18) thickBand = true;
        }
      }
      if (thickBand) {
        removeLabels.add(c.label);
        continue;
      }
    }

    const isVertHorizonCandidate =
      !isCrispInkWord &&
      ((c.touchesTop && c.touchesBottom) ||
        (c.bboxH >= height * 0.65 && (c.touchesTop || c.touchesBottom)));
    if (isVertHorizonCandidate) {
      let thickBand = c.fillRatio >= 0.25;
      if (!thickBand) {
        const rowCounts = [];
        for (let ry = c.minY; ry <= c.maxY; ry++) {
          const ro = ry * width;
          let rowCnt = 0;
          for (let rx = c.minX; rx <= c.maxX; rx++) {
            if (labels[ro + rx] === c.label) rowCnt++;
          }
          if (rowCnt > 0) rowCounts.push(rowCnt);
        }
        if (rowCounts.length > 0) {
          rowCounts.sort((a, b) => a - b);
          if (rowCounts[rowCounts.length >> 1] >= 18) thickBand = true;
        }
      }
      if (thickBand) {
        removeLabels.add(c.label);
        continue;
      }
    }

    // 2. Spanning horizontal paper-edge / shadow / table band (connects left->right edge near top or bottom)
    const isSpanningHorizontalBand =
      c.touchesLeft &&
      c.touchesRight &&
      (c.cy < height * 0.30 || c.cy > height * 0.70) &&
      (c.fillRatio >= 0.45 || c.solidRatio < 0.40 || aspect >= 6);

    // 3. Spanning vertical table / edge band (connects top->bottom edge near left or right)
    const isSpanningVerticalBand =
      c.touchesTop &&
      c.touchesBottom &&
      (c.cx < width * 0.30 || c.cx > width * 0.70) &&
      (c.fillRatio >= 0.45 || c.solidRatio < 0.40 || aspect <= 1 / 6);

    // 4. Partial edge band along top/bottom or left/right
    const isHorizontalEdgeBand =
      (c.touchesTop || c.touchesBottom) &&
      c.bboxW > width * 0.35 &&
      (c.cy < height * 0.25 || c.cy > height * 0.75) &&
      (c.fillRatio >= 0.45 || c.solidRatio < 0.35 || aspect >= 6);

    const isVerticalEdgeBand =
      (c.touchesLeft || c.touchesRight) &&
      c.bboxH > height * 0.35 &&
      (c.cx < width * 0.25 || c.cx > width * 0.75) &&
      (c.fillRatio >= 0.45 || c.solidRatio < 0.35 || aspect <= 1 / 6);

    const isSolidBorderBlock =
      (c.fillRatio > 0.42 && Math.min(c.bboxW, c.bboxH) >= 14) ||
      (c.fillRatio > 0.55 && c.area > total * 0.004);

    const isEdgeFragment =
      c.area < total * 0.015 &&
      (c.solidRatio < 0.50 || c.maxAlpha < 190) &&
      ((c.touchesTop && c.maxY < height * 0.14) ||
        (c.touchesBottom && c.minY > height * 0.86) ||
        (c.touchesLeft && c.maxX < width * 0.14) ||
        (c.touchesRight && c.minX > width * 0.86));

    if (
      isSpanningHorizontalBand ||
      isSpanningVerticalBand ||
      isHorizontalEdgeBand ||
      isVerticalEdgeBand ||
      isSolidBorderBlock ||
      isEdgeFragment
    ) {
      removeLabels.add(c.label);
    }
  }

  // Strip hollow/patterned border-touching background objects (e.g. cloth print at top edge)
  // whenever clean substantial handwriting ink exists in the interior.
  // Never drop crisp dark handwriting strokes (e.g. edge-touching initials "G.", "K.", "B.", "O.").
  const preRemaining = components.filter((c) => !removeLabels.has(c.label));
  for (const c of preRemaining) {
    if (!c.touchesEdge) continue;
    const isCrispStroke = c.solidRatio >= 0.45 && c.fillRatio < 0.35 && c.meanAlpha >= 140;
    if (isCrispStroke) continue;
    const sameEdge = (other) =>
      (c.touchesTop && other.touchesTop) ||
      (c.touchesBottom && other.touchesBottom) ||
      (c.touchesLeft && other.touchesLeft) ||
      (c.touchesRight && other.touchesRight);
    const interior = preRemaining.filter((other) => other.label !== c.label && !sameEdge(other));
    const interiorSolid = interior.reduce((s, other) => s + other.solidPixels, 0);
    if (interiorSolid < 200) continue;

    let minGap = Infinity;
    for (const other of interior) {
      const dx = Math.max(0, other.minX - c.maxX, c.minX - other.maxX);
      const dy = Math.max(0, other.minY - c.maxY, c.minY - other.maxY);
      const d = Math.hypot(dx, dy);
      if (d < minGap) minGap = d;
    }

    const isLowContrastBlob = c.fillRatio > 0.42 || c.solidRatio < 0.25;
    const isWarmBgColor = c.avgR - c.avgB >= 28 && c.maxAlpha < 210;
    const isSeparatedNonStroke = minGap >= 16 && c.solidRatio < 0.35;
    if (isLowContrastBlob || isWarmBgColor || isSeparatedNonStroke) {
      removeLabels.add(c.label);
    }
  }

  // Safety guard: never wipe out the entire image if a real signature fills the frame tightly
  const nonRemoved = components.filter((c) => !removeLabels.has(c.label));
  if (nonRemoved.length === 0) {
    return {
      clutterRemoved: false,
      removedPixels: 0,
      remainingPixels: components.reduce((s, c) => s + c.area, 0),
    };
  }

  // Remove isolated tiny dust specks / stray outlier components far from the main signature core
  // (preserve dots/periods/accents near letters, e.g. "T.", "A.", "i")
  const substantial = nonRemoved.filter((c) => c.solidPixels >= 20);
  if (substantial.length > 0) {
    const anchorSet = substantial.filter((c) => c.solidPixels >= 60);
    const core = anchorSet.length > 0 ? anchorSet : substantial;
    let mMinX = width;
    let mMaxX = -1;
    let mMinY = height;
    let mMaxY = -1;
    for (const s of core) {
      if (s.minX < mMinX) mMinX = s.minX;
      if (s.maxX > mMaxX) mMaxX = s.maxX;
      if (s.minY < mMinY) mMinY = s.minY;
      if (s.maxY > mMaxY) mMaxY = s.maxY;
    }
    const maxDotDist = Math.max(26, Math.round((mMaxY - mMinY + 1) * 0.42));
    for (const c of nonRemoved) {
      if (c.solidPixels < 20) {
        const dx = Math.max(0, mMinX - c.cx, c.cx - mMaxX);
        const dy = Math.max(0, mMinY - c.cy, c.cy - mMaxY);
        if (Math.hypot(dx, dy) > maxDotDist) {
          removeLabels.add(c.label);
        }
      }
    }
  }

  // Build surviving mask dilated by 2px to preserve smooth anti-aliased stroke edges,
  // and zero out alpha for EVERY pixel outside the surviving mask.
  const surviving = new Uint8Array(total);
  let removedPixels = 0;
  let remainingPixels = 0;
  for (let i = 0; i < total; i++) {
    const lbl = labels[i];
    if (lbl === 0) continue;
    if (removeLabels.has(lbl)) {
      removedPixels++;
    } else {
      surviving[i] = 1;
      remainingPixels++;
    }
  }

  const dilated = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (!surviving[rowOff + x]) continue;
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(height - 1, y + 2);
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(width - 1, x + 2);
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          dilated[nRow + nx] = 1;
        }
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (!dilated[i] && rgba[i * 4 + 3] > 0) {
      rgba[i * 4] = 0;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 0;
      rgba[i * 4 + 3] = 0;
    }
  }

  return {
    clutterRemoved: removedPixels > 0,
    removedPixels,
    remainingPixels,
  };
}

/**
 * Computes tight alpha bounding box and 2D central image moments (PCA orientation)
 * for remaining signature ink pixels.
 */
function computeSignatureMoments(rgba, width, height, alphaThreshold = 36) {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const a = rgba[(rowOff + x) * 4 + 3];
      if (a >= alphaThreshold) {
        count++;
        sumX += x;
        sumY += y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (count === 0) {
    return { count: 0, minX: 0, maxX: 0, minY: 0, maxY: 0, sigW: 0, sigH: 0, thetaDeg: 0, elongation: 1 };
  }

  const cx = sumX / count;
  const cy = sumY / count;
  let mu20 = 0;
  let mu02 = 0;
  let mu11 = 0;

  for (let y = minY; y <= maxY; y++) {
    const rowOff = y * width;
    const dy = y - cy;
    for (let x = minX; x <= maxX; x++) {
      const a = rgba[(rowOff + x) * 4 + 3];
      if (a >= alphaThreshold) {
        const dx = x - cx;
        mu20 += dx * dx;
        mu02 += dy * dy;
        mu11 += dx * dy;
      }
    }
  }

  const thetaRad = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
  const thetaDeg = (thetaRad * 180) / Math.PI;
  const diff = mu20 - mu02;
  const root = Math.sqrt(diff * diff + 4 * mu11 * mu11);
  const lambda1 = 0.5 * (mu20 + mu02 + root);
  const lambda2 = 0.5 * (mu20 + mu02 - root);
  const elongation = lambda1 / Math.max(lambda2, 1e-6);

  return {
    count,
    minX,
    maxX,
    minY,
    maxY,
    sigW: maxX - minX + 1,
    sigH: maxY - minY + 1,
    thetaDeg,
    elongation,
  };
}

/**
 * Computes tight alpha bounding box using a lower threshold to protect anti-aliased edges during crop.
 */
function findAlphaBounds(rgba, width, height, alphaThreshold = 24) {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (rgba[(rowOff + x) * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Post-rotation stray-mark & fold-hairline filter.
 * Runs AFTER 90° rotation + deskew (when the signature is horizontal) so detached
 * paper-fold hairlines, corner marks, and floating dust specks can be reliably removed
 * while keeping all letters, initials, and crisp dots ("T.", "i") intact.
 */
function filterPostRotationStrayMarks(rgba, width, height, alphaThreshold = 16) {
  const total = width * height;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const components = [];

  let nextLabel = 1;
  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || rgba[start * 4 + 3] < alphaThreshold) continue;
    const label = nextLabel++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = label;

    let area = 0;
    let sumAlpha = 0;
    let maxAlpha = 0;
    let solidPixels = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;

    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / width) | 0;
      const x = idx - y * width;
      const a = rgba[idx * 4 + 3];

      area++;
      sumAlpha += a;
      if (a > maxAlpha) maxAlpha = a;
      if (a >= 180) solidPixels++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const rowOff = ny * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = rowOff + nx;
          if (labels[nIdx] === 0 && rgba[nIdx * 4 + 3] >= alphaThreshold) {
            labels[nIdx] = label;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    components.push({
      label,
      area,
      maxAlpha,
      meanAlpha: sumAlpha / area,
      solidPixels,
      minX,
      maxX,
      minY,
      maxY,
    });
  }

  if (components.length === 0) return { removed: false };

  const strong = components.filter(
    (c) =>
      c.solidPixels / c.area >= 0.15 &&
      (c.solidPixels >= 12 || (c.solidPixels >= 6 && c.meanAlpha >= 140))
  );
  if (strong.length === 0) return { removed: false };

  const totalSolid = strong.reduce((s, c) => s + c.solidPixels, 0);

  // Cluster strong components by overlapping vertical [minY, maxY] intervals
  // to locate the dominant horizontal signature band.
  const sortedByY = [...strong].sort((a, b) => a.minY - b.minY);
  const clusters = [];
  for (const c of sortedByY) {
    const last = clusters[clusters.length - 1];
    if (last && c.minY <= last.maxY + 12) {
      last.maxY = Math.max(last.maxY, c.maxY);
      last.solidSum += c.solidPixels;
      last.items.push(c);
    } else {
      clusters.push({ minY: c.minY, maxY: c.maxY, solidSum: c.solidPixels, items: [c] });
    }
  }

  let dominant = clusters[0];
  for (const cl of clusters) {
    if (cl.solidSum > dominant.solidSum) dominant = cl;
  }

  const bandTop = dominant.minY;
  const bandBottom = dominant.maxY;
  const bandHeight = Math.max(20, bandBottom - bandTop + 1);
  const vPad = Math.max(18, Math.round(bandHeight * 0.35));
  const yMinAllowed = bandTop - vPad;
  const yMaxAllowed = bandBottom + vPad;
  const maxDotDist = bandHeight * 0.55;
  const maxHorizGap = Math.max(40, Math.round(bandHeight * 1.2));

  const domStrong = dominant.items;
  const removeLabels = new Set();

  const minDistToList = (c, list) => {
    let best = Infinity;
    for (const s of list) {
      const dx = Math.max(0, s.minX - c.maxX, c.minX - s.maxX);
      const dy = Math.max(0, s.minY - c.maxY, c.minY - s.maxY);
      const d = Math.hypot(dx, dy);
      if (d < best) best = d;
    }
    return best;
  };

  const minHorizGapToList = (c, list) => {
    let best = Infinity;
    for (const s of list) {
      if (s.label === c.label) continue;
      const dx = Math.max(0, s.minX - c.maxX, c.minX - s.maxX);
      if (dx < best) best = dx;
    }
    return best;
  };

  for (const c of components) {
    // 1. Faint dust / hairline / fold-line rule (preserve crisp punctuation dots near strong letters)
    if (c.solidPixels < 6 || c.solidPixels / c.area < 0.15) {
      const isCrispDot = c.maxAlpha >= 175 && c.area <= 450;
      if (!isCrispDot || minDistToList(c, domStrong) > maxDotDist) {
        removeLabels.add(c.label);
        continue;
      }
    }

    // 2. Dominant horizontal band rule (drop detached top/bottom fold lines)
    const outsideBand = c.maxY < yMinAllowed || c.minY > yMaxAllowed;
    if (outsideBand && c.solidPixels < totalSolid * 0.15) {
      removeLabels.add(c.label);
      continue;
    }

    // 3. Horizontal far-outlier rule (drop detached right/left edge hairlines)
    if (c.solidPixels < totalSolid * 0.05 && minHorizGapToList(c, domStrong) > maxHorizGap) {
      removeLabels.add(c.label);
    }
  }

  if (removeLabels.size === 0 || removeLabels.size >= components.length) {
    return { removed: false };
  }

  // Build surviving mask dilated by 2px and zero out everything outside it
  const surviving = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const lbl = labels[i];
    if (lbl !== 0 && !removeLabels.has(lbl)) {
      surviving[i] = 1;
    }
  }

  const dilated = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (!surviving[rowOff + x]) continue;
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(height - 1, y + 2);
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(width - 1, x + 2);
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          dilated[nRow + nx] = 1;
        }
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (!dilated[i] && rgba[i * 4 + 3] > 0) {
      rgba[i * 4] = 0;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 0;
      rgba[i * 4 + 3] = 0;
    }
  }

  return { removed: true };
}

/**
 * Spatial cluster isolation run BEFORE PCA moments (and optionally after 90° rotation).
 * Groups surviving CCA components by bounding-box proximity so letters, initials,
 * underlines, and dots merge into one dominant signature cluster while detached
 * table-corner blotches or far-flung marks form small isolated clusters and are zeroed out.
 */
function isolateDominantSignatureCluster(rgba, width, height, alphaThreshold = 16) {
  const total = width * height;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const components = [];

  let nextLabel = 1;
  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || rgba[start * 4 + 3] < alphaThreshold) continue;
    const label = nextLabel++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = label;

    let area = 0;
    let solidPixels = 0;
    let highInkPixels = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;

    while (head < tail) {
      const idx = queue[head++];
      const y = (idx / width) | 0;
      const x = idx - y * width;
      const a = rgba[idx * 4 + 3];
      area++;
      if (a >= 160) solidPixels++;
      if (a >= 215) highInkPixels++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const rowOff = ny * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = rowOff + nx;
          if (labels[nIdx] === 0 && rgba[nIdx * 4 + 3] >= alphaThreshold) {
            labels[nIdx] = label;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    const bboxW = maxX - minX + 1;
    const bboxH = maxY - minY + 1;
    components.push({
      label,
      area,
      solidPixels,
      highInkPixels,
      minX,
      maxX,
      minY,
      maxY,
      bboxW,
      bboxH,
      fillRatio: area / Math.max(1, bboxW * bboxH),
    });
  }

  if (components.length <= 1) return { removed: false };

  const substHeights = components
    .filter((c) => c.solidPixels >= 20)
    .map((c) => c.bboxH)
    .sort((a, b) => a - b);
  const medianLetterH =
    substHeights.length > 0 ? substHeights[Math.floor(substHeights.length / 2)] : 24;
  const clusterGap = Math.max(
    45,
    Math.min(
      Math.round(0.12 * Math.min(width, height)),
      Math.max(45, Math.round(1.2 * medianLetterH))
    )
  );
  const secondaryGap = Math.max(90, Math.round(0.22 * Math.min(width, height)));

  const bboxDist = (a, b) => {
    const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
    const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
    return Math.hypot(dx, dy);
  };

  // Union-Find to group components within clusterGap
  const n = components.length;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const horizMergeGap = Math.max(55, Math.round(medianLetterH * 2.2));
  const shouldMerge = (a, b) => {
    const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
    const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
    if (Math.hypot(dx, dy) <= clusterGap) return true;
    // Directional merge for spaced initials & multi-word signatures on the same line (e.g. "B. Kavya Sri")
    const vOverlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
    const aCy = (a.minY + a.maxY) * 0.5;
    const bCy = (b.minY + b.maxY) * 0.5;
    const sameLine = vOverlap > 0 || Math.abs(aCy - bCy) <= medianLetterH * 0.65;
    return sameLine && dx <= horizMergeGap;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (shouldMerge(components[i], components[j])) {
        unite(i, j);
      }
    }
  }

  const clusterMap = new Map();
  let totalSolid = 0;
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!clusterMap.has(r)) {
      clusterMap.set(r, {
        solidSum: 0,
        items: [],
        minX: width,
        maxX: -1,
        minY: height,
        maxY: -1,
      });
    }
    const cl = clusterMap.get(r);
    const c = components[i];
    cl.solidSum += c.solidPixels;
    cl.highInkSum = (cl.highInkSum || 0) + c.highInkPixels;
    cl.areaSum = (cl.areaSum || 0) + c.area;
    totalSolid += c.solidPixels;
    cl.items.push(c);
    if (c.minX < cl.minX) cl.minX = c.minX;
    if (c.maxX > cl.maxX) cl.maxX = c.maxX;
    if (c.minY < cl.minY) cl.minY = c.minY;
    if (c.maxY > cl.maxY) cl.maxY = c.maxY;
  }

  const clusterArr = Array.from(clusterMap.values()).map((cl) => {
    const bw = Math.max(1, cl.maxX - cl.minX + 1);
    const bh = Math.max(1, cl.maxY - cl.minY + 1);
    const solidRatio = cl.solidSum / Math.max(1, cl.areaSum || 1);
    const fillRatio = (cl.areaSum || 0) / (bw * bh);
    const isCrispHandwriting = solidRatio >= 0.30 && fillRatio < 0.35;
    const isShadowBlob = solidRatio < 0.25 || fillRatio > 0.45;
    return { ...cl, solidRatio, fillRatio, isCrispHandwriting, isShadowBlob };
  });

  // Prefer crisp dark handwriting over thick/blurry/low-contrast shadow blobs
  const clusters = clusterArr.sort((a, b) => {
    if (a.isCrispHandwriting && b.isShadowBlob && a.solidSum >= b.solidSum * 0.15) return -1;
    if (b.isCrispHandwriting && a.isShadowBlob && b.solidSum >= a.solidSum * 0.15) return 1;
    return b.solidSum - a.solidSum;
  });
  if (clusters.length <= 1 || totalSolid === 0) return { removed: false };

  const dominant = clusters[0];
  const keepLabels = new Set(dominant.items.map((c) => c.label));
  let keptMinX = dominant.minX;
  let keptMaxX = dominant.maxX;
  let keptMinY = dominant.minY;
  let keptMaxY = dominant.maxY;

  const domH = Math.max(20, dominant.maxY - dominant.minY + 1);
  for (let i = 1; i < clusters.length; i++) {
    const cl = clusters[i];
    const dist = bboxDist(cl, dominant);
    // Strictly drop secondary clusters detached vertically above/below the dominant signature band
    // (e.g. top paper-edge shadows and vertical cloth folds above "B. Kavya Sri")
    const vGap = Math.max(0, dominant.minY - cl.maxY, cl.minY - dominant.maxY);
    const verticallyAligned = vGap <= domH * 0.5;
    const isLargeSecondary = cl.solidSum >= dominant.solidSum * 0.2 && dist <= secondaryGap;
    const isSmallNonOutlier = cl.solidSum >= totalSolid * 0.15 && dist <= secondaryGap * 1.4;
    const isLowContrastDetached =
      cl.solidRatio < 0.25 || (cl.highInkSum || 0) / Math.max(1, cl.areaSum || 1) < 0.15;
    if (verticallyAligned && !isLowContrastDetached && (isLargeSecondary || isSmallNonOutlier)) {
      for (const c of cl.items) {
        const isPeripheralBlob = c.fillRatio > 0.42 && Math.min(c.bboxW, c.bboxH) >= 14;
        if (!isPeripheralBlob) {
          keepLabels.add(c.label);
          if (c.minX < keptMinX) keptMinX = c.minX;
          if (c.maxX > keptMaxX) keptMaxX = c.maxX;
          if (c.minY < keptMinY) keptMinY = c.minY;
          if (c.maxY > keptMaxY) keptMaxY = c.maxY;
        }
      }
    }
  }

  // Second pass: preserve crisp inline punctuation dots (e.g. "P. Babbulu") inside the kept bbox
  const keptPadY = Math.round((keptMaxY - keptMinY + 1) * 0.25);
  for (let i = 1; i < clusters.length; i++) {
    const cl = clusters[i];
    if (
      cl.items.length === 1 &&
      !keepLabels.has(cl.items[0].label) &&
      cl.items[0].area <= 450 &&
      cl.items[0].minX >= keptMinX - keptPadY &&
      cl.items[0].maxX <= keptMaxX + keptPadY &&
      cl.items[0].minY >= keptMinY - keptPadY &&
      cl.items[0].maxY <= keptMaxY + keptPadY
    ) {
      keepLabels.add(cl.items[0].label);
    }
  }

  if (keepLabels.size === n || keepLabels.size === 0) return { removed: false };

  // Build surviving mask dilated by 2px and zero out all detached clusters/blotches
  const surviving = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const lbl = labels[i];
    if (lbl !== 0 && keepLabels.has(lbl)) surviving[i] = 1;
  }
  const dilated = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (!surviving[rowOff + x]) continue;
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(height - 1, y + 2);
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(width - 1, x + 2);
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * width;
        for (let nx = x0; nx <= x1; nx++) dilated[nRow + nx] = 1;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (!dilated[i] && rgba[i * 4 + 3] > 0) {
      rgba[i * 4] = 0;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 0;
      rgba[i * 4 + 3] = 0;
    }
  }

  return { removed: true };
}

/**
 * Full transparent signature extraction + clutter removal + PCA auto-rotation (90° + deskew)
 * + post-rotation stray-mark filtering + tight symmetrically centered crop.
 */
async function processSignatureToTransparentPng(rgbBuffer, width, height) {
  let rgba = await extractTransparentSignatureRgba(rgbBuffer, width, height);
  let curW = width;
  let curH = height;

  // Step 0: Color-aware horizontal ruled notebook line suppression BEFORE CCA
  const ruledLinesRemoved = suppressRuledNotebookLines(rgba, curW, curH, 16);

  // Step 1: Low-threshold CCA (alpha >= 16) with ink-core validation + dilated mask cleanup
  const clutterRes = removeSignatureBorderClutter(rgba, curW, curH, 16);
  // Step 1b: Spatial cluster isolation BEFORE PCA moments (kills detached corner/table blotches)
  const clusterRes = isolateDominantSignatureCluster(rgba, curW, curH, 16);
  let autoRotated90 = false;
  let autoDeskewed = false;
  let deskewAngleDeg = 0;

  // Step 2: Ultra-strict 90° vertical orientation fix on high-confidence ink strokes (alpha >= 180)
  // inside the dominant interior cluster (never flips horizontal signatures on portrait photos).
  let moments = computeSignatureMoments(rgba, curW, curH, 180);
  if (
    moments.count > 0 &&
    moments.sigH > moments.sigW &&
    Math.abs(moments.thetaDeg) >= 70 &&
    moments.elongation >= 2.0
  ) {
    const rot90 = await sharp(rgba, { raw: { width: curW, height: curH, channels: 4 } })
      .rotate(-90, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .raw()
      .toBuffer({ resolveWithObject: true });
    rgba = rot90.data;
    curW = rot90.info.width;
    curH = rot90.info.height;
    autoRotated90 = true;
    isolateDominantSignatureCluster(rgba, curW, curH, 16);
    moments = computeSignatureMoments(rgba, curW, curH, 180);
  }

  // Step 3: Gentle deskew strictly within ±25° on high-confidence ink strokes (alpha >= 180)
  let thetaBefore = Number(moments.thetaDeg.toFixed(2));
  let thetaAfter = thetaBefore;
  if (
    moments.count > 0 &&
    moments.elongation >= 2.5 &&
    Math.abs(moments.thetaDeg) >= 2.5 &&
    Math.abs(moments.thetaDeg) <= 25
  ) {
    deskewAngleDeg = -moments.thetaDeg;
    const deskewed = await sharp(rgba, { raw: { width: curW, height: curH, channels: 4 } })
      .rotate(deskewAngleDeg, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const afterMoments = computeSignatureMoments(
      deskewed.data,
      deskewed.info.width,
      deskewed.info.height,
      180
    );

    // Self-check guard: keep deskewed output only if residual angle moved closer to 0°
    if (Math.abs(afterMoments.thetaDeg) < Math.abs(moments.thetaDeg)) {
      rgba = deskewed.data;
      curW = deskewed.info.width;
      curH = deskewed.info.height;
      autoDeskewed = true;
      thetaAfter = Number(afterMoments.thetaDeg.toFixed(2));
    } else {
      deskewAngleDeg = 0;
    }
  }

  // Step 4: Post-rotation stray-mark & fold-hairline cleanup (signature is now horizontal)
  const postFilterRes = filterPostRotationStrayMarks(rgba, curW, curH, 16);

  // Step 5: Tight crop + EXACT symmetric centering (never clamps asymmetrically)
  const bounds = findAlphaBounds(rgba, curW, curH, 24);
  let autoCropped = false;
  let finalPipeline = sharp(rgba, { raw: { width: curW, height: curH, channels: 4 } });

  let encoded;
  if (bounds) {
    const sigW = bounds.w;
    const sigH = bounds.h;
    const padX = Math.max(20, Math.round(sigH * 0.18));
    const padY = Math.max(20, Math.round(sigH * 0.18));
    // Materialize extract+extend BEFORE resizing so libvips does not run resize before extend
    const padded = await finalPipeline
      .extract({
        left: bounds.minX,
        top: bounds.minY,
        width: sigW,
        height: sigH,
      })
      .extend({
        top: padY,
        bottom: padY,
        left: padX,
        right: padX,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .raw()
      .toBuffer({ resolveWithObject: true });

    autoCropped = true;
    encoded = await sharp(padded.data, {
      raw: { width: padded.info.width, height: padded.info.height, channels: padded.info.channels },
    })
      .resize(OUTPUT_MAX_DIMENSION, OUTPUT_MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer({ resolveWithObject: true });
  } else {
    encoded = await finalPipeline
      .resize(OUTPUT_MAX_DIMENSION, OUTPUT_MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer({ resolveWithObject: true });
  }

  return {
    data: encoded.data,
    info: encoded.info,
    clutterRemoved:
      ruledLinesRemoved || clutterRes.clutterRemoved || clusterRes.removed || postFilterRes.removed,
    removedClutterPixels: clutterRes.removedPixels,
    autoRotated90,
    autoDeskewed,
    deskewAngleDeg: Number(deskewAngleDeg.toFixed(2)),
    thetaBefore,
    thetaAfter,
    autoCropped,
  };
}

/**
 * Authoritative server-side student media validation & normalization pipeline.
 *
 * @param {Buffer|string|File} input - Raw Buffer, Base64 data URI, or File/Blob
 * @param {Object} options
 * @param {'photo'|'signature'} options.type
 * @param {string} [options.source] - Upload workflow identifier for structured logging
 * @param {number} [options.maxBytes] - Maximum allowed encoded input size in bytes (default 1 MB)
 * @returns {Promise<{
 *   status: 'ACCEPT'|'AUTO_CORRECT'|'RETRY'|'MANUAL_REVIEW',
 *   isSecurityFailure: boolean,
 *   issues: Array<{code: string, severity: string, message: string}>,
 *   normalizedBuffer: Buffer|null,
 *   mimeType: string|null,
 *   extension: string|null,
 *   width: number|null,
 *   height: number|null,
 *   metrics: Object,
 *   wasAutoCorrected: boolean,
 * }>}
 */
export async function validateAndNormalizeStudentMedia(input, options = {}) {
  const startTime = Date.now();
  const type = options.type === 'signature' ? 'signature' : 'photo';
  const source = options.source || 'unknown';
  const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;

  const failSecurity = (code, message = null) => {
    logger.warn({ type, source, code, durationMs: Date.now() - startTime }, '[MEDIA_VALIDATION_SECURITY_REJECT]');
    return {
      status: MEDIA_STATUS.RETRY,
      isSecurityFailure: true,
      issues: [makeIssue(code, 'security', message)],
      normalizedBuffer: null,
      mimeType: null,
      extension: null,
      width: null,
      height: null,
      metrics: {},
      wasAutoCorrected: false,
    };
  };

  // Stage 1A: Parse & bound raw input size
  const parsed = await parseMediaInputToBuffer(input, maxBytes);
  if (parsed.errorCode) {
    return failSecurity(parsed.errorCode, parsed.message);
  }

  const rawBuffer = parsed.buffer;

  // Stage 1B: Block active content (SVG/XML/HTML) before decoding
  if (looksLikeActiveContent(rawBuffer)) {
    return failSecurity(MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT);
  }

  // Stage 1C: Authoritative decode & format/dimension verification with Sharp
  let meta;
  try {
    const inspector = sharp(rawBuffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'truncated',
    });
    meta = await inspector.metadata();
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('pixel limit') || msg.includes('exceeds')) {
      return failSecurity(MEDIA_ISSUE_CODES.IMAGE_DIMENSIONS_TOO_LARGE);
    }
    return failSecurity(MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED);
  }

  if (!meta || !ALLOWED_DECODED_FORMATS.has(meta.format)) {
    return failSecurity(MEDIA_ISSUE_CODES.INVALID_IMAGE_FORMAT);
  }

  const inputPixels = (meta.width || 0) * (meta.height || 0);
  if (
    !meta.width ||
    !meta.height ||
    meta.width > MAX_INPUT_DIMENSION ||
    meta.height > MAX_INPUT_DIMENSION ||
    inputPixels > MAX_INPUT_PIXELS
  ) {
    return failSecurity(MEDIA_ISSUE_CODES.IMAGE_DIMENSIONS_TOO_LARGE);
  }

  // Stage 2: Safe normalization (EXIF auto-orient, sRGB, strip metadata, preserve aspect ratio)
  const exifOrientation = meta.orientation || 1;
  const wasExifRotated = exifOrientation >= 2 && exifOrientation <= 8;

  let normalizedBuffer;
  let outputInfo;
  let outputMimeType = 'image/webp';
  let outputExtension = 'webp';
  let qualityAnalysis;

  try {
    let pipeline = sharp(rawBuffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'truncated',
    })
      .rotate() // EXIF auto-orient ONLY (never guesses pixel rotation)
      .toColourspace('srgb');

    if (type === 'signature') {
      // Flatten alpha only on the working RGB buffer used for quality checks & ink extraction
      if (meta.hasAlpha) {
        pipeline = pipeline.flatten({ background: { r: 255, g: 255, b: 255 } });
      }
      pipeline = pipeline.resize(OUTPUT_MAX_DIMENSION, OUTPUT_MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      });

      const { data: workingRgb, info: rgbInfo } = await pipeline
        .raw()
        .toBuffer({ resolveWithObject: true });

      // Ensure working RGB PNG buffer for existing signature quality checks
      const workingPng = await sharp(workingRgb, {
        raw: { width: rgbInfo.width, height: rgbInfo.height, channels: rgbInfo.channels },
      })
        .png({ compressionLevel: 3 })
        .toBuffer();

      // Run Stage 4 quality analysis on working RGB image BEFORE background removal
      const rawQualityAnalysis = await analyzeSignatureQuality(
        workingPng,
        rgbInfo.width,
        rgbInfo.height,
        exifOrientation
      );

      // Extract transparent RGBA PNG + clutter removal + PCA auto-rotation (90° + deskew) + tight crop
      const rgbOnly =
        rgbInfo.channels === 3
          ? workingRgb
          : await sharp(workingRgb, {
              raw: { width: rgbInfo.width, height: rgbInfo.height, channels: rgbInfo.channels },
            })
              .removeAlpha()
              .raw()
              .toBuffer();

      const hasFatalRawError = rawQualityAnalysis.issues.some((i) => i.severity === 'error');
      const isUnrecoverablyDark =
        (rawQualityAnalysis.metrics?.rawDarkRatio ?? 0) > 0.65 &&
        (rawQualityAnalysis.metrics?.inkRatio ?? 0) > 0.45;

      const extracted = await processSignatureToTransparentPng(
        rgbOnly,
        rgbInfo.width,
        rgbInfo.height
      );

      normalizedBuffer = extracted.data;
      outputInfo = extracted.info;
      outputMimeType = 'image/png';
      outputExtension = 'png';

      const sigAutoCorrected =
        extracted.clutterRemoved ||
        extracted.autoRotated90 ||
        extracted.autoDeskewed ||
        extracted.autoCropped;

      // Re-validate cleaned signature if auto-correction ran and raw input wasn't unrecoverably dark.
      // This allows dim/gray paper captures (raw bgLuminance ~150-185, low raw contrastDelta)
      // whose extracted transparent PNG is crisp & high-contrast to pass as AUTO_CORRECT.
      const isRawBlank = rawQualityAnalysis.issues.some((i) => i.code === MEDIA_ISSUE_CODES.SIGNATURE_BLANK);
      if (sigAutoCorrected && !isUnrecoverablyDark && !isRawBlank) {
        const cleanedPng = await sharp(normalizedBuffer)
          .flatten({ background: { r: 255, g: 255, b: 255 } })
          .png({ compressionLevel: 3 })
          .toBuffer();

        const cleanedQuality = await analyzeSignatureQuality(
          cleanedPng,
          outputInfo.width,
          outputInfo.height,
          exifOrientation
        );

        const cleanedIssues = [...cleanedQuality.issues];
        // Ignore border/noise warnings ONLY when we demonstrably removed clutter/rotated cleanly
        const filteredIssues = cleanedIssues.filter((issue) => {
          if (issue.severity === 'error') return true;
          if (issue.code === MEDIA_ISSUE_CODES.SIGNATURE_NOISY && extracted.clutterRemoved) {
            return (cleanedQuality.metrics?.rawDarkRatio ?? 0) > 0.35;
          }
          if (issue.code === MEDIA_ISSUE_CODES.SIGNATURE_CROPPED && extracted.clutterRemoved) {
            return (cleanedQuality.metrics?.borderInkFraction ?? 0) >= 0.08;
          }
          if (issue.code === MEDIA_ISSUE_CODES.ORIENTATION_SUSPECT && extracted.autoRotated90) {
            return outputInfo.height > outputInfo.width * 1.15;
          }
          return true;
        });

        qualityAnalysis = {
          issues: filteredIssues,
          metrics: {
            ...cleanedQuality.metrics,
            clutterRemoved: extracted.clutterRemoved,
            autoRotated90: extracted.autoRotated90,
            autoDeskewed: extracted.autoDeskewed,
            deskewAngleDeg: extracted.deskewAngleDeg,
            thetaBefore: extracted.thetaBefore,
            thetaAfter: extracted.thetaAfter,
            autoCropped: extracted.autoCropped,
          },
          _sigAutoCorrected: sigAutoCorrected,
          _sigAutoRotated: extracted.autoRotated90 || extracted.autoDeskewed,
          _sigAutoCropped: extracted.clutterRemoved || extracted.autoCropped,
        };
      } else {
        qualityAnalysis = {
          ...rawQualityAnalysis,
          metrics: {
            ...rawQualityAnalysis.metrics,
            clutterRemoved: extracted.clutterRemoved,
            autoRotated90: extracted.autoRotated90,
            autoDeskewed: extracted.autoDeskewed,
            deskewAngleDeg: extracted.deskewAngleDeg,
            thetaBefore: extracted.thetaBefore,
            thetaAfter: extracted.thetaAfter,
            autoCropped: extracted.autoCropped,
          },
          _sigAutoCorrected: false,
          _sigAutoRotated: false,
          _sigAutoCropped: false,
        };
      }
    } else {
      pipeline = pipeline.resize(OUTPUT_MAX_DIMENSION, OUTPUT_MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      });

      // Metadata stripped automatically because .withMetadata() is NOT called
      const result = await pipeline
        .webp({ quality: 82, effort: 4 })
        .toBuffer({ resolveWithObject: true });

      normalizedBuffer = result.data;
      outputInfo = result.info;

      qualityAnalysis = await analyzePhotoQuality(
        normalizedBuffer,
        outputInfo.width,
        outputInfo.height,
        exifOrientation
      );
    }
  } catch (normErr) {
    logger.warn({ type, source, err: normErr?.message }, '[MEDIA_VALIDATION_NORMALIZE_FAILED]');
    return failSecurity(MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED);
  }

  // Ensure normalized output also stays non-empty
  if (!normalizedBuffer || normalizedBuffer.length === 0) {
    return failSecurity(MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED);
  }

  const issues = [...qualityAnalysis.issues];
  let wasAutoCorrected = false;

  if (wasExifRotated || qualityAnalysis._sigAutoRotated) {
    wasAutoCorrected = true;
    issues.push(makeIssue(MEDIA_ISSUE_CODES.ORIENTATION_CORRECTED, 'info'));
  }
  if (qualityAnalysis._sigAutoCropped) {
    wasAutoCorrected = true;
    issues.push(makeIssue(MEDIA_ISSUE_CODES.SIGNATURE_AUTO_CROPPED, 'info'));
  }
  if (qualityAnalysis._sigAutoCorrected) {
    wasAutoCorrected = true;
  }

  // Deduplicate issues by code, keeping the highest severity entry per code
  const sevRank = { security: 3, error: 2, warning: 1, info: 0 };
  const issueByCode = new Map();
  for (const iss of issues) {
    const prev = issueByCode.get(iss.code);
    if (!prev || (sevRank[iss.severity] ?? 0) > (sevRank[prev.severity] ?? 0)) {
      issueByCode.set(iss.code, iss);
    }
  }
  const dedupedIssues = Array.from(issueByCode.values());

  const hasError = dedupedIssues.some((i) => i.severity === 'error');
  const hasWarning = dedupedIssues.some((i) => i.severity === 'warning');

  let status = MEDIA_STATUS.ACCEPT;
  if (hasError) {
    status = MEDIA_STATUS.RETRY;
  } else if (hasWarning) {
    status = MEDIA_STATUS.MANUAL_REVIEW;
  } else if (wasAutoCorrected) {
    status = MEDIA_STATUS.AUTO_CORRECT;
  }

  logger.info(
    {
      type,
      source,
      status,
      issueCodes: dedupedIssues.map((i) => i.code),
      wasAutoCorrected,
      width: outputInfo.width,
      height: outputInfo.height,
      mimeType: outputMimeType,
      outputBytes: normalizedBuffer.length,
      durationMs: Date.now() - startTime,
    },
    '[MEDIA_VALIDATION_COMPLETE]'
  );

  return {
    status,
    isSecurityFailure: false,
    issues: dedupedIssues,
    normalizedBuffer,
    mimeType: outputMimeType,
    extension: outputExtension,
    width: outputInfo.width,
    height: outputInfo.height,
    metrics: qualityAnalysis.metrics,
    wasAutoCorrected,
  };
}

/**
 * Formats a validation failure result into a safe, student-friendly API error payload.
 * Never exposes filesystem paths, stack traces, internal keys, or raw Base64.
 */
export function buildValidationErrorPayload(result, mediaLabel = 'Image') {
  const primaryIssue = result?.issues?.find((i) => i.severity === 'security' || i.severity === 'error')
    || result?.issues?.[0];

  return {
    error: primaryIssue?.message || `${mediaLabel} failed validation. Please upload a clearer image.`,
    validationStatus: result?.status || MEDIA_STATUS.RETRY,
    code: primaryIssue?.code || MEDIA_ISSUE_CODES.IMAGE_DECODE_FAILED,
    issues: (result?.issues || []).map(({ code, severity, message }) => ({
      code,
      severity,
      message,
    })),
    isSecurityFailure: Boolean(result?.isSecurityFailure),
  };
}

/**
 * Returns true when a validation result is safe to persist in storage.
 * Only ACCEPT and AUTO_CORRECT are persisted automatically.
 * RETRY and MANUAL_REVIEW are NOT silently accepted while persistent review queues are excluded.
 */
export function isValidationPersistable(result) {
  return (
    Boolean(result) &&
    !result.isSecurityFailure &&
    Buffer.isBuffer(result.normalizedBuffer) &&
    (result.status === MEDIA_STATUS.ACCEPT || result.status === MEDIA_STATUS.AUTO_CORRECT)
  );
}

/**
 * Converts a validated normalization result to a canonical data URI for storage providers.
 * Ensures Local, Cloudinary, and S3 providers persist the exact normalized format & MIME type.
 */
export function toNormalizedDataUri(result) {
  if (!result || !Buffer.isBuffer(result.normalizedBuffer)) {
    throw new Error('Cannot serialize unvalidated media result.');
  }
  const mime = result.mimeType || 'image/webp';
  return `data:${mime};base64,${result.normalizedBuffer.toString('base64')}`;
}
