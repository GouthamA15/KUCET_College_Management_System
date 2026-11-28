import { describe, it, expect, vi } from 'vitest';
import { db } from '@/db';
import { 
  normalizeAssetPath, 
  isStaticPublicAsset, 
  canUserAccessAsset 
} from '@/lib/asset-auth';

// Mock DB queries for authorization tests
vi.mock('@/db', () => ({
  db: {
    query: {
      principal: {
        findFirst: vi.fn().mockImplementation(async ({ where: _where }) => {
          return { id: 1 };
        })
      },
      staffAccounts: {
        findFirst: vi.fn().mockImplementation(async ({ where: _where }) => {
          return { id: 10, is_active: true };
        })
      },
      students: {
        findFirst: vi.fn().mockImplementation(async ({ where: _where }) => {
          return { id: 100, roll_no: '21051A0501', pfp: 'kucet/students/pfp/stu100_photo.webp' };
        })
      },
      studentImages: {
        findFirst: vi.fn().mockImplementation(async ({ where: _where }) => {
          return { student_id: 100, pfp: 'kucet/students/pfp/stu100_photo.webp' };
        })
      },
      studentSignatures: {
        findFirst: vi.fn().mockImplementation(async ({ where: _where }) => {
          return { student_id: 100, signature: 'kucet/students/signatures/stu100_sig.png' };
        })
      },
      studentAdmissionDrafts: {
        findMany: vi.fn().mockImplementation(async () => [
          { pfp: 'kucet/admission_drafts/pfp/draft_photo.webp', signature: 'kucet/admission_drafts/signatures/draft_sig.webp' }
        ])
      },
      studentProfileRequests: {
        findMany: vi.fn().mockImplementation(async () => [
          { new_pfp: 'kucet/requests/pfp/req_photo.webp', new_signature: null, proof_url: 'kucet/requests/proofs/id_proof.pdf' }
        ])
      },
      studentRequests: {
        findMany: vi.fn().mockImplementation(async () => [
          { request_id: 501 }
        ])
      },
      studentRequestImages: {
        findMany: vi.fn().mockImplementation(async () => [
          { request_id: 501, payment_screenshot: 'kucet/certificates/payments/pay_screenshot_501.webp' }
        ])
      },
      bugReports: {
        findMany: vi.fn().mockImplementation(async () => [
          { screenshot_url: 'kucet/bug_reports/bug_screen_1.png' }
        ])
      }
    }
  }
}));

