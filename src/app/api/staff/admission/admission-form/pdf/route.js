import React from 'react';
import { NextResponse } from 'next/server';
import { renderToBuffer } from '@react-pdf/renderer';
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { getAuthUser, apiError } from '@/lib/api-utils';
import AdmissionFormPDF from '@/pdf/templates/AdmissionFormPDF';
import { StudentService } from '@/services/StudentService';
import { db } from '@/db';
import { studentAdmissionDrafts } from '@/db/schema';
import { formatDate } from '@/lib/date';
import { getInstitutionalLogoDataUrl } from '@/lib/institutional-logo';
import { generateAdmissionQrDataUrl } from '@/lib/admission-qr';
import { decrypt } from '@/lib/encryption';
import { getPermanentAddressFromDetails, getContactAddressFromDetails } from '@/lib/address-utils';
import logger from '@/lib/logger';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 16_000_000;

function formatAadhaar(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12) {
    return digits.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3');
  }
  return String(raw || '').trim();
}

function safeDecrypt(value) {
  if (!value) return '';
  try {
    return String(decrypt(value) || '').trim();
  } catch {
    return '';
  }
}

/**
 * Resolves a student photo or signature (data URI, Buffer, HTTP(S) URL,
 * /api/assets/view/... proxy URL, or relative storage key) into a Sharp-normalized
 * JPEG or PNG data URI compatible with @react-pdf/renderer.
 * Never throws on missing/unreadable assets so PDF rendering always succeeds.
 */
