import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from '@/db';
import {
  normalizeAssetPath,
  isStaticPublicAsset,
  canUserAccessAsset,
  isUserActive
} from '@/lib/asset-auth';

// Default mock DB records
const CSE_ROLL = '24567T0901'; // 09 -> CSE
const ECE_ROLL = '24567T1501'; // 15 -> ECE

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(async () => [])
          }))
        }))
      }))
    })),
    query: {
      principal: {
        findFirst: vi.fn(async () => ({ id: 1 }))
      },
      staffAccounts: {
        findFirst: vi.fn(async () => ({ id: 10, account_status: 'ACTIVE', signature: 'kucet/staff/signatures/own_sig.png' }))
      },
      students: {
        findFirst: vi.fn(async () => ({ id: 100, roll_no: '24567T0901', pfp: 'kucet/students/pfp/stu100_photo.webp' }))
      },
      studentImages: {
        findFirst: vi.fn(async () => ({ student_id: 100, pfp: 'kucet/students/pfp/stu100_photo.webp' }))
      },
      studentSignatures: {
        findFirst: vi.fn(async () => ({ student_id: 100, signature: 'kucet/students/signatures/stu100_sig.png' }))
      },
      studentAdmissionDrafts: {
        findMany: vi.fn(async () => [
          { pfp: 'kucet/admission_drafts/pfp/draft_photo.webp', signature: 'kucet/admission_drafts/signatures/draft_sig.webp' }
        ])
      },
      studentProfileRequests: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => [
          { new_pfp: 'kucet/requests/pfp/req_photo.webp', new_signature: null, proof_url: 'kucet/requests/proofs/id_proof.pdf' }
        ])
      },
      studentRequests: {
        findMany: vi.fn(async () => [{ request_id: 501 }])
      },
      studentRequestImages: {
        findMany: vi.fn(async () => [
          { request_id: 501, payment_screenshot: 'kucet/certificates/payments/pay_screenshot_501.webp' }
        ])
      },
      bugReports: {
        findMany: vi.fn(async () => [
          { screenshot_url: 'kucet/bug_reports/bug_screen_1.png' }
        ])
      },
      internshipDocuments: {
        findFirst: vi.fn(async () => ({ id: 700 }))
      }
    }
  }
}));

