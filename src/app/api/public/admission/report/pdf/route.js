import React from 'react';
import { NextResponse } from 'next/server';
import { renderToBuffer } from '@react-pdf/renderer';
import sharp from 'sharp';
import { z } from 'zod';
import AdmissionFormPDF from '@/pdf/templates/AdmissionFormPDF';
import { apiError } from '@/lib/api-utils';
import { formatDate } from '@/lib/date';
import { getInstitutionalLogoDataUrl } from '@/lib/institutional-logo';
import { generateAdmissionQrDataUrl } from '@/lib/admission-qr';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { db } from '@/db';
import { studentAdmissionDrafts } from '@/db/schema';
import { eq } from 'drizzle-orm';
import logger from '@/lib/logger';

const MAX_REQUEST_BYTES = 4 * 1024 * 1024; // 4 MB total JSON payload
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024; // 1.5 MB decoded image
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 16_000_000;

const optStr = (max = 200) => z.union([z.string().max(max), z.number(), z.null(), z.undefined()]).optional();

const admissionReportSchema = z.object({
  draftId: z.union([z.string().max(40), z.number().int().positive(), z.null(), z.undefined()]).optional(),
  admission_year: optStr(40),
  branch: optStr(120),
  entrance_exam: optStr(60),
  name: optStr(160),
  father_name: optStr(160),
  mother_name: optStr(160),
  guardian_name: optStr(160),
  dob: optStr(40),
  gender: optStr(30),
  nationality: optStr(60),
  religion: optStr(60),
  category: optStr(40),
  sub_caste: optStr(80),
  mother_tongue: optStr(60),
  place_of_birth: optStr(120),
  blood_group: optStr(20),
  father_occupation: optStr(120),
  annual_income: optStr(40),
  aadhaar_no: optStr(30),
  student_mobile: optStr(20),
  guardian_mobile: optStr(20),
  email: optStr(160),
  identification_mark_1: optStr(200),
  identification_mark_2: optStr(200),
  seat_allotted_category: optStr(60),
  exam_rank: optStr(30),
  area_status: optStr(60),
  fee_reimbursement: optStr(30),
  is_current_same_as_permanent: z.boolean().optional(),
  permanent_address: optStr(500),
  contact_address: optStr(500),
  perm_house_no: optStr(100),
  perm_apartment: optStr(120),
  perm_street: optStr(120),
  perm_city: optStr(100),
  perm_state: optStr(100),
  perm_pincode: optStr(20),
  perm_country: optStr(80),
  curr_house_no: optStr(100),
  curr_apartment: optStr(120),
  curr_street: optStr(120),
  curr_city: optStr(100),
  curr_state: optStr(100),
  curr_pincode: optStr(20),
  curr_country: optStr(80),
  pfp: z.union([z.string().max(2_400_000), z.null(), z.undefined()]).optional(),
  signature: z.union([z.string().max(2_400_000), z.null(), z.undefined()]).optional(),
});

class ImageValidationError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

/**
 * Validates, bounds, and normalizes a base64 image data URI into a JPEG or PNG data URI.
 * Always inspects actual image bytes via Sharp to prevent mime spoofing and decompression bombs.
 */
async function normalizeDataUriForPdf(dataUri, format = 'jpeg') {
  if (dataUri === null || dataUri === undefined || dataUri === '') return null;
  if (typeof dataUri !== 'string') {
    throw new ImageValidationError('Invalid image format.');
  }
  const trimmed = dataUri.trim();
  if (!trimmed) return null;

  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) {
    throw new ImageValidationError('Unsupported or malformed image data URI. Only JPEG, PNG, and WebP are allowed.');
  }

  const b64Payload = match[2].replace(/\s+/g, '');
  if (b64Payload.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 16) {
    throw new ImageValidationError('Image exceeds maximum allowed size of 1.5 MB.');
  }

  const rawBuf = Buffer.from(b64Payload, 'base64');
  if (rawBuf.length < 12 || rawBuf.length > MAX_IMAGE_BYTES) {
    throw new ImageValidationError('Decoded image size is invalid or exceeds 1.5 MB.');
  }

  try {
    const instance = sharp(rawBuf, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'truncated' });
    const meta = await instance.metadata();
    if (!meta || !['jpeg', 'png', 'webp'].includes(meta.format)) {
      throw new ImageValidationError('Image content does not match a supported format.');
    }
    if (!meta.width || !meta.height || meta.width > MAX_IMAGE_DIMENSION || meta.height > MAX_IMAGE_DIMENSION) {
      throw new ImageValidationError('Image dimensions exceed maximum allowed bounds (4096x4096).');
    }

    if (format === 'png') {
      const pngBuf = await instance.rotate().png().toBuffer();
      return `data:image/png;base64,${pngBuf.toString('base64')}`;
    }
    const jpegBuf = await instance.rotate().jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
  } catch (err) {
    if (err instanceof ImageValidationError) throw err;
    logger.warn({ err: err?.message }, 'Rejected invalid image data URI for admission report PDF');
    throw new ImageValidationError('Invalid or corrupted image data.');
  }
}

function formatAddressFromPayload(body, prefix) {
  const parts = [
    body[`${prefix}_house_no`],
    body[`${prefix}_apartment`],
    body[`${prefix}_street`],
    body[`${prefix}_city`],
    body[`${prefix}_state`],
    body[`${prefix}_pincode`],
    body[`${prefix}_country`],
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  return parts.join(', ');
}

function formatAadhaar(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12) {
    return digits.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3');
  }
  return String(raw || '').trim();
}

