import { describe, it, expect, vi, beforeEach } from 'vitest';
import PizZip from 'pizzip';

const mockDbRows = [];
const mockGetAuthUser = vi.fn();
const mockLogAudit = vi.fn().mockResolvedValue(undefined);
const mockCheckRateLimit = vi.fn().mockResolvedValue({ success: true });
const mockRenderToBuffer = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\nMOCK PDF\n%%EOF'));

vi.mock('@react-pdf/renderer', () => ({
  renderToBuffer: (...args) => mockRenderToBuffer(...args),
  Document: ({ children }) => children,
  Page: ({ children }) => children,
  View: ({ children }) => children,
  Text: ({ children }) => children,
  Image: () => null,
  Svg: ({ children }) => children,
  Path: () => null,
  StyleSheet: { create: (s) => s },
}));

vi.mock('@/pdf/templates/AdmissionFormPDF', () => ({
  default: () => null,
}));

vi.mock('@/lib/institutional-logo', () => ({
  getInstitutionalLogoDataUrl: () => 'data:image/png;base64,iVBORw0KGgo=',
}));

vi.mock('@/lib/admission-qr', () => ({
  generateAdmissionQrDataUrl: vi.fn().mockResolvedValue({
    url: 'https://kucet.example.com/admission',
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  }),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args) => mockCheckRateLimit(...args),
  getTieredKey: () => 'test-key',
}));

vi.mock('@/lib/encryption', () => ({
  decrypt: (v) => (v ? String(v).replace(/^enc:/, '') : ''),
}));

vi.mock('@/lib/api-utils', async () => {
  const actual = await vi.importActual('@/lib/api-utils');
  return {
    ...actual,
    getAuthUser: (...args) => mockGetAuthUser(...args),
    logAudit: (...args) => mockLogAudit(...args),
  };
});

// Simple chainable mock DB that filters mockDbRows based on caller test setup
let nextSelectResult = [];
vi.mock('@/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => {
          const promise = Promise.resolve(nextSelectResult);
          promise.limit = async (n) => nextSelectResult.slice(0, n);
          promise.orderBy = async () => nextSelectResult;
          return promise;
        },
      }),
    }),
  },
}));

import {
  authorizeAdmissionDownload,
  resolveWorkflowStatus,
  sanitizeFilenameSegment,
  buildSafePdfFilename,
  buildZipFilename,
  parseCustomIdentifiers,
  buildExportManifestText,
  resolveImageToDataUri,
  generateBulkAdmissionFormsZip,
  AdmissionDownloadError,
} from '@/services/admission/AdmissionFormDownloadService';
import { GET as downloadIndividualGET } from '@/app/api/staff/admission/forms/[id]/download/route';
import { POST as bulkDownloadPOST } from '@/app/api/staff/admission/forms/bulk-download/route';
import { POST as validateIdentifiersPOST } from '@/app/api/staff/admission/forms/validate-identifiers/route';

function makeDraft(overrides = {}) {
  return {
    id: 101,
    status: 'DRAFT',
    admission_year: '2026-27',
    entrance_exam: 'TG EAPCET',
    branch: 'CSE',
    name: 'ALICE REDDY',
    father_name: 'BOB REDDY',
    mother_name: 'CAROL REDDY',
    dob: '2007-05-10',
    gender: 'FEMALE',
    email: 'alice@example.com',
    student_mobile: 'enc:9876543210',
    guardian_mobile: 'enc:9876543211',
    aadhaar_no: 'enc:123456789012',
    roll_no: null,
    pfp: null,
    signature: null,
    exam_rank: 1200,
    area_status: 'Local',
    category: 'OC',
    fee_reimbursement: 'NO',
    ...overrides,
  };
}

