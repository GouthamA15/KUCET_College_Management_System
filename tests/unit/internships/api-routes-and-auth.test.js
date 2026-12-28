import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetAuthUser = vi.fn();
vi.mock('@/lib/api-utils', () => ({
  getAuthUser: (...args) => mockGetAuthUser(...args),
  apiResponse: (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  apiError: (error, status = 400, details = undefined) => new Response(JSON.stringify({ success: false, error, ...(details ? { details } : {}) }), { status, headers: { 'content-type': 'application/json' } }),
}));

const mockGetApplicationsQueue = vi.fn();
vi.mock('@/services/internships/StudentInternshipService', () => ({
  StudentInternshipService: {
    getApplicationsQueue: (...args) => mockGetApplicationsQueue(...args),
    getInternshipById: vi.fn(),
    reviewApplication: vi.fn(),
    handleWithdrawalReview: vi.fn(),
    verifyCompletion: vi.fn(),
  },
}));

const mockCreateOpportunity = vi.fn();
const mockGetOpportunities = vi.fn();
const mockSetOpportunityStatus = vi.fn();
const mockUpdateOpportunity = vi.fn();
vi.mock('@/services/internships/InternshipOpportunityService', () => ({
  InternshipOpportunityService: {
    getOpportunities: (...args) => mockGetOpportunities(...args),
    createOpportunity: (...args) => mockCreateOpportunity(...args),
    setOpportunityStatus: (...args) => mockSetOpportunityStatus(...args),
    updateOpportunity: (...args) => mockUpdateOpportunity(...args),
    getOpportunityById: vi.fn(),
  },
}));

const mockCreateCompany = vi.fn();
const mockVerifyCompany = vi.fn();
const mockUpdateCompany = vi.fn();
vi.mock('@/services/internships/InternshipCompanyService', () => ({
  InternshipCompanyService: {
    getCompanies: vi.fn().mockResolvedValue({ items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } }),
    getCompanyById: vi.fn(),
    createCompany: (...args) => mockCreateCompany(...args),
    verifyCompany: (...args) => mockVerifyCompany(...args),
    updateCompany: (...args) => mockUpdateCompany(...args),
  },
}));

const mockGetDashboardMetrics = vi.fn();
vi.mock('@/services/internships/InternshipReportingService', () => ({
  InternshipReportingService: {
    getDashboardMetrics: (...args) => mockGetDashboardMetrics(...args),
    getAnalytics: vi.fn(),
    getReportData: vi.fn(),
  },
}));

vi.mock('@/services/identity/CoordinatorAssignmentService', () => ({
  CoordinatorAssignmentService: {
    getActiveInternshipCoordinator: vi.fn().mockResolvedValue({ staff_id: 10, staff_name: 'Dr. Coord' }),
  },
}));

import { GET as getApplications } from '@/app/api/staff/internship/applications/route';
import { GET as getDashboard } from '@/app/api/staff/internship/dashboard/route';
import { POST as createOpportunity } from '@/app/api/staff/internship/opportunities/route';
import { PUT as putOpportunity, PATCH as patchOpportunity } from '@/app/api/staff/internship/opportunities/[id]/route';
import { POST as createCompany } from '@/app/api/staff/internship/companies/route';
import { PUT as putCompany } from '@/app/api/staff/internship/companies/[id]/route';

