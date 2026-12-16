import logger from '@/lib/logger';
import { db } from '@/db';
import { students, otpCodes } from '@/db/schema';
import { eq, and, ne } from 'drizzle-orm';
import { apiError, apiResponse, getAuthUser } from '@/lib/api-utils';
import { checkRateLimit } from '@/lib/rate-limit';
import crypto from 'crypto';
import { normalizeStudentEmail, hashStudentEmailOtp } from '@/lib/student-lifecycle';

export async function POST(req) {
  try {
    const user = await getAuthUser('student');
    if (!user) return apiError('Unauthorized', 401);

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0] || 'anonymous';
    const rateCheck = await checkRateLimit(`otp_verify_${user.roll_no}`, 8, 900, { failClosed: true }); // 8 attempts per 15 min
    
    if (!rateCheck.success) {
      return apiError('Too many verification attempts. Please try again in 15 minutes.', 429);
    }
    
    try {
      const body = await req.json();
      const otp = body?.otp ? String(body.otp).trim() : '';
      const email = normalizeStudentEmail(body?.email);
      const rollno = user.roll_no;
      if (!rollno || !otp || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return apiError('Missing roll number, OTP, or email', 400);
      }

      const existingEmailRows = await db.select?.({ roll_no: students.roll_no })
        ?.from(students)
        ?.where(and(
          eq(students.email, email),
          ne(students.roll_no, rollno)
        ))
        ?.limit(1);

      if (Array.isArray(existingEmailRows) && existingEmailRows.length > 0) {
        return apiError('Please check your details and try again.', 409);
      }

      const otpData = await db.query.otpCodes.findFirst({
        // Fetch by identifier only; compare hash in application layer to avoid DB-level timing oracle
        where: eq(otpCodes.identifier, rollno)
      });

      if (!otpData) {
        return apiError('Invalid or expired OTP.', 400);
      }

      const now = new Date();

      if (now > new Date(otpData.expires_at)) {
        await db.delete(otpCodes).where(eq(otpCodes.id, otpData.id));
        return apiError('OTP has expired. Please request a new one.', 400);
      }

      // Compare SHA-256(otp:normalizedEmail) vs stored hash using timingSafeEqual
      const submittedHashHex = hashStudentEmailOtp(otp, email);
      const submittedHash = Buffer.from(submittedHashHex, 'hex');
      const storedHash   = Buffer.from(otpData.otp_code, 'hex');
      const otpValid = submittedHash.length === storedHash.length &&
                       crypto.timingSafeEqual(submittedHash, storedHash);

      if (!otpValid) {
        return apiError('Invalid or expired OTP.', 400);
      }

      // Atomically consume the OTP before updating student email to prevent concurrent reuse
      const deleteResult = await db.delete(otpCodes).where(and(
        eq(otpCodes.id, otpData.id),
        eq(otpCodes.otp_code, otpData.otp_code)
      ));
      const deletedRows = Array.isArray(deleteResult) ? deleteResult[0]?.affectedRows : deleteResult?.affectedRows;
      if (deletedRows === 0) {
        return apiError('Invalid or expired OTP.', 400);
      }
      
      await db.update(students)
        .set({ 
          email: email, 
          is_email_verified: true, 
          email_verified_at: now 
        })
        .where(eq(students.roll_no, rollno));

      const updatedStudent = await db.query.students.findFirst({
        where: eq(students.roll_no, rollno)
      });

      if (updatedStudent) {
        // Log Security Event
        const SecurityService = (await import('@/services/SecurityService')).default;
        await SecurityService.logSecurityEvent({
          userType: 'STUDENT',
          userId: updatedStudent.id,
          eventType: 'EMAIL_VERIFIED',
          ipAddress: ip,
          details: { email }
        });
      }

      const response = apiResponse({ message: 'Email address verified and updated successfully!' });
      const { issueStudentAuthCookie } = await import('@/lib/auth-utils');
      await issueStudentAuthCookie(response, updatedStudent);

      return response;

    } catch (error) {
      logger.error('Verify OTP Error:', error);
      return apiError('An internal server error occurred.', 500);
    }
  } catch (outerError) {
    logger.error('[CRITICAL] Verify OTP Rate Limit/Auth Error:', outerError);
    return apiError('Internal Server Error', 500);
  }
}
