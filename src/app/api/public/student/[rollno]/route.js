import { NextResponse } from 'next/server';
import { db } from '@/db';
import { 
  students as studentsTable 
} from '@/db/schema';
import { eq, and, ne } from 'drizzle-orm';
import { 
  validateRollNo, 
  canonicalizeRollNo, 
  getBranchFromRoll, 
  getBatchFromRoll, 
  getEntryYearFromRoll 
} from '@/lib/rollNumber';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import logger from '@/lib/logger';

const BRANCH_FULL_NAMES = {
  CSE: 'Computer Science & Engineering',
  CSD: 'Computer Science & Data Science',
  ECE: 'Electronics & Communication Engineering',
  EEE: 'Electrical & Electronics Engineering',
  CIVIL: 'Civil Engineering',
  IT: 'Information Technology',
  MECH: 'Mechanical Engineering',
};

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
};

export async function GET(request, context) {
  // 1. Anti-Enumeration & Distributed/Tiered Rate Limiting (15 req / minute per IP+UA)
  try {
    const rateLimitKey = getTieredKey(request, 'public-student-verify');
    const { success } = await checkRateLimit(rateLimitKey, 15, 60);
    if (!success) {
      return NextResponse.json(
        { error: 'Too many verification attempts. Please retry later.' },
        { status: 429, headers: { ...NO_CACHE_HEADERS, 'Retry-After': '60' } }
      );
    }
  } catch (rateErr) {
    logger.warn({ rateErr: rateErr?.message }, '[PUBLIC_VERIFY_RATELIMIT_WARN]');
  }

  const { rollno } = (await context?.params) || {};
  if (!rollno || typeof rollno !== 'string') {
    return NextResponse.json(
      { error: 'Valid roll number is required' },
      { status: 400, headers: NO_CACHE_HEADERS }
    );
  }

  const cleanRoll = canonicalizeRollNo(rollno.trim());
  const validation = validateRollNo(cleanRoll);
  if (!validation.isValid) {
    return NextResponse.json(
      { error: 'Invalid institutional roll number format' },
      { status: 400, headers: NO_CACHE_HEADERS }
    );
  }

  try {
    // Authoritative lookup strictly from students table
    const rows = await db
      .select({
        id: studentsTable.id,
        roll_no: studentsTable.roll_no,
        name: studentsTable.name,
        student_status: studentsTable.student_status,
        academic_status: studentsTable.academic_status,
      })
      .from(studentsTable)
      .where(
        and(
          eq(studentsTable.roll_no, cleanRoll),
          eq(studentsTable.student_status, 'ACTIVE'),
          ne(studentsTable.academic_status, 'DROPPED')
        )
      )
      .limit(1);

    if (rows.length === 0) {
      return NextResponse.json(
        { error: 'Student record not found or not currently active' },
        { status: 404, headers: NO_CACHE_HEADERS }
      );
    }

    const st = rows[0];
    const branch = validation.branch || getBranchFromRoll(cleanRoll) || '';
    const branchFullName = BRANCH_FULL_NAMES[branch] || branch;
    const academicYear = getBatchFromRoll(cleanRoll) || '';
    const admissionYear = getEntryYearFromRoll(cleanRoll) || '';

    // ZERO-TRUST MINIMAL DISCLOSURE PAYLOAD:
    // PII Minimization: Father name, student phone numbers, email addresses,
    // home addresses, Aadhaar, and APAAR IDs are NEVER exposed publicly.
    // Name is retained solely for official ID-card QR physical cross-reference.
    const publicProfile = {
      hallTicketNumber: st.roll_no,
      rollNo: st.roll_no,
      studentName: (st.name || '').toUpperCase().trim(),
      course: `B.Tech (${branch})`,
      branch: branch,
      branchFullName: branchFullName,
      academicYear: academicYear,
      admissionYear: admissionYear,
      validUpto: academicYear,
      collegeName: 'KU COLLEGE OF ENGINEERING & TECHNOLOGY',
      collegeAddress: 'Kakatiya University Campus, Vidyaranyapuri, Warangal 506 009',
      verificationStatus: 'VERIFIED INSTITUTIONAL STUDENT',
      institutionalAuthority: 'Kakatiya University College of Engineering & Technology',
    };

    return NextResponse.json(
      {
        success: true,
        data: publicProfile,
      },
      {
        status: 200,
        headers: NO_CACHE_HEADERS,
      }
    );
  } catch (error) {
    logger.error({ roll: cleanRoll, err: error.message }, 'Failed to resolve public student identification');
    return NextResponse.json(
      { error: 'Internal Server Error while verifying institutional record' },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