describe('Asset Authorization Matrix & Path Traversal Protection Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.query.students.findFirst.mockResolvedValue({ id: 100, roll_no: CSE_ROLL, pfp: 'kucet/students/pfp/stu100_photo.webp' });
    db.query.studentImages.findFirst.mockResolvedValue({ student_id: 100, pfp: 'kucet/students/pfp/stu100_photo.webp' });
    db.query.studentSignatures.findFirst.mockResolvedValue({ student_id: 100, signature: 'kucet/students/signatures/stu100_sig.png' });
    db.query.staffAccounts.findFirst.mockResolvedValue({ id: 10, account_status: 'ACTIVE', signature: 'kucet/staff/signatures/own_sig.png' });
  });

  // 10 Institutional Roles
  const roles = {
    student: { id: 100, student_id: 100, roll_no: CSE_ROLL, email: 'stu100@kucet.ac.in', role: 'student' },
    staff: { id: 20, email: 'staff@kucet.ac.in', role: 'staff', staffId: 20 },
    facultyCse: { id: 12, email: 'faculty_cse@kucet.ac.in', role: 'faculty', branch: 'CSE', authorized_branches: ['CSE'], staffId: 12 },
    facultyEce: { id: 13, email: 'faculty_ece@kucet.ac.in', role: 'faculty', branch: 'ECE', authorized_branches: ['ECE'], staffId: 13 },
    hodCse: { id: 14, email: 'hod_cse@kucet.ac.in', role: 'hod', is_hod: true, branch: 'CSE', hod_branches: ['CSE'], authorized_branches: ['CSE'], staffId: 14 },
    hodEce: { id: 15, email: 'hod_ece@kucet.ac.in', role: 'hod', is_hod: true, branch: 'ECE', hod_branches: ['ECE'], authorized_branches: ['ECE'], staffId: 15 },
    admission: { id: 11, email: 'admission@kucet.ac.in', role: 'admission', staffId: 11 },
    finance: { id: 16, email: 'finance@kucet.ac.in', role: 'finance', staffId: 16 },
    scholarship: { id: 10, email: 'scholarship@kucet.ac.in', role: 'scholarship', staffId: 10 },
    principal: { id: 2, email: 'principal@kucet.ac.in', role: 'principal', is_principal: true },
    admin: { id: 1, email: 'admin@kucet.ac.in', role: 'admin' },
    superAdmin: { id: 99, email: 'superadmin@kucet.ac.in', role: 'super_admin' },
  };

  describe('Path Normalization & Traversal Defense', () => {
    it('strips prefixes cleanly and blocks traversal, null bytes, backslashes, and malformed URIs', () => {
      expect(normalizeAssetPath('/kucet/students/pfp/abc.jpg?v=123')).toBe('students/pfp/abc.jpg');
      expect(normalizeAssetPath('/api/assets/view/kucet/admission_drafts/signatures/lthzn.webp')).toBe('admission_drafts/signatures/lthzn.webp');
      expect(normalizeAssetPath('/uploads/kucet/students/pfp/test.png')).toBe('students/pfp/test.png');
      expect(normalizeAssetPath('https://server.com/api/assets/view/v1778/kucet/staff/pfp/staff1.jpg')).toBe('staff/pfp/staff1.jpg');

      // Traversal vectors must neutralize to empty string
      expect(normalizeAssetPath('kucet/../../etc/passwd')).toBe('');
      expect(normalizeAssetPath('kucet/%2e%2e/%2e%2e/etc/passwd')).toBe('');
      expect(normalizeAssetPath('kucet/%252e%252e/%252e%252e/etc/passwd')).toBe('');
      expect(normalizeAssetPath('kucet\\..\\..\\etc\\passwd')).toBe('');
      expect(normalizeAssetPath('kucet/students/pfp/test.png%00.jpg')).toBe('');
      expect(normalizeAssetPath('%E0%A4%A')).toBe('');
    });

    it('blocks path traversal even when disguised as static public assets or requested by super_admin', async () => {
      expect(isStaticPublicAsset('/assets/ku-logo.png')).toBe(true);
      expect(isStaticPublicAsset('/assets/default-avatar.svg')).toBe(true);
      expect(isStaticPublicAsset('/assets/../../secrets/ku-logo.png')).toBe(false);
      expect(isStaticPublicAsset('/assets/DevPics/../../etc/passwd')).toBe(false);
      expect(isStaticPublicAsset('/assets/%2e%2e/backups/db.sql')).toBe(false);

      expect(await canUserAccessAsset(roles.admin, 'kucet/../../etc/passwd')).toBe(false);
      expect(await canUserAccessAsset(roles.superAdmin, 'kucet/%252e%252e/secrets.env')).toBe(false);
      expect(await canUserAccessAsset(roles.superAdmin, 'kucet/students/pfp/a.png%00.jpg')).toBe(false);
    });
  });

  describe('Complete 10-Role Authorization Matrix across Protected Categories', () => {
    it('BACKUPS: strictly Admin and Super-Admin only (Principal, HOD, Staff, Students denied)', async () => {
      const target = 'kucet/backups/db_backup_2026.sql.gz';
      expect(await canUserAccessAsset(null, target)).toBe(false);
      expect(await canUserAccessAsset(roles.admin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.superAdmin, target)).toBe(true);

      for (const nonAdmin of [roles.principal, roles.hodCse, roles.facultyCse, roles.admission, roles.finance, roles.scholarship, roles.staff, roles.student]) {
        expect(await canUserAccessAsset(nonAdmin, target)).toBe(false);
      }
    });

    it('ADMISSION DRAFTS: Admin, Super-Admin, Principal, Admission, and owning Student only', async () => {
      const target = 'kucet/admission_drafts/signatures/draft_sig.webp';
      expect(await canUserAccessAsset(roles.admin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.superAdmin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.principal, target)).toBe(true);
      expect(await canUserAccessAsset(roles.admission, target)).toBe(true);
      expect(await canUserAccessAsset(roles.student, target)).toBe(true);

      for (const denied of [roles.hodCse, roles.facultyCse, roles.finance, roles.scholarship, roles.staff]) {
        expect(await canUserAccessAsset(denied, target)).toBe(false);
      }
    });

    it('PAYMENT SCREENSHOTS: Admin, Super-Admin, Principal, Finance, Scholarship, and owning Student only', async () => {
      const target = 'kucet/certificates/payments/pay_screenshot_501.webp';
      expect(await canUserAccessAsset(roles.admin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.superAdmin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.principal, target)).toBe(true);
      expect(await canUserAccessAsset(roles.finance, target)).toBe(true);
      expect(await canUserAccessAsset(roles.scholarship, target)).toBe(true);
      expect(await canUserAccessAsset(roles.student, target)).toBe(true);
      expect(await canUserAccessAsset(roles.student, 'kucet/certificates/payments/pay_screenshot_999.webp')).toBe(false);

      for (const denied of [roles.hodCse, roles.facultyCse, roles.admission, roles.staff]) {
        expect(await canUserAccessAsset(denied, target)).toBe(false);
      }
    });

    it('INTERNSHIPS: Admin, Super-Admin, Principal, Internship Coordinator, and owning Student only', async () => {
      const target = 'kucet/internships/offer_letter_100.pdf';
      const coordinator = { ...roles.facultyCse, is_internship_coordinator: true };

      expect(await canUserAccessAsset(roles.admin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.superAdmin, target)).toBe(true);
      expect(await canUserAccessAsset(roles.principal, target)).toBe(true);
      expect(await canUserAccessAsset(coordinator, target)).toBe(true);
      expect(await canUserAccessAsset(roles.student, target)).toBe(true);

      for (const denied of [roles.hodCse, roles.facultyCse, roles.admission, roles.finance, roles.scholarship, roles.staff]) {
        expect(await canUserAccessAsset(denied, target)).toBe(false);
      }
    });

    it('STAFF SIGNATURES: enforces own-record and HOD department boundary; Students strictly denied', async () => {
      const ownSig = 'kucet/staff/signatures/own_sig.png';
      const otherDeptSig = 'kucet/staff/signatures/ece_faculty_sig.png';

      expect(await canUserAccessAsset(roles.admin, otherDeptSig)).toBe(true);
      expect(await canUserAccessAsset(roles.superAdmin, otherDeptSig)).toBe(true);
      expect(await canUserAccessAsset(roles.principal, otherDeptSig)).toBe(true);

      // Own signature permitted
      expect(await canUserAccessAsset(roles.facultyCse, ownSig)).toBe(true);
      expect(await canUserAccessAsset(roles.finance, ownSig)).toBe(true);
      expect(await canUserAccessAsset(roles.staff, ownSig)).toBe(true);

      // Other colleague's signature denied for non-HOD/non-Principal
      expect(await canUserAccessAsset(roles.facultyCse, otherDeptSig)).toBe(false);
      expect(await canUserAccessAsset(roles.admission, otherDeptSig)).toBe(false);
      expect(await canUserAccessAsset(roles.student, ownSig)).toBe(false);
      expect(await canUserAccessAsset(roles.student, 'kucet/staff/pfp/faculty1.webp')).toBe(false);

      // HOD CSE cannot access ECE staff signature, but CAN access CSE staff signature
      db.select.mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            innerJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockResolvedValue([{ staff_id: 99, signature: otherDeptSig, department_code: 'ECE' }])
            })
          })
        })
      });
      expect(await canUserAccessAsset(roles.hodCse, otherDeptSig)).toBe(false);

      db.select.mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            innerJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockResolvedValue([{ staff_id: 88, signature: 'kucet/staff/signatures/cse_faculty.png', department_code: 'CSE' }])
            })
          })
        })
      });
      expect(await canUserAccessAsset(roles.hodCse, 'kucet/staff/signatures/cse_faculty.png')).toBe(true);
    });

    it('STUDENT SIGNATURES & PFPS: enforces department boundaries for Faculty and HOD; blocks cross-branch snooping', async () => {
      const csePhoto = 'kucet/students/pfp/stu100_photo.webp';
      const cseSig = 'kucet/students/signatures/stu100_sig.png';

      // CSE student asset -> CSE faculty/HOD allowed, ECE faculty/HOD denied!
      expect(await canUserAccessAsset(roles.facultyCse, csePhoto)).toBe(true);
      expect(await canUserAccessAsset(roles.facultyEce, csePhoto)).toBe(false);
      expect(await canUserAccessAsset(roles.hodCse, csePhoto)).toBe(true);
      expect(await canUserAccessAsset(roles.hodEce, csePhoto)).toBe(false);

      // Student signatures: Principal, Admission, and SAME-branch HOD allowed; Faculty, Scholarship, Finance, Staff, cross-branch HOD denied
      expect(await canUserAccessAsset(roles.admission, cseSig)).toBe(true);
      expect(await canUserAccessAsset(roles.principal, cseSig)).toBe(true);
      expect(await canUserAccessAsset(roles.hodCse, cseSig)).toBe(true);
      expect(await canUserAccessAsset(roles.hodEce, cseSig)).toBe(false);
      expect(await canUserAccessAsset(roles.facultyCse, cseSig)).toBe(false);
      expect(await canUserAccessAsset(roles.scholarship, cseSig)).toBe(false);
      expect(await canUserAccessAsset(roles.finance, cseSig)).toBe(false);
      expect(await canUserAccessAsset(roles.staff, cseSig)).toBe(false);

      // Generic staff and finance denied from browsing student photos/proofs
      expect(await canUserAccessAsset(roles.staff, csePhoto)).toBe(false);
      expect(await canUserAccessAsset(roles.finance, csePhoto)).toBe(false);
    });

    it('STUDENT OWNERSHIP: denies missing ownership records and prevents filename-only spoofing', async () => {
      expect(await canUserAccessAsset(roles.student, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
      expect(await canUserAccessAsset(roles.student, 'kucet/students/signatures/stu100_sig.png')).toBe(true);
      expect(await canUserAccessAsset(roles.student, 'kucet/requests/proofs/id_proof.pdf')).toBe(true);

      // Same filename under another path must fail exact match
      db.query.students.findFirst.mockResolvedValueOnce({ id: 100, roll_no: CSE_ROLL, pfp: 'kucet/students/pfp/another/stu100_photo.webp' });
      db.query.studentImages.findFirst.mockResolvedValueOnce(null);
      db.query.studentSignatures.findFirst.mockResolvedValueOnce(null);
      expect(await canUserAccessAsset(roles.student, 'kucet/students/pfp/stu100_photo.webp')).toBe(false);

      // Missing ownership
      db.query.students.findFirst.mockResolvedValueOnce(null);
      db.query.studentImages.findFirst.mockResolvedValueOnce(null);
      db.query.studentSignatures.findFirst.mockResolvedValueOnce(null);
      expect(await canUserAccessAsset(roles.student, 'kucet/students/pfp/other_photo.webp')).toBe(false);
    });

    it('isUserActive validates admin, super_admin, principal, active staff, and active student', async () => {
      expect(await isUserActive(roles.admin)).toBe(true);
      expect(await isUserActive(roles.superAdmin)).toBe(true);
      expect(await isUserActive(roles.principal)).toBe(true);
      expect(await isUserActive(roles.finance)).toBe(true);
      expect(await isUserActive(roles.student)).toBe(true);

      db.query.staffAccounts.findFirst.mockResolvedValueOnce({ id: 16, account_status: 'SUSPENDED' });
      expect(await isUserActive(roles.finance)).toBe(false);
    });
  });
});
