import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import fs from 'fs';
import path from 'path';

// ── AUD-001: Public Student SSR Page must not query or render father_name or mobile ──────────
describe('AUD-001: Public Student SSR Page PII Minimization', () => {
  it('does not query or render father_name or mobile in src/app/public/student/[rollno]/page.js', () => {
    const pageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/public/student/[rollno]/page.js'),
      'utf8'
    );
    expect(pageSrc).not.toContain('father_name');
    expect(pageSrc).not.toContain('maskedMobile');
    expect(pageSrc).not.toContain('studentPersonalDetails');
    expect(pageSrc).not.toContain('maskPhoneNumber');
  });
});

// ── AUD-003: Public Admission Report PDF Validation & Image Bounds ───────────────────────────
describe('AUD-003: POST /api/public/admission/report/pdf validation', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('rejects malformed image data URIs with HTTP 400', async () => {
    const { POST } = await import('@/app/api/public/admission/report/pdf/route');
    const req = new Request('http://localhost:3000/api/public/admission/report/pdf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Test Student',
        pfp: 'data:image/jpeg;base64,NOT_VALID_IMAGE_BYTES!!!',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('rejects oversized base64 image payloads (> 1.5 MB) with HTTP 400', async () => {
    const { POST } = await import('@/app/api/public/admission/report/pdf/route');
    const hugeBase64 = 'A'.repeat(2_200_000);
    const req = new Request('http://localhost:3000/api/public/admission/report/pdf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Test Student',
        pfp: `data:image/jpeg;base64,${hugeBase64}`,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('rejects oversized total request payload (> 4 MB) with HTTP 413', async () => {
    const { POST } = await import('@/app/api/public/admission/report/pdf/route');
    const req = new Request('http://localhost:3000/api/public/admission/report/pdf', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(5 * 1024 * 1024),
      },
      body: JSON.stringify({ name: 'Test' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
  });
});

// ── AUD-004: send-otp devOtp must NOT leak via X-Forwarded-Host or in staging/production ────
describe('AUD-004: POST /api/public/admission/email/send-otp devOtp lockdown', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    vi.restoreAllMocks();
  });

  it('never returns devOtp when X-Forwarded-Host is forged to localhost in test/staging/production', async () => {
    process.env.NODE_ENV = 'test';
    process.env.NEXT_PUBLIC_WORKING_ENV = 'staging';

    vi.doMock('@/lib/rate-limit', () => ({
      checkRateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 4 }),
      getTieredKey: vi.fn().mockReturnValue('test-key'),
    }));
    vi.doMock('@/lib/email', () => ({
      sendInstitutionalEmail: vi.fn().mockResolvedValue({ success: false, message: 'SMTP disabled' }),
      EMAIL_CATEGORIES: { AUTH_OTP: 'auth' },
    }));
    vi.doMock('@/db', () => ({
      db: {
        insert: vi.fn().mockReturnValue({ values: vi.fn().mockResolvedValue([]) }),
        delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue([]) }),
      },
    }));

    const { POST } = await import('@/app/api/public/admission/email/send-otp/route');
    const req = new Request('https://staging.kucet.ac.in/api/public/admission/email/send-otp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'staging.kucet.ac.in',
        'x-forwarded-host': 'localhost:3000',
      },
      body: JSON.stringify({ email: 'applicant@example.com' }),
    });
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.devOtp).toBeUndefined();
  });
});

// ── AUD-005: Faculty Subject Request Backend Enforcement ─────────────────────────────────────
describe('AUD-005: POST /api/staff/faculty/interests server-side disablement', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('returns 403 Forbidden for direct POST requests when SUBJECT_REQUESTS_DISABLED is true', async () => {
    vi.doMock('@/lib/api-utils', () => ({
      apiResponse: vi.fn((d, s = 200) => new Response(JSON.stringify(d), { status: s })),
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 101, role: 'faculty' }),
    }));

    const { POST, SUBJECT_REQUESTS_DISABLED } = await import('@/app/api/staff/faculty/interests/route');
    expect(SUBJECT_REQUESTS_DISABLED).toBe(true);

    const req = new Request('http://localhost:3000/api/staff/faculty/interests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        subject_code: 'CS301',
        subject_name: 'Operating Systems',
        branch: 'CSE',
        semester: 5,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
  });
});

// ── AUD-006: Proxy Review NULL review_status predicate ───────────────────────────────────────
describe('AUD-006: ProxyReview atomic update handles NULL review_status', () => {
  it('includes isNull(attendanceSessionLogs.review_status) in the atomic update predicate', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/staff/faculty/attendance/proxy-reviews/route.js'),
      'utf8'
    );
    expect(src).toContain('isNull(attendanceSessionLogs.review_status)');
  });
});

// ── AUD-008: DOCX Generator reuses getInstitutionalLogoBuffer() ──────────────────────────────
describe('AUD-008: admission-form-docx.js logo resolution', () => {
  it('uses shared getInstitutionalLogoBuffer and handles missing logo gracefully', async () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/admission-form-docx.js'),
      'utf8'
    );
    expect(src).toContain('getInstitutionalLogoBuffer');
    expect(src).not.toContain('fs.existsSync');

    const { generateAdmissionFormDocx } = await import('@/lib/admission-form-docx');
    const buf = await generateAdmissionFormDocx({ name: 'LOGO TEST' });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(500);
  });
});

// ── Phase 5: Guidance Components render Example Images BEFORE Warning & Checklist ────────────
describe('Phase 5: Photo & Signature Guidance Layout Order', () => {
  it('renders Visual Reference Examples before Warning and Checklist in both guidance files', () => {
    const photoSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/admission/StudentPhotoGuidance.jsx'),
      'utf8'
    );
    const sigSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/components/admission/StudentSignatureGuidance.jsx'),
      'utf8'
    );

    // PhotoGuidanceSection: PhotoExamplesCards before PhysicalIDCardWarning and PhotoGuidanceChecklist
    const photoSecStart = photoSrc.indexOf('export function PhotoGuidanceSection');
    const photoSecBlock = photoSrc.slice(photoSecStart, photoSecStart + 500);
    expect(photoSecBlock.indexOf('<PhotoExamplesCards')).toBeLessThan(photoSecBlock.indexOf('PhysicalIDCardWarning'));
    expect(photoSecBlock.indexOf('<PhotoExamplesCards')).toBeLessThan(photoSecBlock.indexOf('<PhotoGuidanceChecklist'));

    // SignatureGuidanceSection: SignatureExamplesCards before ExaminationVerificationWarning and SignatureGuidanceChecklist
    const sigSecStart = sigSrc.indexOf('export function SignatureGuidanceSection');
    const sigSecBlock = sigSrc.slice(sigSecStart, sigSecStart + 500);
    expect(sigSecBlock.indexOf('<SignatureExamplesCards')).toBeLessThan(sigSecBlock.indexOf('ExaminationVerificationWarning'));
    expect(sigSecBlock.indexOf('<SignatureExamplesCards')).toBeLessThan(sigSecBlock.indexOf('<SignatureGuidanceChecklist'));
  });
});