describe('Asset Authorization & Path Normalization Engine', () => {
  describe('normalizeAssetPath()', () => {
    it('should strip query strings and leading slashes', () => {
      expect(normalizeAssetPath('/kucet/students/pfp/abc.jpg?v=123')).toBe('students/pfp/abc.jpg');
    });

    it('should strip /api/assets/view/ and /uploads/ prefixes', () => {
      expect(normalizeAssetPath('/api/assets/view/kucet/admission_drafts/signatures/lthzn.webp')).toBe('admission_drafts/signatures/lthzn.webp');
      expect(normalizeAssetPath('/uploads/kucet/students/pfp/test.png')).toBe('students/pfp/test.png');
    });

    it('should strip domain and version prefixes', () => {
      expect(normalizeAssetPath('https://server.com/api/assets/view/v1778/kucet/staff/pfp/staff1.jpg')).toBe('staff/pfp/staff1.jpg');
    });
  });

  describe('isStaticPublicAsset()', () => {
    it('should identify static institutional branding assets', () => {
      expect(isStaticPublicAsset('/assets/ku-logo.png')).toBe(true);
      expect(isStaticPublicAsset('/assets/default-avatar.svg')).toBe(true);
      expect(isStaticPublicAsset('/manifest.json')).toBe(true);
      expect(isStaticPublicAsset('/favicon.ico')).toBe(true);
    });

    it('should reject confidential uploaded asset paths', () => {
      expect(isStaticPublicAsset('kucet/admission_drafts/signatures/lthzn.webp')).toBe(false);
      expect(isStaticPublicAsset('kucet/students/pfp/stu100_photo.webp')).toBe(false);
      expect(isStaticPublicAsset('kucet/backups/db_backup.sql.gz')).toBe(false);
    });
  });

  describe('canUserAccessAsset()', () => {
    const adminUser = { id: 1, email: 'admin@kucet.ac.in', role: 'admin' };
    const scholarshipUser = { id: 10, email: 'scholarship@kucet.ac.in', role: 'scholarship', staffId: 10 };
    const admissionUser = { id: 11, email: 'admission@kucet.ac.in', role: 'admission', staffId: 11 };
    const facultyUser = { id: 12, email: 'faculty@kucet.ac.in', role: 'faculty', staffId: 12 };
    const studentUser = { id: 100, student_id: 100, roll_no: '21051A0501', email: 'stu100@kucet.ac.in', role: 'student' };

    it('should ALLOW static public assets without authentication', async () => {
      const allowed = await canUserAccessAsset(null, '/assets/ku-logo.png');
      expect(allowed).toBe(true);
    });

    it('should REJECT sensitive private assets for unauthenticated users (Incognito/Direct link)', async () => {
      const allowed = await canUserAccessAsset(null, 'kucet/admission_drafts/signatures/lthzn.webp');
      expect(allowed).toBe(false);
    });

    it('should REJECT directory traversal attempts', async () => {
      const allowed = await canUserAccessAsset(adminUser, 'kucet/../../etc/passwd');
      expect(allowed).toBe(false);
      expect(await canUserAccessAsset(adminUser, 'kucet/%2e%2e/%2e%2e/etc/passwd')).toBe(false);
    });

    it('should ALLOW Super Admin to access all assets (including backups)', async () => {
      expect(await canUserAccessAsset(adminUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
      expect(await canUserAccessAsset(adminUser, 'kucet/backups/db_backup_2026.sql.gz')).toBe(true);
    });

    it('should enforce role-based least privilege across staff categories', async () => {
      // Backups denied for all staff roles
      expect(await canUserAccessAsset(scholarshipUser, 'kucet/backups/db_backup_2026.sql.gz')).toBe(false);
      expect(await canUserAccessAsset(admissionUser, 'kucet/backups/db_backup_2026.sql.gz')).toBe(false);
      expect(await canUserAccessAsset(facultyUser, 'kucet/backups/db_backup_2026.sql.gz')).toBe(false);

      // Admission drafts: admission allowed, scholarship/faculty denied
      expect(await canUserAccessAsset(admissionUser, 'kucet/admission_drafts/signatures/draft_sig.webp')).toBe(true);
      expect(await canUserAccessAsset(scholarshipUser, 'kucet/admission_drafts/signatures/draft_sig.webp')).toBe(false);
      expect(await canUserAccessAsset(facultyUser, 'kucet/admission_drafts/signatures/draft_sig.webp')).toBe(false);

      // Payment proofs: scholarship allowed, admission/faculty denied
      expect(await canUserAccessAsset(scholarshipUser, 'kucet/certificates/payments/pay_screenshot_501.webp')).toBe(true);
      expect(await canUserAccessAsset(admissionUser, 'kucet/certificates/payments/pay_screenshot_501.webp')).toBe(false);
      expect(await canUserAccessAsset(facultyUser, 'kucet/certificates/payments/pay_screenshot_501.webp')).toBe(false);

      // Student signatures: admission allowed, faculty/scholarship denied
      expect(await canUserAccessAsset(admissionUser, 'kucet/students/signatures/stu100_sig.png')).toBe(true);
      expect(await canUserAccessAsset(facultyUser, 'kucet/students/signatures/stu100_sig.png')).toBe(false);
      expect(await canUserAccessAsset(scholarshipUser, 'kucet/students/signatures/stu100_sig.png')).toBe(false);

      // Student profile photos: all staff roles allowed for rosters/identification
      expect(await canUserAccessAsset(scholarshipUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
      expect(await canUserAccessAsset(admissionUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
      expect(await canUserAccessAsset(facultyUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
    });

    it('should ALLOW Student to access ONLY their own profile photo and signature', async () => {
      // Own photo & signature
      expect(await canUserAccessAsset(studentUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
      expect(await canUserAccessAsset(studentUser, 'kucet/students/signatures/stu100_sig.png')).toBe(true);

      // Other student's photo
      expect(await canUserAccessAsset(studentUser, 'kucet/students/pfp/other_student_photo.webp')).toBe(false);
    });

    it('selects the student identifier explicitly and denies missing ownership records', async () => {
      db.query.students.findFirst.mockResolvedValueOnce({ id: 100, pfp: 'kucet/students/pfp/stu100_photo.webp' });
      expect(await canUserAccessAsset(studentUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(true);
      expect(db.query.students.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
        columns: { id: true, pfp: true }
      }));

      db.query.students.findFirst.mockResolvedValueOnce(null);
      db.query.studentImages.findFirst.mockResolvedValueOnce(null);
      db.query.studentSignatures.findFirst.mockResolvedValueOnce(null);
      expect(await canUserAccessAsset(studentUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(false);
    });

    it('does not authorize a same-named asset through filename-only matching', async () => {
      db.query.students.findFirst.mockResolvedValueOnce({ id: 100, pfp: 'kucet/students/pfp/another/stu100_photo.webp' });
      db.query.studentImages.findFirst.mockResolvedValueOnce(null);
      db.query.studentSignatures.findFirst.mockResolvedValueOnce(null);
      expect(await canUserAccessAsset(studentUser, 'kucet/students/pfp/stu100_photo.webp')).toBe(false);
    });

    it('should ALLOW Student to access their own draft, profile request proof, and payment screenshots', async () => {
      expect(await canUserAccessAsset(studentUser, 'kucet/admission_drafts/pfp/draft_photo.webp')).toBe(true);
      expect(await canUserAccessAsset(studentUser, 'kucet/requests/proofs/id_proof.pdf')).toBe(true);
      expect(await canUserAccessAsset(studentUser, 'kucet/certificates/payments/pay_screenshot_501.webp')).toBe(true);

      // Unowned payment screenshot
      expect(await canUserAccessAsset(studentUser, 'kucet/certificates/payments/pay_screenshot_999.webp')).toBe(false);
    });
  });
});
