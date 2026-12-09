import React from 'react';
import { NextResponse } from 'next/server';
import { renderToBuffer } from '@react-pdf/renderer';
import sharp from 'sharp';
import AdmissionFormPDF from '@/pdf/templates/AdmissionFormPDF';
import { apiError } from '@/lib/api-utils';
import { formatDate } from '@/lib/date';
import { getInstitutionalLogoDataUrl } from '@/lib/institutional-logo';
import { generateAdmissionQrDataUrl } from '@/lib/admission-qr';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import logger from '@/lib/logger';

/**
 * Normalizes a base64 image data URI into a @react-pdf/renderer-compatible JPEG or PNG data URI.
 * Transcodes WebP or other formats using sharp, returning null on invalid input.
 */
async function normalizeDataUriForPdf(dataUri, format = 'jpeg') {
  if (!dataUri || typeof dataUri !== 'string') return null;
  const trimmed = dataUri.trim();
  if (!trimmed.startsWith('data:image/')) return null;

  if (
    (format === 'jpeg' && trimmed.startsWith('data:image/jpeg;base64,')) ||
    (format === 'png' && trimmed.startsWith('data:image/png;base64,'))
  ) {
    return trimmed;
  }

  try {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) return null;
    const rawBuf = Buffer.from(trimmed.slice(commaIdx + 1), 'base64');
    if (rawBuf.length < 12) return null;

    if (format === 'png') {
      const pngBuf = await sharp(rawBuf).rotate().png().toBuffer();
      return `data:image/png;base64,${pngBuf.toString('base64')}`;
    }
    const jpegBuf = await sharp(rawBuf).rotate().jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
  } catch (err) {
    logger.warn({ err: err.message }, 'Failed to normalize image data URI for admission report PDF');
    return null;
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

    const body = await req.json();
    if (!body || typeof body !== 'object') {
      return apiError('Invalid request payload.', 400);
    }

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

    const formData = {
      admission_no: body.draftId ? `APP-${body.draftId}` : '',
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
    logger.error({ err }, 'Failed to generate student admission report PDF');
    return apiError('Failed to generate admission report PDF.', 500);
  }
}
