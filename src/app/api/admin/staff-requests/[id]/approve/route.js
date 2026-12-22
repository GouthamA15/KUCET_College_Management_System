import { db } from '@/db';
import {
  staffRegistrationRequests,
  staffAccounts,
  staffAccountRoles,
  staffRoles,
  staffAcademicAffiliations,
  staffOnboardingEmailJobs,
  auditLogs,
} from '@/db/schema';
import { eq } from 'drizzle-orm';
import { wrapHandler, apiError } from '@/lib/api-utils';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import {
  generateInitialPassword,
  encryptTemporaryPassword,
  StaffOnboardingDeliveryService,
  MAX_DELIVERY_ATTEMPTS,
} from '@/services/identity/StaffOnboardingDeliveryService';
import logger from '@/lib/logger';

const SALT_ROUNDS = 12;

export const POST = wrapHandler({
  auth: 'admin',
  handler: async (req, { user, context }) => {
    const params = await context?.params;
    let requestId = parseInt(params?.id, 10);
    if (isNaN(requestId)) {
      const pathname = req.nextUrl?.pathname || new URL(req.url, 'http://localhost').pathname;
      const segments = pathname.split('/').filter(Boolean);
      const approveIdx = segments.indexOf('approve');
      if (approveIdx > 0) {
        requestId = parseInt(segments[approveIdx - 1], 10);
      }
    }

    if (isNaN(requestId) || requestId <= 0) {
      return apiError('Invalid request ID', 400);
    }

    const adminId = user?.id || user?.adminId;
    const ipAddress = context?.ip || '127.0.0.1';

    // Generate cryptographically secure initial password & hash BEFORE DB transaction
    // so the transaction stays short and holds locks minimally.
    const initialPassword = generateInitialPassword();
    const passwordHash = await bcrypt.hash(initialPassword, SALT_ROUNDS);
    const encryptedPassword = encryptTemporaryPassword(initialPassword);

    const result = await db.transaction(async (tx) => {
      // 1. Lock/read registration request
      const [request] = await tx
        .select()
        .from(staffRegistrationRequests)
        .where(eq(staffRegistrationRequests.id, requestId))
        .for('update');

      if (!request) {
        throw Object.assign(new Error('Registration request not found'), { statusCode: 404 });
      }

      // 2. Verify status and email verification
      if (request.status !== 'PENDING') {
        throw Object.assign(
          new Error(`Request has already been processed (Current status: ${request.status})`),
          { statusCode: 409 }
        );
      }

      if (!request.email_verified_at) {
        throw Object.assign(new Error('Cannot approve: Email has not been verified'), { statusCode: 400 });
      }

      // 3. Guard against duplicate staff account
      const [existingStaff] = await tx
        .select({ id: staffAccounts.id })
        .from(staffAccounts)
        .where(eq(staffAccounts.email, request.email))
        .limit(1);

      if (existingStaff) {
        throw Object.assign(new Error('A staff account already exists for this email.'), { statusCode: 409 });
      }

      // 4. Generate unique employee ID
      const employeeId = `KU-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${Date.now().toString().slice(-4)}`;

      // 5. Create staff_accounts row as PENDING_ACTIVATION (becomes ACTIVE only after email succeeds)
      const [insertAccountRes] = await tx.insert(staffAccounts).values({
        name: request.name,
        email: request.email,
        employee_id: employeeId,
        password_hash: passwordHash,
        staff_category: request.staff_category,
        designation: request.designation,
        address: request.address,
        mobile_hash: request.mobile_hash,
        pfp: request.pfp,
        signature: request.signature,
        account_status: 'PENDING_ACTIVATION',
      });

      const newAccountId = insertAccountRes.insertId;

      // 6. Assign role
      const roleToAssign = request.requested_role;
      const [roleRecord] = await tx
        .select()
        .from(staffRoles)
        .where(eq(staffRoles.role_code, roleToAssign));

      if (!roleRecord) {
        throw Object.assign(
          new Error(`Requested role '${roleToAssign}' does not exist in the system.`),
          { statusCode: 400 }
        );
      }

      await tx.insert(staffAccountRoles).values({
        staff_account_id: newAccountId,
        role_id: roleRecord.id,
        assigned_by: adminId,
      });

      // 7. If FACULTY: create staff_academic_affiliations rows
      if (request.staff_category === 'FACULTY' && request.academic_affiliations) {
        let affiliations;
        try {
          affiliations = typeof request.academic_affiliations === 'string'
            ? JSON.parse(request.academic_affiliations)
            : request.academic_affiliations;
        } catch {
          throw Object.assign(new Error('Invalid academic affiliations JSON format'), { statusCode: 400 });
        }

        const { academicDepartments, academicPrograms } = await import('@/db/schema');

        for (const affil of affiliations) {
          if (!affil.department_code) continue;

          let [dept] = await tx
            .select({ id: academicDepartments.id })
            .from(academicDepartments)
            .where(eq(academicDepartments.department_code, affil.department_code));

          if (!dept) {
            const [dRes] = await tx.insert(academicDepartments).values({
              department_code: affil.department_code,
              department_name: affil.department_code,
              is_active: true,
            });
            dept = { id: dRes.insertId };
          }

          if (affil.program_codes && affil.program_codes.length > 0) {
            for (const pCode of affil.program_codes) {
              let [prog] = await tx
                .select({ id: academicPrograms.id })
                .from(academicPrograms)
                .where(eq(academicPrograms.program_code, pCode));

              if (!prog) {
                const [pRes] = await tx.insert(academicPrograms).values({
                  department_id: dept.id,
                  program_code: pCode,
                  program_name: pCode,
                  is_active: true,
                });
                prog = { id: pRes.insertId };
              }

              await tx.insert(staffAcademicAffiliations).values({
                staff_account_id: newAccountId,
                department_id: dept.id,
                program_id: prog.id,
              });
            }
          } else {
            await tx.insert(staffAcademicAffiliations).values({
              staff_account_id: newAccountId,
              department_id: dept.id,
              program_id: null,
            });
          }
        }
      }

      // 8. Mark registration request APPROVED
      await tx.update(staffRegistrationRequests)
        .set({
          status: 'APPROVED',
          processed_at: new Date(),
          processed_by_admin_id: adminId,
        })
        .where(eq(staffRegistrationRequests.id, requestId));

      // 9. Enqueue encrypted initial-password email delivery job
      const [jobInsert] = await tx.insert(staffOnboardingEmailJobs).values({
        registration_request_id: requestId,
        staff_account_id: newAccountId,
        job_type: 'APPROVAL_CREDENTIALS',
        recipient_email: request.email,
        recipient_name: request.name,
        employee_id: employeeId,
        assigned_role: roleToAssign,
        encrypted_password: encryptedPassword,
        status: 'PENDING',
        attempt_count: 0,
        max_attempts: MAX_DELIVERY_ATTEMPTS,
      });

      const jobId = jobInsert.insertId;

      // 10. Create audit logs (NEVER include password or encrypted payload)
      await tx.insert(auditLogs).values({
        user_id: adminId,
        user_type: 'admin',
        action: 'STAFF_REGISTRATION_APPROVED',
        target_type: 'staff_registration_requests',
        target_id: String(requestId),
        payload_after: {
          new_staff_id: newAccountId,
          employee_id: employeeId,
          role: roleToAssign,
          email_job_id: jobId,
        },
        ip_address: ipAddress,
      });

      await tx.insert(auditLogs).values({
        user_id: adminId,
        user_type: 'admin',
        action: 'STAFF_ACCOUNT_CREATED',
        target_type: 'staff_accounts',
        target_id: String(newAccountId),
        payload_after: {
          employee_id: employeeId,
          account_status: 'PENDING_ACTIVATION',
        },
        ip_address: ipAddress,
      });

      return {
        requestId,
        newAccountId,
        jobId,
        email: request.email,
        name: request.name,
        employeeId,
        role: roleToAssign,
        branches: request.staff_category === 'FACULTY' && request.academic_affiliations
          ? (() => {
              try {
                const aff = typeof request.academic_affiliations === 'string'
                  ? JSON.parse(request.academic_affiliations)
                  : request.academic_affiliations;
                return Array.isArray(aff) ? aff.map((a) => a.department_code) : [];
              } catch {
                return [];
              }
            })()
          : [],
      };
    });

    // 11. Attempt immediate delivery via email provider; activates account ONLY on `{ success: true }`
    const delivery = await StaffOnboardingDeliveryService.attemptJobDelivery(result.jobId, { ipAddress });
    const finalAccountStatus = delivery.success ? 'ACTIVE' : 'PENDING_ACTIVATION';

    // Realtime Broadcasts after commit & delivery attempt
    try {
      const { broadcastUpdate } = await import('@/lib/sse');
      let mappedRole = 'faculty';
      if (result.role === 'ADMISSION_STAFF') mappedRole = 'admission';
      else if (result.role === 'SCHOLARSHIP_STAFF') mappedRole = 'scholarship';

      await broadcastUpdate('STAFF_REGISTRATION_APPROVED', {
        id: result.requestId,
        status: 'APPROVED',
        account_status: finalAccountStatus,
        new_staff_id: result.newAccountId,
        employee_id: result.employeeId,
        delivery_status: delivery.status,
        delivery_last_error: delivery.error || null,
        processed_at: new Date().toISOString(),
      });

      await broadcastUpdate('STAFF_CREATED', {
        id: result.newAccountId,
        name: result.name,
        email: result.email,
        employee_id: result.employeeId,
        roles: [mappedRole],
        branches: result.branches || [],
        is_active: delivery.success,
        is_hod: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    } catch (_e) {
      // Non-blocking
    }

    if (!delivery.success) {
      logger.warn(
        { requestId: result.requestId, jobId: result.jobId, status: delivery.status },
        '[STAFF_APPROVAL] Approved request, but initial password email failed; account kept inactive'
      );
      return {
        success: true,
        emailSent: false,
        accountStatus: finalAccountStatus,
        deliveryStatus: delivery.status,
        nextRetryAt: delivery.nextRetryAt || null,
        message: 'Staff request approved, but email delivery failed. Account remains inactive and automatic retry is scheduled.',
      };
    }

    return {
      success: true,
      emailSent: true,
      suppressed: Boolean(delivery.suppressed),
      accountStatus: finalAccountStatus,
      deliveryStatus: delivery.status,
      message: delivery.suppressed
        ? 'Request approved and account activated (email delivery suppressed by non-production environment policy).'
        : 'Request approved, initial password email delivered, and account activated.',
    };
  },
});