describe('Internship Coordinator API Routes & Authorization Matrix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('GET /api/staff/internship/applications (INT-001)', () => {
    it('returns 403 for unauthorized faculty/student', async () => {
      mockGetAuthUser.mockResolvedValue(null);
      const req = new Request('http://localhost/api/staff/internship/applications?page=1&limit=20&queue=INTERNAL_APPLICATIONS');
      const res = await getApplications(req);
      expect(res.status).toBe(403);
      expect(mockGetAuthUser).toHaveBeenCalledWith('internship_coordinator_read');
    });

    it('calls StudentInternshipService.getApplicationsQueue with queue param (not queueType)', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      mockGetApplicationsQueue.mockResolvedValue({ items: [{ id: 1 }], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } });

      const req = new Request('http://localhost/api/staff/internship/applications?page=1&limit=20&queue=PENDING_APPROVALS&branch=CSE');
      const res = await getApplications(req);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(mockGetApplicationsQueue).toHaveBeenCalledWith({
        page: 1,
        limit: 20,
        queue: 'PENDING_APPROVALS',
        branch: 'CSE',
        academicYear: 'ALL',
        status: 'ALL',
        search: '',
      });
    });

    it('clamps pagination bounds (page >= 1, limit <= 100)', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      mockGetApplicationsQueue.mockResolvedValue({ items: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 1 } });

      const req = new Request('http://localhost/api/staff/internship/applications?page=-5&limit=500');
      const res = await getApplications(req);
      expect(res.status).toBe(200);
      expect(mockGetApplicationsQueue).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 100 })
      );
    });

    it('returns 500 with safe message on service failure', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      mockGetApplicationsQueue.mockRejectedValue(new Error('DB connection dropped'));

      const req = new Request('http://localhost/api/staff/internship/applications');
      const res = await getApplications(req);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe('Failed to fetch internship applications queue');
    });
  });

  describe('GET /api/staff/internship/dashboard (Principal Read-Only)', () => {
    it('returns readOnly: true permission flag for Principal', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 99, role: 'faculty', is_principal: true, is_internship_read_only: true });
      mockGetDashboardMetrics.mockResolvedValue({ total_internships: 5, verified_companies: 2 });

      const res = await getDashboard(new Request('http://localhost/api/staff/internship/dashboard'));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.data.permissions).toEqual({ readOnly: true, canMutate: false });
    });
  });

  describe('POST /api/staff/internship/opportunities (INT-002)', () => {
    it('denies Principal mutation with 403', async () => {
      mockGetAuthUser.mockResolvedValue(null);
      const req = new Request('http://localhost/api/staff/internship/opportunities', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const res = await createOpportunity(req);
      expect(res.status).toBe(403);
      expect(mockGetAuthUser).toHaveBeenCalledWith('internship_coordinator');
    });

    it('accepts required start_date and normalizes empty string end_date & min_cgpa to null', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      mockCreateOpportunity.mockResolvedValue({ id: 42, title: 'Backend Intern', status: 'DRAFT' });

      const req = new Request('http://localhost/api/staff/internship/opportunities', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          company_id: 1,
          title: 'Backend Intern',
          description: 'Build reliable backend APIs and services.',
          eligible_branches: ['CSE', 'IT'],
          eligible_academic_years: ['ALL'],
          start_date: '2026-06-01',
          end_date: '',
          min_cgpa: '',
          deadline: '2026-05-15',
          status: 'DRAFT',
        }),
      });

      const res = await createOpportunity(req);
      expect(res.status).toBe(201);
      expect(mockCreateOpportunity).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2026-06-01',
          endDate: null,
          minCgpa: null,
          status: 'DRAFT',
        }),
        10,
        expect.any(Object)
      );
    });

    it('rejects missing start_date or end_date earlier than start_date with 400', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });

      const reqMissingStart = new Request('http://localhost/api/staff/internship/opportunities', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          company_id: 1,
          title: 'Backend Intern',
          description: 'Build reliable backend APIs and services.',
          eligible_branches: ['ALL'],
          eligible_academic_years: ['ALL'],
          start_date: '',
          deadline: '2026-05-15',
        }),
      });
      const res1 = await createOpportunity(reqMissingStart);
      expect(res1.status).toBe(400);

      const reqBadRange = new Request('http://localhost/api/staff/internship/opportunities', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          company_id: 1,
          title: 'Backend Intern',
          description: 'Build reliable backend APIs and services.',
          eligible_branches: ['ALL'],
          eligible_academic_years: ['ALL'],
          start_date: '2026-06-15',
          end_date: '2026-06-01',
          deadline: '2026-05-15',
        }),
      });
      const res2 = await createOpportunity(reqBadRange);
      expect(res2.status).toBe(400);
    });
  });

  describe('PUT & PATCH /api/staff/internship/opportunities/[id] (INT-011)', () => {
    it('rejects invalid status values via Zod', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      const req = new Request('http://localhost/api/staff/internship/opportunities/5', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'HACKED_STATUS' }),
      });
      const res = await patchOpportunity(req, { params: Promise.resolve({ id: '5' }) });
      expect(res.status).toBe(400);
      expect(mockSetOpportunityStatus).not.toHaveBeenCalled();
    });

    it('rejects PUT when end_date precedes start_date', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      const req = new Request('http://localhost/api/staff/internship/opportunities/5', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ start_date: '2026-07-01', end_date: '2026-06-01' }),
      });
      const res = await putOpportunity(req, { params: Promise.resolve({ id: '5' }) });
      expect(res.status).toBe(400);
      expect(mockUpdateOpportunity).not.toHaveBeenCalled();
    });

    it('allows partial PUT without overwriting omitted fields', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      mockUpdateOpportunity.mockResolvedValue({ id: 5, title: 'Updated Title' });
      const req = new Request('http://localhost/api/staff/internship/opportunities/5', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Updated Title', end_date: '' }),
      });
      const res = await putOpportunity(req, { params: Promise.resolve({ id: '5' }) });
      expect(res.status).toBe(200);
      expect(mockUpdateOpportunity).toHaveBeenCalledWith(
        '5',
        expect.objectContaining({ title: 'Updated Title', endDate: null, description: undefined, startDate: undefined }),
        10,
        expect.any(Object)
      );
    });
  });

  describe('Companies POST/PUT (INT-010 & Verification Policy)', () => {
    it('defaults coordinator-created companies to auto_verify: false and returns 409 on duplicate', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });
      mockCreateCompany.mockResolvedValue({
        isExisting: true,
        company: { id: 3, company_name: 'Acme Corp', verification_status: 'VERIFIED', contact_email: 'secret@acme.com' },
      });

      const req = new Request('http://localhost/api/staff/internship/companies', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ company_name: 'Acme Corp' }),
      });
      const res = await createCompany(req);
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.data.contact_email).toBeUndefined();
      expect(mockCreateCompany).toHaveBeenCalledWith(expect.objectContaining({ autoVerify: false }));
    });

    it('PUT rejects reverting to PENDING_VERIFICATION and does not call updateCompany for status-only updates', async () => {
      mockGetAuthUser.mockResolvedValue({ id: 10, role: 'faculty', is_internship_coordinator: true });

      const reqInvalid = new Request('http://localhost/api/staff/internship/companies/3', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'PENDING_VERIFICATION' }),
      });
      const resInvalid = await putCompany(reqInvalid, { params: Promise.resolve({ id: '3' }) });
      expect(resInvalid.status).toBe(400);

      mockVerifyCompany.mockResolvedValue({ id: 3, verification_status: 'VERIFIED' });
      const reqVerify = new Request('http://localhost/api/staff/internship/companies/3', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'VERIFIED' }),
      });
      const resVerify = await putCompany(reqVerify, { params: Promise.resolve({ id: '3' }) });
      expect(resVerify.status).toBe(200);
      expect(mockVerifyCompany).toHaveBeenCalledTimes(1);
      expect(mockUpdateCompany).not.toHaveBeenCalled();
    });
  });
});
