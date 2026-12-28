import logger from '@/lib/logger';
import { db } from '@/db';
import { students, refreshTokens } from '@/db/schema';
import { eq, and, isNull } from 'drizzle-orm';
import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';
import { checkRateLimit, getTieredKey } from '@/lib/rate-limit';
import { validatePasswordStrength } from '@/services/identity/PasswordResetService';
import bcrypt from 'bcrypt';

// GET: Check if password is set
export async function GET(req) {
  try {
    const user = await getAuthUser('student');
    if (!user) {
      return apiError('Unauthorized', 401);
    }

    const { searchParams } = new URL(req.url);
    const rollno = searchParams.get('rollno');

    if (user.roll_no !== rollno) {
        return apiError('Forbidden', 403);
    }

    if (!rollno) return apiError('Roll number required', 400);

    const student = await db.query.students.findFirst({
      columns: { password_hash: true, is_email_verified: true },
      where: eq(students.roll_no, rollno)
    });

    if (!student) return apiError('Student not found', 404);

    const isPasswordSet = !!student.password_hash;
    const isEmailVerified = !!student.is_email_verified;

    return apiResponse({ isPasswordSet, isEmailVerified });
  } catch (err) {
    logger.error(err);
    return apiError('Server error', 500);
  }
}

// POST: Set new password
export async function POST(req) {
  try {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0] || 'anonymous';
    const rateCheck = await checkRateLimit(getTieredKey(req, 'set_pwd_student'), 10, 900, { failClosed: true });
    if (!rateCheck.success) {
      return apiError('Too many password update attempts. Please try again later.', 429);
    }

    const user = await getAuthUser('student');
    if (!user) {
      return apiError('Unauthorized', 401);
    }

    const body = await req.json();
    const { rollno, password, currentPassword } = body;

    if (user.roll_no !== rollno) {
        return apiError('Forbidden', 403);
    }

    if (!rollno || !password) {
      return apiError('Missing details', 400);
    }

    const strengthError = validatePasswordStrength(password);
    if (strengthError) {
      return apiError(strengthError, 400);
    }

    // Check if student already has a password
    const student = await db.query.students.findFirst({
      where: eq(students.roll_no, rollno),
      columns: { id: true, password_hash: true, is_email_verified: true, student_status: true, academic_status: true }
    });

    if (!student) return apiError('Student not found', 404);

    if (student.student_status === 'DISCONTINUED' || student.student_status === 'INACTIVE_ATTENDANCE') {
      return apiError('Your student account is currently restricted. Please contact administration.', 403);
    }
    if (['SUSPENDED', 'DROPPED'].includes(student.academic_status)) {
      return apiError(`Your student account is currently ${student.academic_status.toLowerCase()}. Access is restricted.`, 403);
    }

    let eventType = 'PASSWORD_CREATED';

    if (student.password_hash) {
      if (!currentPassword) {
        return apiError('Current password is required to change your password.', 400);
      }

      const match = await bcrypt.compare(currentPassword, student.password_hash);
      if (!match) {
        return apiError('Current password is incorrect.', 400);
      }

      if (currentPassword === password) {
        return apiError('New password must be different from the current password.', 400);
      }
      
      eventType = 'PASSWORD_CHANGED';
    } else {
      // First-time permanent password creation requires verified email
      if (!student.is_email_verified) {
        return apiError('Email verification is required before setting a permanent password.', 403, {
          code: 'EMAIL_VERIFICATION_REQUIRED',
          title: 'Email Verification Required',
          message: 'You must verify your institutional email address before setting a permanent password.'
        });
      }
    }

    // ─── FIX #10: bcrypt cost raised from 10 → 12 ───
    const saltRounds = 12;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    const now = new Date();
    const updateCondition = eventType === 'PASSWORD_CREATED'
      ? and(eq(students.roll_no, rollno), isNull(students.password_hash))
      : eq(students.roll_no, rollno);

    const updateRes = await db.update(students)
      .set({ 
        password_hash: hashedPassword, 
        password_changed_at: now
      })
      .where(updateCondition);

    const affectedRows = Array.isArray(updateRes) ? updateRes[0]?.affectedRows : updateRes?.affectedRows;
    if (eventType === 'PASSWORD_CREATED' && affectedRows === 0) {
      return apiError('Password has already been set. Please provide your current password to change it.', 409);
    }

    // Revoke pre-onboarding / older refresh tokens so only the newly issued session remains valid
    try {
      await db.update(refreshTokens)
        .set({ revoked_at: now })
        .where(and(
          eq(refreshTokens.user_id, rollno),
          eq(refreshTokens.user_type, 'student'),
          isNull(refreshTokens.revoked_at)
        ));
    } catch (revokeErr) {
      logger.warn({ err: revokeErr?.message }, '[SET_PASSWORD] Refresh token revocation skipped');
    }

    // Log Security Event
    const SecurityService = (await import('@/services/SecurityService')).default;
    await SecurityService.logSecurityEvent({
      userType: 'STUDENT',
      userId: student.id,
      eventType: eventType,
      ipAddress: ip
    });

    const updatedStudent = await db.query.students.findFirst({
      where: eq(students.roll_no, rollno)
    });

    const response = apiResponse({ success: true, message: `Password ${eventType === 'PASSWORD_CREATED' ? 'set' : 'changed'} successfully` });
    const { issueStudentAuthCookie } = await import('@/lib/auth-utils');
    await issueStudentAuthCookie(response, updatedStudent);

    return response;
  } catch (err) {
    logger.error('Password set error:', err);
    return apiError('Server error', 500);
  }
}