export async function POST(req) {
  try {
    const rateCheck = await checkRateLimit(getTieredKey(req, 'admission-report-pdf'), 20, 3600);
    if (!rateCheck.success) {
      return apiError('Too many report download requests. Please try again later.', 429);
    }

    const contentLength = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      return apiError('Request payload exceeds maximum allowed size.', 413);
    }

    let rawJson;
    if (typeof req.text === 'function') {
      const rawText = await req.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_REQUEST_BYTES) {
        return apiError('Request payload exceeds maximum allowed size.', 413);
      }
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        return apiError('Invalid JSON payload.', 400);
      }
    } else {
      rawJson = await req.json().catch(() => null);
    }

    const parsed = admissionReportSchema.safeParse(rawJson);
    if (!parsed.success) {
      return apiError(parsed.error.issues?.[0]?.message || 'Invalid request payload.', 400);
    }
    const body = parsed.data;

    const [normalizedPhoto, normalizedSignature] = await Promise.all([
      normalizeDataUriForPdf(body.pfp, 'jpeg'),
      normalizeDataUriForPdf(body.signature, 'png'),
    ]);

    const permanentAddress =
      String(body.permanent_address || '').trim() || formatAddressFromPayload(body, 'perm');
    const presentAddress = body.is_current_same_as_permanent
      ? permanentAddress
      : String(body.contact_address || '').trim() || formatAddressFromPayload(body, 'curr');

    const formattedDob = body.dob ? formatDate(body.dob, String(body.dob)) : '';
    const formattedIncome = body.annual_income
      ? String(body.annual_income).trim()
      : '';

    // Verify authoritative draftId against persisted student_admission_drafts row
    let persistedReferenceNo = '';
    if (body.draftId !== undefined && body.draftId !== null && body.draftId !== '') {
      const numericDraftId = Number(body.draftId);
      if (!Number.isInteger(numericDraftId) || numericDraftId <= 0) {
        return apiError('Invalid application reference ID.', 400);
      }
      if (typeof db?.select === 'function') {
        const draftRows = await db
          .select({ id: studentAdmissionDrafts.id, email: studentAdmissionDrafts.email })
          .from(studentAdmissionDrafts)
          .where(eq(studentAdmissionDrafts.id, numericDraftId))
          .limit(1);
        if (draftRows.length === 0) {
          return apiError('Application reference ID not found.', 404);
        }
        const reqEmail = String(body.email || '').trim().toLowerCase();
        const dbEmail = String(draftRows[0].email || '').trim().toLowerCase();
        if (reqEmail && dbEmail && reqEmail !== dbEmail) {
          return apiError('Application reference ID does not match applicant email.', 403);
        }
        persistedReferenceNo = `APP-${draftRows[0].id}`;
      }
    }

    const formData = {
      admission_no: persistedReferenceNo,
      academic_year: String(body.admission_year || '').trim(),
      branch: String(body.branch || '').trim(),
      qualifying_exam: String(body.entrance_exam || '').trim(),
      name: String(body.name || '').trim().toUpperCase(),
      father_name: String(body.father_name || '').trim(),
      mother_name: String(body.mother_name || '').trim(),
      guardian_name: String(body.guardian_name || '').trim(),
      date_of_birth: formattedDob,
      gender: String(body.gender || '').trim().toUpperCase(),
      nationality: String(body.nationality || 'Indian').trim(),
      religion: String(body.religion || '').trim(),
      category: String(body.category || '').trim(),
      sub_caste: String(body.sub_caste || '').trim(),
      mother_tongue: String(body.mother_tongue || '').trim(),
      place_of_birth: String(body.place_of_birth || '').trim(),
      blood_group: String(body.blood_group || '').trim(),
      father_occupation: String(body.father_occupation || '').trim(),
      annual_income: formattedIncome,
      aadhaar_no: formatAadhaar(body.aadhaar_no),
      student_mobile: String(body.student_mobile || '').trim(),
      guardian_mobile: String(body.guardian_mobile || '').trim(),
      email: String(body.email || '').trim().toLowerCase(),
      identification_mark_1: String(body.identification_mark_1 || '').trim(),
      identification_mark_2: String(body.identification_mark_2 || '').trim(),
      seat_allotted_category: String(body.seat_allotted_category || '').trim(),
      exam_rank: body.exam_rank ? String(body.exam_rank).trim() : '',
      area_status: String(body.area_status || '').trim(),
      fee_reimbursement: String(body.fee_reimbursement || 'NO').trim(),
      present_address: presentAddress,
      permanent_address: permanentAddress,
      photo: normalizedPhoto,
      signature: normalizedSignature,
      date: formatDate(new Date()),
    };

    const logoUrl = getInstitutionalLogoDataUrl();
    const { url: admissionUrl, dataUrl: qrCodeUrl } = await generateAdmissionQrDataUrl();

    const pdfBuffer = await renderToBuffer(
      React.createElement(AdmissionFormPDF, {
        data: formData,
        logoUrl,
        qrCodeUrl,
        admissionUrl,
      })
    );

    const safeName = (formData.name || 'STUDENT')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'STUDENT';
    const filename = `KUCET_Admission_Report_${safeName}.pdf`;

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
    });
  } catch (err) {
    if (err instanceof ImageValidationError || err?.statusCode === 400) {
      return apiError(err.message, 400);
    }
    logger.error({ err: err?.message }, 'Failed to generate student admission report PDF');
    return apiError('Failed to generate admission report PDF.', 500);
  }
}
