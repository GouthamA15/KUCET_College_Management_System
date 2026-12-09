import { db } from '@/db';
import {
  students,
  studentImages,
  studentSignatures,
  studentAdmissionDrafts,
  studentProfileRequests,
  studentRequests,
  studentRequestImages,
  staffAccounts,
  staffAcademicAffiliations,
  academicDepartments,
  principal,
  bugReports,
  internshipDocuments
} from '@/db/schema';
import { eq, or, inArray, and } from 'drizzle-orm';
import { STATIC_ASSETS } from '@/lib/assets';
import { getBranchFromRoll } from '@/lib/rollNumber';
import logger from '@/lib/logger';

// Sensitive asset path prefixes and their required authorization categories
export const ASSET_CATEGORIES = {
  STUDENT_PFP: 'students/pfp',
  STUDENT_SIG: 'students/signatures',
  STUDENT_DOCS: 'students/',
  STAFF_PFP: 'staff/pfp',
  STAFF_SIG: 'staff/signatures',
  STAFF_DOCS: 'staff/',
  ADMISSION_DRAFTS: 'admission_drafts/',
  CERTIFICATE_PAYMENTS: 'certificates/payments',
  REQUEST_PAYMENTS: 'requests/payment_screenshots',
  REQUEST_PROOFS: 'requests/proofs',
  REQUEST_PFP: 'requests/pfp',
  REQUEST_SIG: 'requests/signatures',
  INTERNSHIPS: 'internships/',
  BUG_REPORTS: 'bug_reports/',
  BACKUPS: 'backups/',
  INSTITUTION: 'institution/',
  PRINCIPAL: 'principal/',
};