async function normalizeImageForPdf(value, format = 'jpeg') {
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
        if (res.ok) {
          rawBuf = Buffer.from(await res.arrayBuffer());
        }
      } else {
        // Handle relative proxy paths (/api/assets/view/...) and storage keys
        const cleanKey = trimmed
          .replace(/^\/api\/assets\/view\//, '')
          .replace(/^\/+/, '');
        if (cleanKey && !cleanKey.includes('..')) {
          const candidates = [
            path.join(process.env.LOCAL_STORAGE_PATH || '/var/www/kucet-storage', cleanKey),
            path.join(process.env.LOCAL_STORAGE_PATH || '/var/www/kucet-storage', 'kucet', cleanKey.replace(/^kucet\//, '')),
            path.join('/app/storage', cleanKey),
            path.join(process.cwd(), 'public', 'uploads', cleanKey),
          ];
          for (const candidate of candidates) {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              rawBuf = fs.readFileSync(candidate);
              break;
            }
          }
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
    const jpegBuf = await instance.rotate().jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
  } catch (err) {
    logger.warn({ err: err?.message }, 'Skipping unreadable student image for official admission form PDF');
    return null;
  }
}

export async function GET(req) {
  try {
    const user = await getAuthUser('staff');
    if (!user) {
      return apiError('Unauthorized', 401);
    }

    const userRole = (user.role || '').toLowerCase();
    const isAllowed = ['admin', 'super_admin', 'admission', 'admission_clerk', 'staff', 'principal'].includes(userRole);
    if (!isAllowed) {
      return apiError('Access denied: Admission or Admin role required', 403);
    }

    const { searchParams } = new URL(req.url);
    const rawRollNo = searchParams.get('roll_no') || searchParams.get('rollno');
    const rollNo = rawRollNo ? String(rawRollNo).trim().toUpperCase() : '';
    const draftId = searchParams.get('draft_id');

    let formData = {};

    // 1. Pre-fill from Student Profile if roll_no provided
    if (rollNo) {
      const profile = await StudentService.getStudentProfile(rollNo);
      if (!profile || !profile.student) {
        return apiError(`No student record found for roll number ${rollNo}.`, 404);
      }

      const s = profile.student;
      const pd = s.personal_details || {};
      const ab = s.academic_background || {};

      let resolvedAdmissionNo = s.admission_no || '';
      let resolvedAcademicYear = s.admission_year || ab.admission_year || '';
      if (!resolvedAdmissionNo || !resolvedAcademicYear) {
        const linkedDraft = await db
          .select({
            id: studentAdmissionDrafts.id,
            admission_year: studentAdmissionDrafts.admission_year,
          })
          .from(studentAdmissionDrafts)
          .where(eq(studentAdmissionDrafts.roll_no, s.roll_no || rollNo))
          .limit(1);

        let matchedDraft = linkedDraft?.[0] || null;
        if (!matchedDraft && s.email) {
          const emailDraft = await db
            .select({
              id: studentAdmissionDrafts.id,
              admission_year: studentAdmissionDrafts.admission_year,
            })
            .from(studentAdmissionDrafts)
            .where(eq(studentAdmissionDrafts.email, String(s.email).trim().toLowerCase()))
            .limit(1);
          matchedDraft = emailDraft?.[0] || null;
        }

        if (matchedDraft) {
          if (!resolvedAdmissionNo) resolvedAdmissionNo = `APP-${matchedDraft.id}`;
          if (!resolvedAcademicYear && matchedDraft.admission_year) {
            resolvedAcademicYear = matchedDraft.admission_year;
          }
        }
      }

      const [photo, signature] = await Promise.all([
        normalizeImageForPdf(s.pfp || s.photo || null, 'jpeg'),
        normalizeImageForPdf(s.signature || null, 'png'),
      ]);

      formData = {
        admission_no: resolvedAdmissionNo,
        academic_year: resolvedAcademicYear,
        branch: s.course || '',
        qualifying_exam: ab.qualifying_exam || '',
        name: s.name || '',
        father_name: pd.father_name || '',
        mother_name: pd.mother_name || '',
        guardian_name: pd.guardian_name || '',
        date_of_birth: s.date_of_birth ? formatDate(s.date_of_birth) : '',
        gender: s.gender || '',
        nationality: pd.nationality || 'Indian',
        religion: pd.religion || '',
        category: pd.category || '',
        sub_caste: pd.sub_caste || '',
        mother_tongue: pd.mother_tongue || '',
        place_of_birth: pd.place_of_birth || '',
        blood_group: pd.blood_group || '',
        father_occupation: pd.father_occupation || '',
        annual_income: pd.annual_income || '',
        aadhaar_no: formatAadhaar(pd.aadhaar_no),
        student_mobile: s.mobile || '',
        guardian_mobile: pd.guardian_mobile || '',
        email: s.email || '',
        identification_marks: pd.identification_marks || '',
        seat_allotted_category: pd.seat_allotted_category || '',
        exam_rank: ab.ranks !== null && ab.ranks !== undefined ? String(ab.ranks) : '',
        area_status: pd.area_status || 'Local',
        fee_reimbursement: s.fee_reimbursement || 'NO',
        present_address: pd.contact_address || '',
        permanent_address: pd.permanent_address || '',
        photo,
        signature,
      };
    } else if (draftId) {
      // 2. Pre-fill from Admission Intake Draft if draft_id provided
      const numericDraftId = parseInt(draftId, 10);
      if (!Number.isInteger(numericDraftId) || numericDraftId <= 0) {
        return apiError('Invalid draft ID.', 400);
      }

      const draftRows = await db.select()
        .from(studentAdmissionDrafts)
        .where(eq(studentAdmissionDrafts.id, numericDraftId))
        .limit(1);

      if (draftRows.length === 0) {
        return apiError(`No admission draft found for ID ${numericDraftId}.`, 404);
      }

      const d = draftRows[0];
      const [photo, signature] = await Promise.all([
        normalizeImageForPdf(d.pfp || null, 'jpeg'),
        normalizeImageForPdf(d.signature || null, 'png'),
      ]);
      const permanentAddress = getPermanentAddressFromDetails(d) || '';
      const presentAddress = d.is_current_same_as_permanent
        ? permanentAddress
        : getContactAddressFromDetails(d) || '';

      formData = {
        admission_no: `APP-${d.id}`,
        academic_year: d.admission_year || '',
        branch: d.branch || '',
        qualifying_exam: d.entrance_exam || '',
        name: d.name || '',
        father_name: d.father_name || '',
        mother_name: d.mother_name || '',
        date_of_birth: d.dob ? formatDate(d.dob) : '',
        gender: d.gender || '',
        nationality: d.nationality || 'Indian',
        religion: d.religion || '',
        category: d.category || '',
        sub_caste: d.sub_caste || '',
        mother_tongue: d.mother_tongue || '',
        place_of_birth: d.place_of_birth || '',
        blood_group: d.blood_group || '',
        father_occupation: d.father_occupation || '',
        annual_income: d.annual_income || '',
        aadhaar_no: formatAadhaar(safeDecrypt(d.aadhaar_no)),
        student_mobile: safeDecrypt(d.student_mobile),
        guardian_mobile: safeDecrypt(d.guardian_mobile),
        email: d.email || '',
        identification_mark_1: d.identification_mark_1 || '',
        identification_mark_2: d.identification_mark_2 || '',
        seat_allotted_category: d.seat_allotted_category || '',
        exam_rank: d.exam_rank !== null && d.exam_rank !== undefined ? String(d.exam_rank) : '',
        area_status: d.area_status || '',
        fee_reimbursement: d.fee_reimbursement || 'NO',
        present_address: presentAddress,
        permanent_address: permanentAddress,
        photo,
        signature,
      };
    }

    const logoUrl = getInstitutionalLogoDataUrl();
    const { url: admissionUrl, dataUrl: qrCodeUrl } = await generateAdmissionQrDataUrl();
    const pdfBuffer = await renderToBuffer(
      React.createElement(AdmissionFormPDF, { data: formData, logoUrl, qrCodeUrl, admissionUrl })
    );

    const safeRoll = (rollNo || formData.admission_no || 'blank').replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `kucet_admission_form_${safeRoll}.pdf`;

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
    });
  } catch (err) {
    const requestId = req.headers.get('x-request-id') || null;
    logger.error({ err, requestId, url: req.url }, 'Failed to generate admission form PDF');
    return apiError('Failed to generate admission form PDF', 500);
  }
}