describe('AdmissionFormDownloadService helpers', () => {
  it('authorizes only admission, admin, super_admin, and principal roles', () => {
    expect(authorizeAdmissionDownload({ role: 'admission' })).toBe(true);
    expect(authorizeAdmissionDownload({ role: 'admin' })).toBe(true);
    expect(authorizeAdmissionDownload({ role: 'super_admin' })).toBe(true);
    expect(authorizeAdmissionDownload({ role: 'principal' })).toBe(true);

    expect(() => authorizeAdmissionDownload(null)).toThrow(AdmissionDownloadError);
    for (const denied of ['staff', 'faculty', 'hod', 'scholarship', 'student', 'clerk']) {
      expect(() => authorizeAdmissionDownload({ role: denied })).toThrow(/Access denied/);
    }
  });

  it('maps draft and finalize workflows strictly', () => {
    expect(resolveWorkflowStatus('draft')).toEqual({ workflow: 'draft', status: 'DRAFT' });
    expect(resolveWorkflowStatus('FINALIZE')).toEqual({ workflow: 'finalize', status: 'PROCESSED' });
    expect(() => resolveWorkflowStatus('finalized')).toThrow(/Invalid workflow/);
    expect(() => resolveWorkflowStatus('all')).toThrow(/Invalid workflow/);
  });

  it('sanitizes filenames against path traversal and ensures uniqueness', () => {
    expect(sanitizeFilenameSegment('../../etc/passwd')).toBe('etcpasswd');
    expect(sanitizeFilenameSegment('26567T0901 / test')).toBe('26567T0901_test');

    const used = new Set();
    const d1 = { id: 1, roll_no: '26567T0901' };
    const d2 = { id: 2, roll_no: '26567T0901' };
    const d3 = { id: 3, roll_no: null };

    expect(buildSafePdfFilename(d1, used)).toBe('26567T0901_Admission_Form.pdf');
    expect(buildSafePdfFilename(d2, used)).toBe('26567T0901_2_Admission_Form.pdf');
    expect(buildSafePdfFilename(d3, used)).toBe('APP-3_Admission_Form.pdf');
  });

  it('builds descriptive ZIP filenames', () => {
    expect(
      buildZipFilename({ workflow: 'draft', branch: 'CSE', entryYear: 2026, mode: 'branch' })
    ).toBe('CSE_Draft_Admission_Forms_2026.zip');
    expect(
      buildZipFilename({ workflow: 'finalize', branch: 'ECE', entryYear: 2026, mode: 'selected' })
    ).toBe('ECE_Finalize_Selected_Admission_Forms_2026.zip');
  });

  it('parses newline and comma separated custom identifiers and detects duplicates', () => {
    const parsed = parseCustomIdentifiers('  app-101 , 102\n\nAPP-101\n26567t0901, 102 ');
    expect(parsed.totalProvided).toBe(5);
    expect(parsed.unique).toEqual(['APP-101', '102', '26567T0901']);
    expect(parsed.duplicates).toEqual(['APP-101', '102']);
  });

  it('returns null gracefully for missing or corrupt photos', async () => {
    expect(await resolveImageToDataUri(null, 'jpeg')).toBeNull();
    expect(await resolveImageToDataUri('not-a-valid-data-uri', 'jpeg')).toBeNull();
    expect(await resolveImageToDataUri('data:image/jpeg;base64,INVALID!!!', 'jpeg')).toBeNull();
  });

  it('builds operational export manifest without leaking PII', () => {
    const text = buildExportManifestText({
      workflow: 'draft',
      mode: 'custom',
      branch: 'CSE',
      requested: 4,
      generated: 2,
      duplicateCount: 1,
      notFoundCount: 1,
      wrongWorkflowCount: 0,
      wrongBranchCount: 0,
      failedCount: 0,
      duplicates: ['APP-1'],
      notFound: ['APP-999'],
      wrongWorkflow: [],
      wrongBranch: [],
      failed: [],
    });
    expect(text).toContain('Requested: 4');
    expect(text).toContain('Successfully Generated: 2');
    expect(text).toContain('Not Found: APP-999');
    expect(text).not.toContain('aadhaar');
  });
});