function hasControlChar(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function hasUnsafePathSequence(rawValue) {
  if (!rawValue || typeof rawValue !== 'string') return true;
  let current = rawValue.trim();
  if (!current) return true;

  // Reject null bytes and control characters immediately
  if (hasControlChar(current)) return true;

  // Iteratively decode URI encoding to expose nested traversal/encoding tricks (%252e%252e, %2e%2e, %5c)
  try {
    let decoded = decodeURIComponent(current);
    let iterations = 0;
    while (decoded !== current && iterations < 10) {
      current = decoded;
      decoded = decodeURIComponent(current);
      iterations++;
    }
    if (decoded !== current) return true; // Excessive nested encoding
  } catch {
    return true; // Malformed URI sequence
  }

  if (hasControlChar(current) || current.includes('\\')) return true;
  const withoutOrigin = current.split('?')[0].split('#')[0].replace(/^https?:\/\/[^/]+/i, '');
  if (withoutOrigin.includes('..')) return true;
  if (/^\/\/+/.test(withoutOrigin) || withoutOrigin.includes('//')) return true;

  return false;
}

/**
 * Normalizes an asset path into a clean relative storage key.
 * Removes leading slashes, domain, '/api/assets/view/', '/uploads/', and 'kucet/' namespace prefixes.
 * Protects against URL-encoded path traversal attacks (%2e%2e, %2f, %5c, %00).
 */
export function normalizeAssetPath(assetPath) {
  if (!assetPath || typeof assetPath !== 'string') return '';
  let clean = assetPath.trim();

  // Strip query strings and hash fragments
  clean = clean.split('?')[0].split('#')[0];

  // Decode URI components iteratively to defeat double/nested encoding (%252e%252e)
  try {
    let decoded = decodeURIComponent(clean);
    let iterations = 0;
    while (decoded !== clean && iterations < 10) {
      clean = decoded;
      decoded = decodeURIComponent(clean);
      iterations++;
    }
    if (decoded !== clean) return '';
  } catch {
    // If malformed URI, reject by returning empty string
    return '';
  }

  // Reject null bytes, control chars, backslashes, or traversal segments
  if (hasControlChar(clean) || clean.includes('\\') || clean.includes('..')) {
    return '';
  }

  if (clean.includes('/api/assets/view/')) {
    clean = clean.split('/api/assets/view/')[1];
  }
  if (clean.includes('/uploads/')) {
    clean = clean.split('/uploads/')[1];
  }
  clean = clean.replace(/^https?:\/\/[^/]+/, '');
  clean = clean.replace(/^\/+/, '');
  clean = clean.replace(/^v\d+\//, '');
  clean = clean.replace(/^kucet\//, '');
  clean = clean.replace(/^\/+/, '');

  // Collapse multiple consecutive slashes
  clean = clean.replace(/\/+/g, '/');

  if (!clean || clean.includes('..')) {
    return '';
  }

  return clean;
}

/**
 * Determines whether a given path corresponds to a static public asset
 * (e.g. institutional logos, default avatars, favicons, campus photos in /public/assets).
 * Rejects any path containing traversal sequences or encoded tricks.
 */
export function isStaticPublicAsset(rawPath) {
  if (hasUnsafePathSequence(rawPath)) return false;

  const clean = rawPath.trim().split('?')[0].split('#')[0].replace(/^kucet\//, '');
  const normalized = clean.startsWith('/') ? clean : `/${clean}`;

  // Check STATIC_ASSETS set
  if (STATIC_ASSETS.has(normalized)) {
    return true;
  }

  // Check public folder assets pattern strictly without traversal
  if (normalized.startsWith('/assets/')) {
    const segments = normalized.split('/').filter(Boolean);
    if (segments.some(seg => seg === '.' || seg === '..')) return false;
    const filename = segments[segments.length - 1];
    const publicStaticFiles = [
      'ku-logo.png', 'ku-college-logo.png', 'Naac_A+.png',
      'kakatiya-kala-thoranam.png', 'rudramadevi_statue.jpg',
      'college-campus.jpg', 'default-avatar.svg', 'Picture1.png',
      'icon-192x192.png', 'icon-512x512.png', 'kucet-logo.png',
      'ku-college-seal.png',
      'favicon.ico', 'manifest.json'
    ];
    if (segments.length === 2 && publicStaticFiles.includes(filename)) return true;
    if ((segments[1] === 'DevPics' || segments[1] === 'Payment QR') && segments.length === 3) {
      return true;
    }
  }

  return false;
}

/**
 * Validates that an authenticated user is currently active in the database.
 */
export async function isUserActive(user) {
  if (!user) return false;

  try {
    const role = String(user.role || '').toLowerCase();

    if (['admin', 'super_admin'].includes(role)) {
      const adminRecord = await db.query.principal.findFirst({
        where: eq(principal.id, user.id || 1),
        columns: { id: true }
      });
      return !!adminRecord;
    }

    if (['principal', 'hod', 'faculty', 'admission', 'finance', 'scholarship', 'staff'].includes(role) || user.is_hod || user.is_principal || user.staffId) {
      const staffId = user.id || user.staffId;
      if (!staffId && !user.email) return false;

      if (role === 'principal' && !user.staffId) {
        const principalRecord = await db.query.principal?.findFirst?.({
          where: eq(principal.id, user.id || 1),
          columns: { id: true }
        });
        if (principalRecord) return true;
      }

      const staffRecord = await db.query.staffAccounts?.findFirst?.({
        where: staffId ? eq(staffAccounts.id, staffId) : eq(staffAccounts.email, user.email),
        columns: { id: true, account_status: true }
      });

      if (!staffRecord) return false;
      return staffRecord.account_status === 'ACTIVE';
    }

    if (role === 'student' || user.student_id || user.roll_no) {
      const studentId = user.student_id || user.id;
      const rollNo = user.roll_no;
      if (!studentId && !rollNo) return false;

      const studentRecord = await db.query.students.findFirst({
        where: studentId ? eq(students.id, studentId) : eq(students.roll_no, rollNo),
        columns: { id: true, student_status: true, academic_status: true }
      });

      if (!studentRecord) return false;
      const isInactiveAttendance = studentRecord.student_status === 'INACTIVE_ATTENDANCE';
      const isDiscontinued = studentRecord.student_status === 'DISCONTINUED';
      const isSuspended = ['SUSPENDED', 'DROPPED'].includes(studentRecord.academic_status);
      return !isInactiveAttendance && !isDiscontinued && !isSuspended;
    }

    return false;
  } catch (err) {
    logger.error({ err, user }, '[ASSET_AUTH_IS_USER_ACTIVE_ERROR]');
    return false;
  }
}

function resolveUserAuthorizedBranches(user) {
  const candidates = [];
  if (Array.isArray(user?.authorized_branches)) candidates.push(...user.authorized_branches);
  if (Array.isArray(user?.hod_branches)) candidates.push(...user.hod_branches);
  if (typeof user?.hod_department_code === 'string') candidates.push(user.hod_department_code);
  if (typeof user?.branch === 'string') candidates.push(user.branch);
  return Array.from(new Set(candidates.map(b => String(b).trim().toUpperCase()).filter(Boolean)));
}

/**
 * Resolves the owning student record for a student/request asset key and enforces department boundaries.
 */
async function canDepartmentScopedUserAccessStudentAsset(cleanPath, allowedBranches) {
  if (!Array.isArray(allowedBranches) || allowedBranches.length === 0) {
    return false;
  }

  const keyVariants = [cleanPath, `kucet/${cleanPath}`];

  try {
    let targetStudentId = null;
    let targetRollNo = null;

    if (cleanPath.startsWith('students/pfp') || cleanPath.includes('students/')) {
      const st = await db.query.students?.findFirst?.({
        where: inArray(students.pfp, keyVariants),
        columns: { id: true, roll_no: true, pfp: true }
      });
      if (st && st.pfp && normalizeAssetPath(st.pfp) === cleanPath) {
        targetStudentId = st.id;
        targetRollNo = st.roll_no;
      }

      if (!targetRollNo && db.query.studentImages?.findFirst) {
        const img = await db.query.studentImages.findFirst({
          where: inArray(studentImages.pfp, keyVariants),
          columns: { student_id: true, pfp: true }
        });
        if (img && img.pfp && normalizeAssetPath(img.pfp) === cleanPath) {
          targetStudentId = img.student_id;
        }
      }
    }

    if (!targetRollNo && (cleanPath.startsWith('students/signatures') || cleanPath.includes('students/signatures'))) {
      const sig = await db.query.studentSignatures?.findFirst?.({
        where: inArray(studentSignatures.signature, keyVariants),
        columns: { student_id: true, signature: true }
      });
      if (sig && sig.signature && normalizeAssetPath(sig.signature) === cleanPath) {
        targetStudentId = sig.student_id;
      }
    }

    if (!targetRollNo && (cleanPath.startsWith('requests/pfp') || cleanPath.startsWith('requests/signatures') || cleanPath.startsWith('requests/proofs'))) {
      const profileReq = await db.query.studentProfileRequests?.findFirst?.({
        where: or(
          inArray(studentProfileRequests.new_pfp, keyVariants),
          inArray(studentProfileRequests.new_signature, keyVariants),
          inArray(studentProfileRequests.proof_url, keyVariants)
        ),
        columns: { student_id: true, new_pfp: true, new_signature: true, proof_url: true }
      });
      if (profileReq) {
        const matched = [profileReq.new_pfp, profileReq.new_signature, profileReq.proof_url]
          .some(v => v && normalizeAssetPath(v) === cleanPath);
        if (matched) {
          targetStudentId = profileReq.student_id;
        }
      }
    }

    if (!targetRollNo && targetStudentId && db.query.students?.findFirst) {
      const owner = await db.query.students.findFirst({
        where: eq(students.id, targetStudentId),
        columns: { id: true, roll_no: true }
      });
      if (owner?.roll_no) {
        targetRollNo = owner.roll_no;
      }
    }

    if (!targetRollNo) {
      return false;
    }

    const studentBranch = getBranchFromRoll(targetRollNo);
    if (!studentBranch) {
      return false;
    }

    return allowedBranches.includes(studentBranch.toUpperCase());
  } catch (err) {
    logger.error({ err: err?.message, cleanPath }, '[ASSET_AUTH_DEPT_SCOPE_ERROR]');
    return false;
  }
}

/**
 * Verifies whether an HOD may access a department colleague's staff signature.
 */
async function canHodAccessStaffSignature(cleanPath, allowedBranches) {
  if (!Array.isArray(allowedBranches) || allowedBranches.length === 0) return false;
  const keyVariants = [cleanPath, `kucet/${cleanPath}`];

  try {
    if (!db?.select) return false;
    const rows = await db
      .select({
        staff_id: staffAccounts.id,
        signature: staffAccounts.signature,
        department_code: academicDepartments.department_code,
      })
      .from(staffAccounts)
      .innerJoin(staffAcademicAffiliations, eq(staffAcademicAffiliations.staff_account_id, staffAccounts.id))
      .innerJoin(academicDepartments, eq(staffAcademicAffiliations.department_id, academicDepartments.id))
      .where(inArray(staffAccounts.signature, keyVariants));

    return rows.some(
      (r) =>
        r.signature &&
        normalizeAssetPath(r.signature) === cleanPath &&
        r.department_code &&
        allowedBranches.includes(String(r.department_code).toUpperCase())
    );
  } catch {
    return false;
  }
}

/**
 * Core Permission & Ownership Verification Engine.
 * Enforces strict Role-Based Least Privilege, Department Boundaries, and Ownership Checks
 * across all 10 KUCET institutional roles:
 *   student, staff, faculty, hod, admission, finance, scholarship, principal, admin, super_admin
 */
export async function canUserAccessAsset(user, rawPath) {
  if (hasUnsafePathSequence(rawPath)) {
    return false;
  }

  // Static public assets are accessible to everyone
  if (isStaticPublicAsset(rawPath)) {
    return true;
  }

  // Sensitive assets require an authenticated user
  if (!user) {
    return false;
  }

  const cleanPath = normalizeAssetPath(rawPath);
  if (!cleanPath || cleanPath.includes('..') || cleanPath.startsWith('/') || cleanPath.startsWith('\\')) {
    return false;
  }

  const rawRole = user.role ? String(user.role).toLowerCase() : null;
  const userRole = rawRole || (user.student_id || user.roll_no ? 'student' : null);
  if (!userRole) return false;

  // 1. ADMIN & SUPER ADMIN ACCESS CONTROL (Full access including backups)
  if (userRole === 'admin' || userRole === 'super_admin') {
    return true;
  }

  // 2. BACKUP ACCESS CONTROL (Strictly Admin / Super Admin ONLY; denied to Principal and all staff/students)
  if (cleanPath.startsWith('backups/') || cleanPath.includes('backups/')) {
    return false;
  }

  // 3. INSTITUTIONAL ROLES: Principal, HOD, Faculty, Admission, Finance, Scholarship, Staff
  const institutionalRoles = ['principal', 'hod', 'faculty', 'admission', 'finance', 'scholarship', 'staff'];
  if (institutionalRoles.includes(userRole) || user.is_principal || user.is_hod || user.staffId) {
    const staffId = user.id || user.staffId;
    const isPrincipal = userRole === 'principal' || Boolean(user.is_principal);
    const isHod = userRole === 'hod' || Boolean(user.is_hod);
    const isFaculty = userRole === 'faculty';
    const isAdmission = userRole === 'admission';
    const isFinance = userRole === 'finance';
    const isScholarship = userRole === 'scholarship';
    const isGenericStaff = userRole === 'staff' && !isPrincipal && !isHod;
    const authorizedBranches = resolveUserAuthorizedBranches(user);

    // a) Backups: strictly admin / super_admin only (already enforced above)
    if (cleanPath.startsWith('backups/') || cleanPath.includes('backups/')) {
      return false;
    }

    // b) Internship documents: strictly Internship Coordinator, Principal, or Admin/Super-Admin only
    if (cleanPath.startsWith('internships/') || cleanPath.includes('internships/')) {
      return Boolean(user.is_internship_coordinator || isPrincipal);
    }

    // c) Institutional branding / official templates
    if (cleanPath.startsWith('institution/') || cleanPath.startsWith('principal/')) {
      return true;
    }

    // d) Staff profile pictures and signatures
    if (cleanPath.startsWith('staff/pfp') || cleanPath.startsWith('staffAccounts/pfp') || cleanPath.startsWith('staffs/pfp')) {
      return true;
    }
    if (cleanPath.startsWith('staff/signatures') || cleanPath.startsWith('staffAccounts/signatures') || cleanPath.startsWith('staffs/signatures')) {
      if (isPrincipal) return true;

      // Owner can always access their own signature
      if (staffId && db?.query?.staffAccounts?.findFirst) {
        try {
          const staffRecord = await db.query.staffAccounts.findFirst({
            where: eq(staffAccounts.id, staffId),
            columns: { id: true, signature: true }
          });
          if (staffRecord?.signature && normalizeAssetPath(staffRecord.signature) === cleanPath) {
            return true;
          }
        } catch {
          return false;
        }
      }

      // HOD may view staff signatures strictly within their authorized department(s)
      if (isHod) {
        return await canHodAccessStaffSignature(cleanPath, authorizedBranches);
      }
      return false;
    }

    // e) Financial Payment Proofs / Screenshots
    // Strictly Principal, Finance, and Scholarship personnel only.
    // Generic Staff, Faculty, HOD, and Admission clerks cannot access unrestricted payment proof paths.
    if (cleanPath.startsWith('certificates/payments') || cleanPath.startsWith('requests/payment_screenshots') || cleanPath.includes('payment')) {
      return isPrincipal || isFinance || isScholarship;
    }

    // f) Admission Drafts (Pending Applicant PII & Documents)
    // Strictly Principal and Admission personnel only.
    if (cleanPath.startsWith('admission_drafts/')) {
      return isPrincipal || isAdmission;
    }

    // g) Student Signatures (High-Sensitivity Biometrics)
    // Principal, Admission, and department-scoped HOD only.
    if (cleanPath.startsWith('students/signatures') || cleanPath.startsWith('requests/signatures')) {
      if (isPrincipal || isAdmission) return true;
      if (isHod) {
        return await canDepartmentScopedUserAccessStudentAsset(cleanPath, authorizedBranches);
      }
      return false;
    }

    // h) Student Profile Photos & Profile Update Proofs
    // - Principal, Admission, and Scholarship have institutional roster scope.
    // - HOD and Faculty are strictly restricted to students within their authorized department(s).
    // - Finance and generic Staff cannot access arbitrary student photos or profile proofs.
    if (cleanPath.startsWith('students/pfp') || cleanPath.startsWith('requests/pfp') || cleanPath.startsWith('requests/proofs') || cleanPath.includes('students/')) {
      if (isPrincipal || isAdmission || isScholarship) return true;
      if (isHod || isFaculty) {
        return await canDepartmentScopedUserAccessStudentAsset(cleanPath, authorizedBranches);
      }
      return false;
    }

    // i) Bug Reports
    if (cleanPath.startsWith('bug_reports/')) {
      if (isPrincipal || isAdmission || isScholarship || isFinance || isHod || isFaculty) return true;
      if (isGenericStaff && (user.email || user.employee_id)) {
        try {
          const bugs = await db.query.bugReports?.findMany?.({
            where: user.email ? eq(bugReports.submitted_by, user.email) : undefined,
            columns: { screenshot_url: true }
          });
          return (bugs || []).some(b => b.screenshot_url && normalizeAssetPath(b.screenshot_url) === cleanPath);
        } catch {
          return false;
        }
      }
      return false;
    }

    // Default: fail-closed for unrecognized asset categories
    return false;
  }

  // 4. STUDENT OWNERSHIP ACCESS CONTROL
  if (userRole === 'student' || user.student_id || user.roll_no) {
    const studentId = user.student_id || user.id;
    const rollNo = user.roll_no;
    const email = user.email;

    // Students may never access staff directories, signatures, or docs via storage endpoints
    if (cleanPath.startsWith('staffAccounts/') || cleanPath.startsWith('staff/') || cleanPath.startsWith('staffs/')) {
      return false;
    }

    // Institutional non-private branding assets accessible for document rendering
    if (cleanPath.startsWith('institution/') || cleanPath.startsWith('principal/')) {
      return true;
    }

    try {
      // a) Student Profile Photo & Signature check (strict exact normalized key match)
      if (cleanPath.startsWith('students/pfp') || cleanPath.startsWith('students/signatures') || cleanPath.includes('students/')) {
        if (studentId) {
          const studentRecord = await db.query.students.findFirst({
            where: eq(students.id, studentId),
            columns: { id: true, pfp: true }
          });
          if (studentRecord && Number(studentRecord.id) === Number(studentId) && studentRecord.pfp) {
            if (normalizeAssetPath(studentRecord.pfp) === cleanPath) return true;
          }

          const imgRecord = await db.query.studentImages.findFirst({
            where: eq(studentImages.student_id, studentId),
            columns: { student_id: true, pfp: true }
          });
          if (imgRecord && imgRecord.pfp && Number(imgRecord.student_id) === Number(studentId)) {
            if (normalizeAssetPath(imgRecord.pfp) === cleanPath) return true;
          }

          const sigRecord = await db.query.studentSignatures.findFirst({
            where: eq(studentSignatures.student_id, studentId),
            columns: { student_id: true, signature: true }
          });
          if (sigRecord && sigRecord.signature && Number(sigRecord.student_id) === Number(studentId)) {
            if (normalizeAssetPath(sigRecord.signature) === cleanPath) return true;
          }
        }
      }

      // b) Admission Draft Photos & Signatures check (strict exact match)
      if (cleanPath.startsWith('admission_drafts/')) {
        const draftConditions = [];
        if (email) draftConditions.push(eq(studentAdmissionDrafts.email, email));
        if (rollNo) draftConditions.push(eq(studentAdmissionDrafts.roll_no, rollNo));

        if (draftConditions.length > 0) {
          const draftRecords = await db.query.studentAdmissionDrafts.findMany({
            where: or(...draftConditions),
            columns: { pfp: true, signature: true }
          });

          for (const draft of draftRecords) {
            if (draft.pfp && normalizeAssetPath(draft.pfp) === cleanPath) return true;
            if (draft.signature && normalizeAssetPath(draft.signature) === cleanPath) return true;
          }
        }
      }

      // c) Profile Change Requests & Proofs check (strict exact match)
      if (cleanPath.startsWith('requests/pfp') || cleanPath.startsWith('requests/signatures') || cleanPath.startsWith('requests/proofs')) {
        if (studentId) {
          const profileReqs = await db.query.studentProfileRequests.findMany({
            where: eq(studentProfileRequests.student_id, studentId),
            columns: { new_pfp: true, new_signature: true, proof_url: true }
          });

          for (const req of profileReqs) {
            if (req.new_pfp && normalizeAssetPath(req.new_pfp) === cleanPath) return true;
            if (req.new_signature && normalizeAssetPath(req.new_signature) === cleanPath) return true;
            if (req.proof_url && normalizeAssetPath(req.proof_url) === cleanPath) return true;
          }
        }
      }

      // d) Certificate Request Payment Screenshots check (strict exact match)
      if (cleanPath.startsWith('certificates/payments') || cleanPath.startsWith('requests/payment_screenshots') || cleanPath.includes('payment')) {
        if (studentId) {
          const studentReqs = await db.query.studentRequests.findMany({
            where: eq(studentRequests.student_id, studentId),
            columns: { request_id: true }
          });

          if (studentReqs.length > 0) {
            const reqIds = studentReqs.map(r => r.request_id);
            const reqImages = await db.query.studentRequestImages.findMany({
              where: inArray(studentRequestImages.request_id, reqIds),
              columns: { payment_screenshot: true }
            });

            for (const img of reqImages) {
              if (img.payment_screenshot && normalizeAssetPath(img.payment_screenshot) === cleanPath) {
                return true;
              }
            }
          }
        }
      }

      // e) Bug Reports check (strict exact match)
      if (cleanPath.startsWith('bug_reports/')) {
        const bugConditions = [];
        if (rollNo) bugConditions.push(eq(bugReports.submitted_by, rollNo));
        if (email) bugConditions.push(eq(bugReports.submitted_by, email));

        if (bugConditions.length > 0) {
          const bugs = await db.query.bugReports.findMany({
            where: or(...bugConditions),
            columns: { screenshot_url: true }
          });

          for (const bug of bugs) {
            if (bug.screenshot_url && normalizeAssetPath(bug.screenshot_url) === cleanPath) {
              return true;
            }
          }
        }
      }

      // f) Internship Documents ownership check
      if (cleanPath.startsWith('internships/') || cleanPath.includes('internships/')) {
        if (studentId) {
          const docRecord = await db.query.internshipDocuments.findFirst({
            where: and(
              eq(internshipDocuments.student_id, studentId),
              or(
                eq(internshipDocuments.storage_key, cleanPath),
                eq(internshipDocuments.storage_key, `kucet/${cleanPath}`)
              )
            ),
            columns: { id: true }
          });
          if (docRecord) return true;
        }
      }
    } catch (err) {
      logger.error({ err, studentId, cleanPath }, '[ASSET_AUTH_STUDENT_OWNERSHIP_ERROR]');
      return false;
    }
  }

  // Default DENIED for un-owned or unrecognized paths
  return false;
}
