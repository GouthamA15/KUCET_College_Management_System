import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import PizZip from 'pizzip';
import sharp from 'sharp';
import { and, asc, eq, inArray, like, or } from 'drizzle-orm';
import { db } from '@/db';
import { studentAdmissionDrafts } from '@/db/schema';
import AdmissionFormPDF from '@/pdf/templates/AdmissionFormPDF';
import { getInstitutionalLogoDataUrl } from '@/lib/institutional-logo';
import { generateAdmissionQrDataUrl } from '@/lib/admission-qr';
import { getPermanentAddressFromDetails, getContactAddressFromDetails } from '@/lib/address-utils';
import { decrypt } from '@/lib/encryption';
import { formatDate } from '@/lib/date';
import { COLLEGE_CONFIG } from '@/lib/college-config';
import { ADMISSION_EXAM_OPTIONS } from '@/lib/admission-workspace';
import { getStorageProvider } from '@/lib/providers/storage/factory';
import logger from '@/lib/logger';

export const ALLOWED_ADMISSION_DOWNLOAD_ROLES = Object.freeze([
  'admission',
  'admin',
  'super_admin',
  'principal',
]);

export const WORKFLOW_STATUS_MAP = Object.freeze({
  draft: 'DRAFT',
  finalize: 'PROCESSED',
});

export const MAX_BULK_EXPORT_SIZE = 100;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 16_000_000;

export class AdmissionDownloadError extends Error {
  constructor(message, statusCode = 400, details = null) {
    super(message);
    this.name = 'AdmissionDownloadError';
    this.statusCode = statusCode;
    this.status = statusCode;
    this.details = details;
  }
}

/**
 * Strictly authorizes staff roles allowed to download admission forms.
 * Generic 'staff', 'faculty', 'hod', 'scholarship', and 'student' roles are denied.
 */
export function authorizeAdmissionDownload(user) {
  if (!user || !user.role) {
    throw new AdmissionDownloadError('Authentication required.', 401);
  }
  const role = String(user.role).trim().toLowerCase();
  if (!ALLOWED_ADMISSION_DOWNLOAD_ROLES.includes(role)) {
    throw new AdmissionDownloadError(
      'Access denied: Authorized admission staff, principal, or admin role required.',
      403
    );
  }
  return true;
}

/**
 * Validates and resolves the workflow discriminator to its canonical DB status.
 */
export function resolveWorkflowStatus(workflow) {
  const normalized = String(workflow || '').trim().toLowerCase();
  const status = WORKFLOW_STATUS_MAP[normalized];
  if (!status) {
    throw new AdmissionDownloadError(
      "Invalid workflow. Expected 'draft' or 'finalize'.",
      400
    );
  }
  return { workflow: normalized, status };
}

/**
 * Normalizes a branch filter value against COLLEGE_CONFIG.branches.
 * Returns 'ALL' when requesting all branches, or canonical uppercase branch name.
 */
export function normalizeBranchFilter(branch) {
  if (!branch) return 'ALL';
  const trimmed = String(branch).trim().toUpperCase();
  if (!trimmed || trimmed === 'ALL' || trimmed === 'ALL BRANCHES') {
    return 'ALL';
  }
  const match = COLLEGE_CONFIG.branches.find(
    (b) => b.name.toUpperCase() === trimmed || b.code.toUpperCase() === trimmed
  );
  if (!match) {
    throw new AdmissionDownloadError(`Invalid branch parameter: ${branch}`, 400);
  }
  return match.name.toUpperCase();
}

/**
 * Normalizes an optional entrance exam filter.
 */
export function normalizeExamFilter(entranceExam) {
  if (!entranceExam) return null;
  const trimmed = String(entranceExam).trim().toUpperCase();
  if (!trimmed || trimmed === 'ALL') return null;
  const match = ADMISSION_EXAM_OPTIONS.find((opt) => opt.toUpperCase() === trimmed);
  if (!match) {
    throw new AdmissionDownloadError(`Invalid entrance exam parameter: ${entranceExam}`, 400);
  }
  return match;
}

