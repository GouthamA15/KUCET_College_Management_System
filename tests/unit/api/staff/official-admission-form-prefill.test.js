import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

function inspectPdf(buffer) {
  const tmpPath = path.join(os.tmpdir(), `official-adm-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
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

describe('Official Admission Form Pre-filled PDF & DOCX Regression Tests', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates blank official PDF on strictly 1 A4 page', async () => {
    vi.doMock('@/lib/api-utils', () => ({
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 5, role: 'admission' }),
    }));
    vi.doMock('@/services/StudentService', () => ({
      StudentService: { getStudentProfile: vi.fn() },
    }));
    vi.doMock('@/db', () => ({
      db: { select: vi.fn() },
    }));

    const { GET } = await import('@/app/api/staff/admission/admission-form/pdf/route');
    const res = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toContain('kucet_admission_form_blank.pdf');

    const { pages, pageSize, text } = inspectPdf(Buffer.from(await res.arrayBuffer()));
    expect(pages).toBe(1);
    expect(pageSize).toContain('595.28 x 841.89');
    expect(text).toContain('Admission Form');
  });

  it('returns 404 JSON error instead of blank PDF when roll_no is not found', async () => {
    vi.doMock('@/lib/api-utils', () => ({
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s, headers: { 'Content-Type': 'application/json' } })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 5, role: 'admission' }),
    }));
    vi.doMock('@/services/StudentService', () => ({
      StudentService: { getStudentProfile: vi.fn().mockResolvedValue(null) },
    }));
    vi.doMock('@/db', () => ({
      db: { select: vi.fn() },
    }));

    const { GET } = await import('@/app/api/staff/admission/admission-form/pdf/route');
    const res = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf?roll_no=99999T9999'));
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toContain('99999T9999');
  });

  it('renders fully populated single-page A4 PDF for valid roll_no including pfp/signature normalization', async () => {
    const sampleWebp = await sharp({
      create: { width: 80, height: 100, channels: 3, background: { r: 220, g: 220, b: 240 } },
    }).webp().toBuffer();
    const webpDataUri = `data:image/webp;base64,${sampleWebp.toString('base64')}`;

    vi.doMock('@/lib/api-utils', () => ({
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 5, role: 'admission' }),
    }));
    vi.doMock('@/services/StudentService', () => ({
      StudentService: {
        getStudentProfile: vi.fn().mockResolvedValue({
          student: {
            roll_no: '26567T0942',
            admission_no: '',
            admission_year: '2026-27',
            name: 'PRANEETH SHARMA',
            course: 'CSE',
            date_of_birth: '2007-08-15',
            gender: 'MALE',
            mobile: '9876543210',
            email: 'praneeth@example.com',
            fee_reimbursement: 'YES',
            pfp: webpDataUri,
            signature: webpDataUri,
            personal_details: {
              father_name: 'SURESH SHARMA',
              mother_name: 'LAKSHMI SHARMA',
              nationality: 'Indian',
              religion: 'Hindu',
              category: 'BC-B',
              sub_caste: 'Padmashali',
              aadhaar_no: '123456789012',
              guardian_mobile: '9123456780',
              area_status: 'Local',
              contact_address: '12-3-45, Hanamkonda, Warangal',
              permanent_address: '12-3-45, Hanamkonda, Warangal',
            },
            academic_background: {
              qualifying_exam: 'TG EAPCET',
              ranks: 1542,
            },
          },
        }),
      },
    }));
    vi.doMock('@/db', () => ({
      db: {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [{ id: 42001, admission_year: '2026-27' }]),
            })),
          })),
        })),
      },
    }));

    const { GET } = await import('@/app/api/staff/admission/admission-form/pdf/route');
    const res = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf?roll_no=26567t0942'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toContain('kucet_admission_form_26567T0942.pdf');

    const { pages, pageSize, text } = inspectPdf(Buffer.from(await res.arrayBuffer()));
    expect(pages).toBe(1);
    expect(pageSize).toContain('595.28 x 841.89');
    expect(text).toContain('PRANEETH SHARMA');
    expect(text).toContain('SURESH SHARMA');
    expect(text).toContain('1542');
    expect(text).toContain('1234 5678 9012');
    expect(text).toContain('APP-42001');
  });

  it('does not crash when student photo/signature are missing or unreadable', async () => {
    vi.doMock('@/lib/api-utils', () => ({
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 5, role: 'admission' }),
    }));
    vi.doMock('@/services/StudentService', () => ({
      StudentService: {
        getStudentProfile: vi.fn().mockResolvedValue({
          student: {
            roll_no: '26567T0943',
            name: 'NO PHOTO STUDENT',
            course: 'ECE',
            pfp: '/api/assets/view/does/not/exist.webp',
            signature: 'data:image/jpeg;base64,CORRUPT',
            personal_details: {},
            academic_background: {},
          },
        }),
      },
    }));
    vi.doMock('@/db', () => ({
      db: {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => []),
            })),
          })),
        })),
      },
    }));

    const { GET } = await import('@/app/api/staff/admission/admission-form/pdf/route');
    const res = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/pdf?roll_no=26567T0943'));
    expect(res.status).toBe(200);
    const { pages, text } = inspectPdf(Buffer.from(await res.arrayBuffer()));
    expect(pages).toBe(1);
    expect(text).toContain('NO PHOTO STUDENT');
  });

  it('preserves existing DOCX generation for blank and pre-filled records', async () => {
    vi.doMock('@/lib/api-utils', () => ({
      apiError: vi.fn((m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s })),
      getAuthUser: vi.fn().mockResolvedValue({ id: 5, role: 'admission' }),
    }));
    vi.doMock('@/services/StudentService', () => ({
      StudentService: {
        getStudentProfile: vi.fn().mockResolvedValue({
          student: {
            roll_no: '26567T0942',
            name: 'PRANEETH SHARMA',
            course: 'CSE',
            personal_details: {},
            academic_background: {},
          },
        }),
      },
    }));
    vi.doMock('@/db', () => ({
      db: {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => []),
            })),
          })),
        })),
      },
    }));

    const { GET } = await import('@/app/api/staff/admission/admission-form/docx/route');
    const blankRes = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/docx'));
    expect(blankRes.status).toBe(200);
    expect(blankRes.headers.get('Content-Type')).toContain('wordprocessingml.document');

    const prefillRes = await GET(new Request('http://localhost:3000/api/staff/admission/admission-form/docx?roll_no=26567T0942'));
    expect(prefillRes.status).toBe(200);
    expect(prefillRes.headers.get('Content-Disposition')).toContain('kucet_admission_form_26567T0942.docx');
  });
});
