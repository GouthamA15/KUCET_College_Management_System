import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SignJWT } from 'jose';
import AdmissionFormPDF from '@/pdf/templates/AdmissionFormPDF';
import { generateAdmissionQrDataUrl } from '@/lib/admission-qr';

function inspectPdf(buffer) {
  const tmpPath = path.join(os.tmpdir(), `adm-ref-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(tmpPath, buffer);
  try {
    const info = execSync(`pdfinfo "${tmpPath}"`).toString();
    const pagesMatch = info.match(/Pages:\s+(\d+)/);
    const sizeMatch = info.match(/Page size:\s+([^\n]+)/);
    const text = execSync(`pdftotext "${tmpPath}" -`).toString();
    return {
      pages: pagesMatch ? parseInt(pagesMatch[1], 10) : null,
      pageSize: sizeMatch ? sizeMatch[1].trim() : null,
      text,
    };
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

describe('Admission Application Reference ID (No.: APP-<id>) End-to-End', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders No.: APP-210003 in AdmissionFormPDF on strictly 1 A4 page', async () => {
    const { url: admissionUrl, dataUrl: qrCodeUrl } = await generateAdmissionQrDataUrl('https://kucet.ac.in');
    const element = React.createElement(AdmissionFormPDF, {
      data: {
        admission_no: 'APP-210003',
        academic_year: '2026 - 2027',
        branch: 'Computer Science & Engineering',
        name: 'AARAV KUMAR',
        date: '10-12-2026',
      },
      qrCodeUrl,
      admissionUrl,
    });
    const buffer = await renderToBuffer(element);
    const { pages, pageSize, text } = inspectPdf(buffer);
    expect(pages).toBe(1);
    expect(pageSize).toContain('595.28 x 841.89');
    expect(text).toContain('No.:');
    expect(text).toContain('APP-210003');
  });

  it('POST /api/public/admission allocates stable draftId before submit, updates same row on final submit, and blocks replay', async () => {
    const secretStr = process.env.JWT_SECRET || 'temporary_admission_secret_at_least_32_chars!';
    const token = await new SignJWT({
      verifiedEmail: 'applicant@example.com',
      purpose: 'student_admission_email',
      jti: 'test-jti-210003',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(secretStr));

    let otpStore = null;
    let draftInsertCount = 0;
    let draftUpdateCount = 0;

    vi.doMock('@/lib/encryption', () => ({
      encrypt: vi.fn((v) => `enc:${v}`),
      decrypt: vi.fn((v) => String(v).replace(/^enc:/, '')),
      hashForIndex: vi.fn((v) => `hash:${v}`),
    }));
    vi.doMock('@/lib/rate-limit', () => ({
      checkRateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 4 }),
      getTieredKey: vi.fn().mockReturnValue('adm-key'),
    }));
    vi.doMock('@/lib/storage', () => ({
      storage: { upload: vi.fn(), delete: vi.fn() },
    }));
    vi.doMock('@/lib/sse', () => ({
      broadcastUpdate: vi.fn().mockResolvedValue(true),
    }));
    let draftFindCalls = 0;
    vi.doMock('@/db', () => ({
      db: {
        query: {
          otpCodes: { findFirst: vi.fn(async () => otpStore) },
          studentAdmissionDrafts: {
            findFirst: vi.fn(async () => {
              if (draftInsertCount === 0) return null;
              draftFindCalls += 1;
              // 1st call (step 1b idempotent retry) & 2nd call (step 2 ownership check) return the allocated draft;
              // subsequent calls (step 2 uniqueness checks) return null.
              return draftFindCalls <= 2
                ? { id: 210003, email: 'applicant@example.com', status: 'DRAFT' }
                : null;
            }),
          },
          students: { findFirst: vi.fn(async () => null) },
          staffAccounts: { findFirst: vi.fn(async () => null) },
          studentPersonalDetails: { findFirst: vi.fn(async () => null) },
        },
        transaction: async (cb) => {
          const tx = {
            query: {
              otpCodes: { findFirst: vi.fn(async () => otpStore) },
            },
            insert: vi.fn((_table) => ({
              values: vi.fn(async (vals) => {
                if (vals?.identifier) {
                  otpStore = { identifier: vals.identifier, otp_code: vals.otp_code };
                  return [{ insertId: 1 }];
                }
                draftInsertCount += 1;
                return [{ insertId: 210003 }];
              }),
            })),
            update: vi.fn(() => ({
              set: vi.fn((vals) => ({
                where: vi.fn(async () => {
                  if (vals?.otp_code) {
                    otpStore = { ...otpStore, otp_code: vals.otp_code };
                  } else {
                    draftUpdateCount += 1;
                  }
                  return [{ affectedRows: 1 }];
                }),
              })),
            })),
          };
          return cb(tx);
        },
      },
    }));

    const { POST } = await import('@/app/api/public/admission/route');
    const baseBody = {
      name: 'AARAV KUMAR',
      admission_year: '2026-2027',
      entrance_exam: 'TG EAPCET',
      branch: 'CSE',
      email: 'applicant@example.com',
      student_mobile: '9876543210',
      dob: '2006-05-14',
      gender: 'MALE',
      religion: 'Hindu',
      mother_tongue: 'Telugu',
      perm_house_no: '1-2-345',
      curr_house_no: '1-2-345',
      verification_token: token,
      legal_consent: true,
    };

    // 1. Pre-submission allocation (before downloading first report)
    const allocReq = new Request('http://localhost:3000/api/public/admission', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...baseBody, is_final_submit: false }),
    });
    const allocRes = await POST(allocReq);
    const allocJson = await allocRes.json();
    expect(allocRes.status).toBe(200);
    expect(allocJson.draftId).toBe(210003);
    expect(draftInsertCount).toBe(1);
    expect(otpStore?.otp_code).toBe('DRAFT:210003');

    // 1b. Timeout retry of pre-submission allocation returns same draftId idempotently
    const retryAllocRes = await POST(new Request('http://localhost:3000/api/public/admission', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...baseBody, is_final_submit: false }),
    }));
    const retryAllocJson = await retryAllocRes.json();
    expect(retryAllocRes.status).toBe(200);
    expect(retryAllocJson.draftId).toBe(210003);
    expect(retryAllocJson.idempotent).toBe(true);
    expect(draftInsertCount).toBe(1);

    // 2. Final submit updates the SAME draftId without creating a duplicate row
    const finalReq = new Request('http://localhost:3000/api/public/admission', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...baseBody, draftId: 210003, is_final_submit: true }),
    });
    const finalRes = await POST(finalReq);
    const finalJson = await finalRes.json();
    expect(finalRes.status).toBe(200);
    expect(finalJson.draftId).toBe(210003);
    expect(draftInsertCount).toBe(1);
    expect(draftUpdateCount).toBe(1);
    expect(otpStore?.otp_code).toBe('CONSUMED');

    // 3. Replay attempt is blocked
    const replayReq = new Request('http://localhost:3000/api/public/admission', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...baseBody, draftId: 210003, is_final_submit: true }),
    });
    const replayRes = await POST(replayReq);
    expect(replayRes.status).toBe(400);
  });

  it('POST /api/public/admission/report/pdf verifies draftId in DB, renders APP-210003 consistently, and rejects mismatch', async () => {
    vi.doMock('@/lib/encryption', () => ({
      encrypt: vi.fn((v) => `enc:${v}`),
      decrypt: vi.fn((v) => String(v).replace(/^enc:/, '')),
      hashForIndex: vi.fn((v) => `hash:${v}`),
    }));
    vi.doMock('@/lib/rate-limit', () => ({
      checkRateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 19 }),
      getTieredKey: vi.fn().mockReturnValue('pdf-key'),
    }));
    vi.doMock('@/db', () => ({
      db: {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [{ id: 210003, email: 'applicant@example.com' }]),
            })),
          })),
        })),
      },
    }));

    const { POST } = await import('@/app/api/public/admission/report/pdf/route');

    // Repeated downloads produce same No.: APP-210003 on 1 page
    for (let i = 0; i < 2; i += 1) {
      const req = new Request('http://localhost:3000/api/public/admission/report/pdf', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          draftId: 210003,
          email: 'applicant@example.com',
          name: 'AARAV KUMAR',
          branch: 'CSE',
        }),
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
      const buf = Buffer.from(await res.arrayBuffer());
      const { pages, text } = inspectPdf(buf);
      expect(pages).toBe(1);
      expect(text).toContain('APP-210003');
    }

    // Mismatched applicant email is rejected with 403
    const badReq = new Request('http://localhost:3000/api/public/admission/report/pdf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        draftId: 210003,
        email: 'other@example.com',
        name: 'OTHER',
      }),
    });
    const badRes = await POST(badReq);
    expect(badRes.status).toBe(403);
  });

  it('GET /api/staff/admission/admission-form/pdf includes APP-210003 for draft_id, roll_no fallback, and leaves legacy blank', async () => {
    let currentRollMode = 'linked';

    vi.doMock('@/lib/api-utils', () => ({
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 5, role: 'admission' }),
    }));
    vi.doMock('@/services/StudentService', () => ({
      StudentService: {
        getStudentProfile: vi.fn(async () => ({
          student: {
            roll_no: '26567T0901',
            admission_no: '',
            name: 'AARAV KUMAR',
            course: 'CSE',
            personal_details: {},
            academic_background: {},
          },
        })),
      },
    }));
    vi.doMock('@/db', () => ({
      db: {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => {
                if (currentRollMode === 'legacy') return [];
                return [{ id: 210003, name: 'AARAV KUMAR', branch: 'CSE', admission_year: '2026-27' }];
              }),
            })),
          })),
        })),
      },
    }));

    const { GET } = await import('@/app/api/staff/admission/admission-form/pdf/route');

    // 1. Staff download by draft_id
    const draftRes = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf?draft_id=210003'));
    expect(draftRes.status).toBe(200);
    const draftInfo = inspectPdf(Buffer.from(await draftRes.arrayBuffer()));
    expect(draftInfo.pages).toBe(1);
    expect(draftInfo.text).toContain('APP-210003');

    // 2. Staff download by roll_no (linked draft fallback)
    currentRollMode = 'linked';
    const rollRes = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf?roll_no=26567T0901'));
    expect(rollRes.status).toBe(200);
    const rollInfo = inspectPdf(Buffer.from(await rollRes.arrayBuffer()));
    expect(rollInfo.pages).toBe(1);
    expect(rollInfo.text).toContain('APP-210003');

    // 3. Legacy student without admission_no or linked draft does not fabricate an ID
    currentRollMode = 'legacy';
    const legacyRes = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf?roll_no=22567T0901'));
    expect(legacyRes.status).toBe(200);
    const legacyInfo = inspectPdf(Buffer.from(await legacyRes.arrayBuffer()));
    expect(legacyInfo.pages).toBe(1);
    expect(legacyInfo.text).not.toContain('APP-210003');
  });
});