/**
 * Normalizes an optional entry/admission year filter.
 */
export function normalizeYearFilter(entryYear) {
  if (entryYear === null || entryYear === undefined || entryYear === '') return null;
  const parsed = parseInt(String(entryYear).trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
    throw new AdmissionDownloadError('Invalid admission year parameter.', 400);
  }
  return parsed;
}

/**
 * Sanitizes a string for safe use as a PDF or ZIP filename segment.
 * Prevents path traversal, slashes, null bytes, and special filesystem chars.
 */
export function sanitizeFilenameSegment(value, fallback = 'STUDENT') {
  const cleaned = String(value || '')
    .replace(/[/\\]/g, '')
    .replace(/\.\.+/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

/**
 * Returns the canonical safe identifier label for a draft record.
 * Prefers roll_no when present; otherwise uses APP-<id>.
 */
export function getCanonicalIdentifier(draft) {
  const rawRoll = draft?.roll_no ? String(draft.roll_no).trim().toUpperCase() : '';
  if (rawRoll) return rawRoll;
  return `APP-${draft?.id ?? 'UNKNOWN'}`;
}

/**
 * Builds a unique, path-traversal-safe PDF entry filename for a draft record.
 */
export function buildSafePdfFilename(draft, usedNames = new Set()) {
  const baseId = sanitizeFilenameSegment(getCanonicalIdentifier(draft), `APP-${draft?.id ?? 'UNKNOWN'}`);
  let candidate = `${baseId}_Admission_Form.pdf`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${baseId}_${counter}_Admission_Form.pdf`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Builds a safe ZIP archive filename from workflow, branch, and optional year.
 */
export function buildZipFilename({ workflow, branch = 'ALL', entryYear = null, mode = 'branch' }) {
  const branchLabel = sanitizeFilenameSegment(branch === 'ALL' ? 'ALL_BRANCHES' : branch, 'BRANCH');
  const workflowLabel = workflow === 'finalize' ? 'Finalize' : 'Draft';
  const yearLabel = entryYear ? `_${entryYear}` : '';
  const modeLabel = mode === 'selected' ? '_Selected' : mode === 'custom' ? '_Custom' : '';
  return `${branchLabel}_${workflowLabel}${modeLabel}_Admission_Forms${yearLabel}.zip`;
}

/**
 * Parses a custom student list (newline and/or comma separated).
 * Trims whitespace, ignores blanks, normalizes uppercase, and detects duplicates.
 */
export function parseCustomIdentifiers(rawInput) {
  const tokens = Array.isArray(rawInput)
    ? rawInput.flatMap((item) => String(item ?? '').split(/[\r\n,]+/))
    : String(rawInput ?? '').split(/[\r\n,]+/);

  const cleaned = tokens.map((t) => t.trim().toUpperCase()).filter(Boolean);
  const seen = new Set();
  const unique = [];
  const duplicates = [];

  for (const token of cleaned) {
    if (seen.has(token)) {
      duplicates.push(token);
    } else {
      seen.add(token);
      unique.push(token);
    }
  }

  return {
    totalProvided: cleaned.length,
    unique,
    duplicates: [...new Set(duplicates)],
  };
}

/**
 * Extracts a numeric draft ID from either digits ("42") or "APP-42".
 */
function extractDraftIdFromIdentifier(identifier) {
  const str = String(identifier || '').trim().toUpperCase();
  if (/^\d+$/.test(str)) {
    const id = Number(str);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  const appMatch = /^APP-(\d+)$/.exec(str);
  if (appMatch) {
    const id = Number(appMatch[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  return null;
}

/**
 * Formats an Aadhaar number for readable display on the printed form.
 */
function formatAadhaar(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12) {
    return digits.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3');
  }
  return String(raw || '').trim();
}

/**
 * Safely decrypts an encrypted field; returns empty string if absent or unreadable.
 */
function safeDecrypt(value) {
  if (!value) return '';
  try {
    return String(decrypt(value) || '').trim();
  } catch {
    return '';
  }
}

/**
 * Resolves a stored image value (data URI, Buffer, or storage key/URL) into a
 * normalized Sharp-verified data URI suitable for @react-pdf/renderer.
 * Missing or unreadable images gracefully return null so PDF generation never crashes.
 */
export async function resolveImageToDataUri(value, format = 'jpeg') {
  if (!value) return null;

  try {
    let rawBuf = null;

    if (Buffer.isBuffer(value)) {
      rawBuf = value;
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return null;

      if (trimmed.startsWith('data:image/')) {
        const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
        if (!match) return null;
        rawBuf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      } else if (/^https?:\/\//i.test(trimmed)) {
        const res = await fetch(trimmed, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        rawBuf = Buffer.from(await res.arrayBuffer());
      } else {
        // Storage key (relative path)
        try {
          const storage = getStorageProvider();
          if (typeof storage?.getBuffer === 'function') {
            rawBuf = await storage.getBuffer(trimmed);
          } else if (typeof storage?.download === 'function') {
            rawBuf = await storage.download(trimmed);
          } else if (typeof storage?.getUrl === 'function') {
            const url = storage.getUrl(trimmed);
            if (url && /^https?:\/\//i.test(url)) {
              const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
              if (res.ok) {
                rawBuf = Buffer.from(await res.arrayBuffer());
              }
            }
          }
        } catch (storageErr) {
          logger.warn({ err: storageErr?.message }, 'Unable to retrieve image from storage for admission PDF');
          return null;
        }
      }
    }

    if (!rawBuf || rawBuf.length < 12 || rawBuf.length > MAX_IMAGE_BYTES) {
      return null;
    }

    const instance = sharp(rawBuf, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'truncated' });
    const meta = await instance.metadata();
    if (!meta || !['jpeg', 'png', 'webp'].includes(meta.format)) {
      return null;
    }
    if (!meta.width || !meta.height || meta.width > MAX_IMAGE_DIMENSION || meta.height > MAX_IMAGE_DIMENSION) {
      return null;
    }

    if (format === 'png') {
      const pngBuf = await instance.rotate().png().toBuffer();
      return `data:image/png;base64,${pngBuf.toString('base64')}`;
    }

    const jpegBuf = await instance.rotate().jpeg({ quality: 90, mozjpeg: true }).toBuffer();
    return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
  } catch (err) {
    logger.warn({ err: err?.message }, 'Skipping unreadable image while generating admission PDF');
    return null;
  }
}

/**
 * Maps a student_admission_drafts database row into the exact canonical formData
 * shape expected by src/pdf/templates/AdmissionFormPDF.js.
 */
export async function mapDraftToFormData(draft) {
  const [photo, signature] = await Promise.all([
    resolveImageToDataUri(draft.pfp, 'jpeg'),
    resolveImageToDataUri(draft.signature, 'png'),
  ]);

  const permanentAddress = getPermanentAddressFromDetails(draft) || '';
  const presentAddress = draft.is_current_same_as_permanent
    ? permanentAddress
    : getContactAddressFromDetails(draft) || '';

  return {
    admission_no: draft.roll_no ? String(draft.roll_no).trim().toUpperCase() : `APP-${draft.id}`,
    academic_year: String(draft.admission_year || '').trim(),
    branch: String(draft.branch || '').trim(),
    qualifying_exam: String(draft.entrance_exam || '').trim(),
    name: String(draft.name || '').trim().toUpperCase(),
    father_name: String(draft.father_name || '').trim(),
    mother_name: String(draft.mother_name || '').trim(),
    guardian_name: String(draft.guardian_name || '').trim(),
    date_of_birth: draft.dob ? formatDate(draft.dob, '') : '',
    gender: String(draft.gender || '').trim().toUpperCase(),
    nationality: String(draft.nationality || 'Indian').trim(),
    religion: String(draft.religion || '').trim(),
    category: String(draft.category || '').trim(),
    sub_caste: String(draft.sub_caste || '').trim(),
    mother_tongue: String(draft.mother_tongue || '').trim(),
    place_of_birth: String(draft.place_of_birth || '').trim(),
    blood_group: String(draft.blood_group || '').trim(),
    father_occupation: String(draft.father_occupation || '').trim(),
    annual_income: draft.annual_income ? String(draft.annual_income).trim() : '',
    aadhaar_no: formatAadhaar(safeDecrypt(draft.aadhaar_no)),
    student_mobile: safeDecrypt(draft.student_mobile),
    guardian_mobile: safeDecrypt(draft.guardian_mobile),
    email: String(draft.email || '').trim().toLowerCase(),
    identification_mark_1: String(draft.identification_mark_1 || '').trim(),
    identification_mark_2: String(draft.identification_mark_2 || '').trim(),
    seat_allotted_category: String(draft.seat_allotted_category || '').trim(),
    exam_rank: draft.exam_rank !== null && draft.exam_rank !== undefined ? String(draft.exam_rank).trim() : '',
    area_status: String(draft.area_status || '').trim(),
    fee_reimbursement: String(draft.fee_reimbursement || 'NO').trim(),
    present_address: presentAddress,
    permanent_address: permanentAddress,
    photo,
    signature,
    date: formatDate(new Date()),
  };
}

/**
 * Generates an admission form PDF buffer using the canonical AdmissionFormPDF template.
 */
export async function generateAdmissionPdfBuffer(draft, sharedAssets = null) {
  const logoUrl = sharedAssets?.logoUrl ?? getInstitutionalLogoDataUrl();
  let admissionUrl = sharedAssets?.admissionUrl;
  let qrCodeUrl = sharedAssets?.qrCodeUrl;

  if (!qrCodeUrl) {
    const qr = await generateAdmissionQrDataUrl();
    admissionUrl = qr.url;
    qrCodeUrl = qr.dataUrl;
  }

  const formData = await mapDraftToFormData(draft);
  const pdfBuffer = await renderToBuffer(
    React.createElement(AdmissionFormPDF, {
      data: formData,
      logoUrl,
      qrCodeUrl,
      admissionUrl,
    })
  );

  return Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
}

/**
 * Fetches a single draft record and enforces workflow isolation.
 */
export async function getEligibleDraftById({ id, workflow, branch = null }) {
  const { status: expectedStatus } = resolveWorkflowStatus(workflow);
  const numericId = parseInt(String(id), 10);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    throw new AdmissionDownloadError('Invalid admission record ID.', 400);
  }

  const rows = await db
    .select()
    .from(studentAdmissionDrafts)
    .where(eq(studentAdmissionDrafts.id, numericId))
    .limit(1);

  if (rows.length === 0) {
    throw new AdmissionDownloadError('Admission record not found.', 404);
  }

  const draft = rows[0];
  if (draft.status !== expectedStatus) {
    throw new AdmissionDownloadError(
      `This record is not eligible for the ${workflow} download workflow.`,
      409
    );
  }

  if (branch) {
    const normalizedBranch = normalizeBranchFilter(branch);
    if (normalizedBranch !== 'ALL' && String(draft.branch || '').toUpperCase() !== normalizedBranch) {
      throw new AdmissionDownloadError('Admission record does not belong to the specified branch.', 403);
    }
  }

  return draft;
}

/**
 * Queries all eligible drafts matching branch/exam/year/status without pagination limits.
 */
export async function getEligibleBranchDrafts({ workflow, branch = 'ALL', entranceExam = null, entryYear = null }) {
  const { status: expectedStatus } = resolveWorkflowStatus(workflow);
  const normalizedBranch = normalizeBranchFilter(branch);
  const normalizedExam = normalizeExamFilter(entranceExam);
  const normalizedYear = normalizeYearFilter(entryYear);

  const conditions = [eq(studentAdmissionDrafts.status, expectedStatus)];
  if (normalizedBranch !== 'ALL') {
    conditions.push(eq(studentAdmissionDrafts.branch, normalizedBranch));
  }
  if (normalizedExam) {
    conditions.push(eq(studentAdmissionDrafts.entrance_exam, normalizedExam));
  }
  if (normalizedYear) {
    conditions.push(like(studentAdmissionDrafts.admission_year, `${normalizedYear}%`));
  }

  return db
    .select()
    .from(studentAdmissionDrafts)
    .where(and(...conditions))
    .orderBy(asc(studentAdmissionDrafts.name), asc(studentAdmissionDrafts.id));
}

/**
 * Validates a list of custom student identifiers against workflow status and optional branch.
 * Matches numeric draft ID, APP-<id>, or normalized roll_no.
 */
export async function resolveCustomIdentifiers({ identifiers, workflow, branch = null }) {
  const { status: expectedStatus } = resolveWorkflowStatus(workflow);
  const normalizedBranch = normalizeBranchFilter(branch);
  const parsed = parseCustomIdentifiers(identifiers);

  if (parsed.unique.length === 0) {
    throw new AdmissionDownloadError('Please provide at least one valid student identifier.', 400);
  }

  const numericIds = [];
  const rollCandidates = [];
  for (const token of parsed.unique) {
    const extractedId = extractDraftIdFromIdentifier(token);
    if (extractedId !== null) {
      numericIds.push(extractedId);
    }
    rollCandidates.push(token);
  }

  const orConditions = [];
  if (numericIds.length > 0) {
    orConditions.push(inArray(studentAdmissionDrafts.id, numericIds));
  }
  if (rollCandidates.length > 0) {
    orConditions.push(inArray(studentAdmissionDrafts.roll_no, rollCandidates));
  }

  const matchedRows = orConditions.length > 0
    ? await db.select().from(studentAdmissionDrafts).where(or(...orConditions))
    : [];

  const byId = new Map();
  const byRoll = new Map();
  for (const row of matchedRows) {
    byId.set(row.id, row);
    if (row.roll_no) {
      byRoll.set(String(row.roll_no).trim().toUpperCase(), row);
    }
  }

  const validRecords = [];
  const duplicates = [...parsed.duplicates];
  const seenDraftIds = new Set();
  const notFound = [];
  const wrongWorkflow = [];
  const wrongBranch = [];

  for (const token of parsed.unique) {
    const extractedId = extractDraftIdFromIdentifier(token);
    const match = (extractedId !== null ? byId.get(extractedId) : null) || byRoll.get(token) || null;

    if (!match) {
      notFound.push(token);
      continue;
    }

    if (match.status !== expectedStatus) {
      wrongWorkflow.push(token);
      continue;
    }

    if (normalizedBranch !== 'ALL' && String(match.branch || '').toUpperCase() !== normalizedBranch) {
      wrongBranch.push(token);
      continue;
    }

    if (seenDraftIds.has(match.id)) {
      duplicates.push(token);
    } else {
      seenDraftIds.add(match.id);
      validRecords.push(match);
    }
  }

  return {
    totalProvided: parsed.totalProvided,
    uniqueCount: parsed.unique.length,
    duplicates: [...new Set(duplicates)],
    validRecords,
    notFound,
    wrongWorkflow,
    wrongBranch,
  };
}

/**
 * Revalidates a list of selected draft IDs against workflow status and optional branch.
 */
export async function resolveSelectedDraftIds({ ids, workflow, branch = null }) {
  const { status: expectedStatus } = resolveWorkflowStatus(workflow);
  const normalizedBranch = normalizeBranchFilter(branch);

  const uniqueIds = [];
  const duplicateIds = [];
  const seen = new Set();

  for (const rawId of Array.isArray(ids) ? ids : []) {
    const id = parseInt(String(rawId), 10);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (seen.has(id)) {
      duplicateIds.push(`APP-${id}`);
    } else {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  if (uniqueIds.length === 0) {
    throw new AdmissionDownloadError('Please select at least one student record.', 400);
  }

  const rows = await db
    .select()
    .from(studentAdmissionDrafts)
    .where(inArray(studentAdmissionDrafts.id, uniqueIds));

  const byId = new Map(rows.map((r) => [r.id, r]));
  const validRecords = [];
  const notFound = [];
  const wrongWorkflow = [];
  const wrongBranch = [];

  for (const id of uniqueIds) {
    const row = byId.get(id);
    const label = `APP-${id}`;
    if (!row) {
      notFound.push(label);
      continue;
    }
    if (row.status !== expectedStatus) {
      wrongWorkflow.push(label);
      continue;
    }
    if (normalizedBranch !== 'ALL' && String(row.branch || '').toUpperCase() !== normalizedBranch) {
      wrongBranch.push(label);
      continue;
    }
    validRecords.push(row);
  }

  return {
    totalProvided: Array.isArray(ids) ? ids.length : 0,
    uniqueCount: uniqueIds.length,
    duplicates: [...new Set(duplicateIds)],
    validRecords,
    notFound,
    wrongWorkflow,
    wrongBranch,
  };
}

/**
 * Generates an operational, non-sensitive plain text export summary for inclusion in the ZIP.
 */
export function buildExportManifestText(summary) {
  const lines = [
    'KUCET CMS - Admission Form Bulk Export Summary',
    `Workflow: ${summary.workflow}`,
    `Mode: ${summary.mode}`,
    `Branch Filter: ${summary.branch}`,
    `Generated At: ${new Date().toISOString()}`,
    '',
    `Requested: ${summary.requested}`,
    `Successfully Generated: ${summary.generated}`,
    `Duplicates Ignored: ${summary.duplicateCount}`,
    `Not Found: ${summary.notFoundCount}`,
    `Not Eligible (Wrong Workflow): ${summary.wrongWorkflowCount}`,
    `Wrong Branch: ${summary.wrongBranchCount}`,
    `PDF Generation Failed: ${summary.failedCount}`,
  ];

  if (summary.duplicates.length > 0) {
    lines.push('', `Duplicate Identifiers: ${summary.duplicates.join(', ')}`);
  }
  if (summary.notFound.length > 0) {
    lines.push('', `Not Found: ${summary.notFound.join(', ')}`);
  }
  if (summary.wrongWorkflow.length > 0) {
    lines.push('', `Not Eligible for Workflow: ${summary.wrongWorkflow.join(', ')}`);
  }
  if (summary.wrongBranch.length > 0) {
    lines.push('', `Wrong Branch: ${summary.wrongBranch.join(', ')}`);
  }
  if (summary.failed.length > 0) {
    lines.push('', `PDF Generation Failed: ${summary.failed.join(', ')}`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Packages eligible admission forms into a single ZIP buffer using PizZip.
 * Never returns an empty ZIP and always reports partial failures explicitly.
 */
export async function generateBulkAdmissionFormsZip({
  workflow,
  mode,
  branch = 'ALL',
  entranceExam = null,
  entryYear = null,
  ids = [],
  identifiers = '',
}) {
  const { workflow: normalizedWorkflow } = resolveWorkflowStatus(workflow);
  const normalizedBranch = normalizeBranchFilter(branch);

  if (!['branch', 'selected', 'custom'].includes(mode)) {
    throw new AdmissionDownloadError("Invalid export mode. Expected 'branch', 'selected', or 'custom'.", 400);
  }

  let resolution;
  if (mode === 'branch') {
    const records = await getEligibleBranchDrafts({
      workflow: normalizedWorkflow,
      branch: normalizedBranch,
      entranceExam,
      entryYear,
    });
    resolution = {
      totalProvided: records.length,
      uniqueCount: records.length,
      duplicates: [],
      validRecords: records,
      notFound: [],
      wrongWorkflow: [],
      wrongBranch: [],
    };
  } else if (mode === 'selected') {
    resolution = await resolveSelectedDraftIds({
      ids,
      workflow: normalizedWorkflow,
      branch: null,
    });
  } else {
    resolution = await resolveCustomIdentifiers({
      identifiers,
      workflow: normalizedWorkflow,
      branch: null,
    });
  }

  if (resolution.validRecords.length === 0) {
    throw new AdmissionDownloadError(
      'No eligible admission forms found matching your request.',
      404,
      {
        requested: resolution.totalProvided,
        notFound: resolution.notFound,
        wrongWorkflow: resolution.wrongWorkflow,
        wrongBranch: resolution.wrongBranch,
        duplicates: resolution.duplicates,
      }
    );
  }

  if (resolution.validRecords.length > MAX_BULK_EXPORT_SIZE) {
    throw new AdmissionDownloadError(
      `Export exceeds maximum limit of ${MAX_BULK_EXPORT_SIZE} admission forms (${resolution.validRecords.length} matched). Narrow your branch or filter and retry.`,
      400
    );
  }

  // Share static branding and QR across all PDFs in this export batch
  const logoUrl = getInstitutionalLogoDataUrl();
  const qr = await generateAdmissionQrDataUrl();
  const sharedAssets = {
    logoUrl,
    admissionUrl: qr.url,
    qrCodeUrl: qr.dataUrl,
  };

  const zip = new PizZip();
  const usedNames = new Set();
  const failed = [];
  let generated = 0;

  for (const draft of resolution.validRecords) {
    const identifier = getCanonicalIdentifier(draft);
    try {
      const pdfBuffer = await generateAdmissionPdfBuffer(draft, sharedAssets);
      const entryName = buildSafePdfFilename(draft, usedNames);
      zip.file(entryName, pdfBuffer);
      generated++;
    } catch (err) {
      logger.error(
        { draftId: draft.id, workflow: normalizedWorkflow, err: err?.message },
        'Failed to generate PDF during bulk admission form export'
      );
      failed.push(identifier);
    }
  }

  if (generated === 0) {
    throw new AdmissionDownloadError(
      'Failed to generate any admission form PDFs. Please try again later.',
      500,
      { failed }
    );
  }

  const summary = {
    workflow: normalizedWorkflow,
    mode,
    branch: normalizedBranch,
    requested: resolution.totalProvided,
    generated,
    duplicateCount: resolution.duplicates.length,
    notFoundCount: resolution.notFound.length,
    wrongWorkflowCount: resolution.wrongWorkflow.length,
    wrongBranchCount: resolution.wrongBranch.length,
    failedCount: failed.length,
    duplicates: resolution.duplicates,
    notFound: resolution.notFound,
    wrongWorkflow: resolution.wrongWorkflow,
    wrongBranch: resolution.wrongBranch,
    failed,
  };

  const hasIssues =
    summary.duplicateCount > 0 ||
    summary.notFoundCount > 0 ||
    summary.wrongWorkflowCount > 0 ||
    summary.wrongBranchCount > 0 ||
    summary.failedCount > 0;

  if (hasIssues) {
    zip.file('EXPORT_SUMMARY.txt', buildExportManifestText(summary));
  }

  const buffer = zip.generate({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const filename = buildZipFilename({
    workflow: normalizedWorkflow,
    branch: normalizedBranch,
    entryYear: normalizeYearFilter(entryYear),
    mode,
  });

  return {
    buffer,
    filename,
    summary,
  };
}