describe('Admission Form Download API Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nextSelectResult = [];
    mockDbRows.length = 0;
  });

  it('rejects unauthenticated and unauthorized individual download requests', async () => {
    mockGetAuthUser.mockResolvedValueOnce(null);
    const req1 = new Request('http://localhost/api/staff/admission/forms/101/download?workflow=draft');
    const res1 = await downloadIndividualGET(req1, { params: Promise.resolve({ id: '101' }) });
    expect(res1.status).toBe(401);

    mockGetAuthUser.mockResolvedValueOnce({ id: 5, role: 'faculty' });
    const req2 = new Request('http://localhost/api/staff/admission/forms/101/download?workflow=draft');
    const res2 = await downloadIndividualGET(req2, { params: Promise.resolve({ id: '101' }) });
    expect(res2.status).toBe(403);
  });

  it('enforces workflow isolation on individual download (409 on mismatch)', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ id: 2, role: 'admission' });
    nextSelectResult = [makeDraft({ id: 101, status: 'PROCESSED' })];

    const req = new Request('http://localhost/api/staff/admission/forms/101/download?workflow=draft');
    const res = await downloadIndividualGET(req, { params: Promise.resolve({ id: '101' }) });
    expect(res.status).toBe(409);
  });

  it('downloads an eligible individual draft PDF with safe attachment headers', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ id: 2, role: 'admission' });
    nextSelectResult = [makeDraft({ id: 101, status: 'DRAFT', roll_no: '26567T0901' })];

    const req = new Request('http://localhost/api/staff/admission/forms/101/download?workflow=draft');
    const res = await downloadIndividualGET(req, { params: Promise.resolve({ id: '101' }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="26567T0901_Admission_Form.pdf"');
    expect(res.headers.get('Cache-Control')).toContain('private');
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(mockLogAudit).toHaveBeenCalledTimes(1);
  });

  it('rejects generic staff role on bulk download endpoint', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ id: 9, role: 'staff' });
    const req = new Request('http://localhost/api/staff/admission/forms/bulk-download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow: 'draft', mode: 'branch', branch: 'CSE' }),
    });
    const res = await bulkDownloadPOST(req);
    expect(res.status).toBe(403);
  });

  it('returns 404 when no eligible records exist for branch export', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ id: 2, role: 'admission' });
    nextSelectResult = [];

    const req = new Request('http://localhost/api/staff/admission/forms/bulk-download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow: 'draft', mode: 'branch', branch: 'CSE', entryYear: 2026 }),
    });
    const res = await bulkDownloadPOST(req);
    expect(res.status).toBe(404);
  });

  it('creates a valid ZIP with separate PDFs and EXPORT_SUMMARY.txt on partial failures', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ id: 2, role: 'admission' });
    nextSelectResult = [
      makeDraft({ id: 101, status: 'DRAFT', roll_no: '26567T0901' }),
      makeDraft({ id: 102, status: 'PROCESSED', roll_no: '26567T0902' }), // wrong workflow
    ];

    const req = new Request('http://localhost/api/staff/admission/forms/bulk-download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workflow: 'draft',
        mode: 'custom',
        identifiers: '26567T0901\n26567T0902\n99999\n26567T0901',
      }),
    });
    const res = await bulkDownloadPOST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/zip');

    const arrayBuf = await res.arrayBuffer();
    const zip = new PizZip(Buffer.from(arrayBuf));
    const files = Object.keys(zip.files);

    expect(files).toContain('26567T0901_Admission_Form.pdf');
    expect(files).not.toContain('26567T0902_Admission_Form.pdf');
    expect(files).toContain('EXPORT_SUMMARY.txt');

    const summaryText = zip.file('EXPORT_SUMMARY.txt').asText();
    expect(summaryText).toContain('Successfully Generated: 1');
    expect(summaryText).toContain('Not Found: 99999');
    expect(summaryText).toContain('Not Eligible for Workflow: 26567T0902');
    expect(summaryText).toContain('Duplicate Identifiers: 26567T0901');

    const headerSummary = JSON.parse(Buffer.from(res.headers.get('X-Export-Summary'), 'base64').toString('utf8'));
    expect(headerSummary.generated).toBe(1);
    expect(headerSummary.notFoundCount).toBe(1);
    expect(headerSummary.wrongWorkflowCount).toBe(1);
    expect(headerSummary.duplicateCount).toBe(1);
  });

  it('continues generating remaining PDFs if one student PDF render fails', async () => {
    nextSelectResult = [
      makeDraft({ id: 201, status: 'PROCESSED', roll_no: '26567T0911' }),
      makeDraft({ id: 202, status: 'PROCESSED', roll_no: '26567T0912' }),
    ];
    mockRenderToBuffer
      .mockRejectedValueOnce(new Error('Simulated render failure'))
      .mockResolvedValueOnce(Buffer.from('%PDF-1.4\nOK\n%%EOF'));

    const { buffer, summary } = await generateBulkAdmissionFormsZip({
      workflow: 'finalize',
      mode: 'selected',
      ids: [201, 202],
    });

    expect(summary.generated).toBe(1);
    expect(summary.failedCount).toBe(1);
    expect(summary.failed).toEqual(['26567T0911']);

    const zip = new PizZip(buffer);
    expect(Object.keys(zip.files)).toContain('26567T0912_Admission_Form.pdf');
    expect(Object.keys(zip.files)).toContain('EXPORT_SUMMARY.txt');
  });

  it('validates custom identifiers endpoint accurately', async () => {
    mockGetAuthUser.mockResolvedValueOnce({ id: 2, role: 'principal' });
    nextSelectResult = [
      makeDraft({ id: 301, status: 'PROCESSED', branch: 'CSE', roll_no: null }),
      makeDraft({ id: 302, status: 'DRAFT', branch: 'CSE', roll_no: null }),
    ];

    const req = new Request('http://localhost/api/staff/admission/forms/validate-identifiers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workflow: 'finalize',
        identifiers: 'APP-301, 302, APP-999, 301',
      }),
    });
    const res = await validateIdentifiersPOST(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.totalProvided).toBe(4);
    expect(data.validCount).toBe(1);
    expect(data.duplicates).toEqual(['301']);
    expect(data.notFound).toEqual(['APP-999']);
    expect(data.wrongWorkflow).toEqual(['302']);
  });
});
