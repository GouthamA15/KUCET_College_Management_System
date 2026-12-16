import crypto from 'crypto';

export const STUDENT_LIFECYCLE_STATES = {
  INITIAL_CREDENTIAL_PENDING: 'INITIAL_CREDENTIAL_PENDING',
  EMAIL_VERIFICATION_PENDING: 'EMAIL_VERIFICATION_PENDING',
  PASSWORD_SETUP_PENDING: 'PASSWORD_SETUP_PENDING',
  ACTIVE: 'ACTIVE',
  RECOVERY_REQUIRED: 'RECOVERY_REQUIRED',
};

const RESTRICTED_STUDENT_STATUSES = new Set(['DISCONTINUED', 'INACTIVE_ATTENDANCE']);
const RESTRICTED_ACADEMIC_STATUSES = new Set(['SUSPENDED', 'DROPPED']);

/**
 * Deterministically resolves a student's onboarding and account lifecycle state
 * from authoritative database fields without introducing conflicting state columns.
 */
export function resolveStudentLifecycleState(student) {
  if (!student || typeof student !== 'object') {
    return STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED;
  }

  if (
    RESTRICTED_STUDENT_STATUSES.has(student.student_status) ||
    RESTRICTED_ACADEMIC_STATUSES.has(student.academic_status)
  ) {
    return STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED;
  }

  const isEmailVerified = student.is_email_verified === true || student.is_email_verified === 1;
  const hasPassword = Boolean(student.password_hash);
  const hasEmail = Boolean(student.email && String(student.email).trim());

  if (!isEmailVerified && hasPassword) {
    return STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED;
  }

  if (isEmailVerified && !hasEmail) {
    return STUDENT_LIFECYCLE_STATES.RECOVERY_REQUIRED;
  }

  if (isEmailVerified && hasPassword) {
    return STUDENT_LIFECYCLE_STATES.ACTIVE;
  }

  if (isEmailVerified && !hasPassword) {
    return STUDENT_LIFECYCLE_STATES.PASSWORD_SETUP_PENDING;
  }

  if (hasEmail) {
    return STUDENT_LIFECYCLE_STATES.EMAIL_VERIFICATION_PENDING;
  }

  return STUDENT_LIFECYCLE_STATES.INITIAL_CREDENTIAL_PENDING;
}

export function isStudentOnboardingComplete(student) {
  return resolveStudentLifecycleState(student) === STUDENT_LIFECYCLE_STATES.ACTIVE;
}

/**
 * Normalizes student email input consistently across OTP issuance and verification.
 */
export function normalizeStudentEmail(rawEmail) {
  return String(rawEmail || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9@.\-_]/g, '');
}

/**
 * Cryptographically binds a 6-digit email verification OTP to the exact normalized email
 * address so an OTP sent to one address cannot be used to verify a different address.
 */
export function hashStudentEmailOtp(otp, email) {
  const normalizedEmail = normalizeStudentEmail(email);
  return crypto
    .createHash('sha256')
    .update(`${String(otp || '').trim()}:${normalizedEmail}`)
    .digest('hex');
}
