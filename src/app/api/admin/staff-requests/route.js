import { db } from '@/db';
import { staffRegistrationRequests, staffOnboardingEmailJobs } from '@/db/schema';
import { desc, eq } from 'drizzle-orm';
import { wrapHandler } from '@/lib/api-utils';
import logger from '@/lib/logger';

export const GET = wrapHandler({
  auth: 'admin',
  handler: async () => {
    const { staffAccounts } = await import('@/db/schema');
    let requests = [];
    try {
      requests = await db
        .select({
          id: staffRegistrationRequests.id,
          name: staffRegistrationRequests.name,
          email: staffRegistrationRequests.email,
          employee_id: staffRegistrationRequests.employee_id,
          staff_category: staffRegistrationRequests.staff_category,
          requested_role: staffRegistrationRequests.requested_role,
          designation: staffRegistrationRequests.designation,
          address: staffRegistrationRequests.address,
          academic_affiliations: staffRegistrationRequests.academic_affiliations,
          email_verified_at: staffRegistrationRequests.email_verified_at,
          status: staffRegistrationRequests.status,
          rejection_reason: staffRegistrationRequests.rejection_reason,
          processed_at: staffRegistrationRequests.processed_at,
          processed_by_admin_id: staffRegistrationRequests.processed_by_admin_id,
          created_at: staffRegistrationRequests.created_at,
          updated_at: staffRegistrationRequests.updated_at,
          account_status: staffAccounts.account_status,
        })
        .from(staffRegistrationRequests)
        .leftJoin(staffAccounts, eq(staffRegistrationRequests.email, staffAccounts.email))
        .orderBy(desc(staffRegistrationRequests.created_at));
    } catch (e) {
      logger.error({ err: e }, '[STAFF_REQUESTS] Error querying registration requests');
      throw e;
    }

    // Attach latest email delivery status WITHOUT ever selecting encrypted_password
    const latestJobByRequest = new Map();
    try {
      const jobs = await db
        .select({
          id: staffOnboardingEmailJobs.id,
          registration_request_id: staffOnboardingEmailJobs.registration_request_id,
          job_type: staffOnboardingEmailJobs.job_type,
          status: staffOnboardingEmailJobs.status,
          attempt_count: staffOnboardingEmailJobs.attempt_count,
          max_attempts: staffOnboardingEmailJobs.max_attempts,
          next_retry_at: staffOnboardingEmailJobs.next_retry_at,
          last_error: staffOnboardingEmailJobs.last_error,
          sent_at: staffOnboardingEmailJobs.sent_at,
          created_at: staffOnboardingEmailJobs.created_at,
        })
        .from(staffOnboardingEmailJobs)
        .orderBy(desc(staffOnboardingEmailJobs.created_at));

      for (const job of jobs || []) {
        if (!latestJobByRequest.has(job.registration_request_id)) {
          latestJobByRequest.set(job.registration_request_id, job);
        }
      }
    } catch (jobErr) {
      logger.warn({ err: jobErr?.message }, '[STAFF_REQUESTS] Could not load email delivery statuses (migration 0042 pending?)');
    }

    const deptMap = {};
    const progMap = {};

    try {
      const { academicDepartments, academicPrograms } = await import('@/db/schema');
      const depts = await db.select().from(academicDepartments);
      const progs = await db.select().from(academicPrograms);

      (depts || []).forEach(d => { if (d?.department_code) deptMap[d.department_code] = d.department_name; });
      (progs || []).forEach(p => { if (p?.program_code) progMap[p.program_code] = p.program_name; });
    } catch (deptErr) {
      logger.warn({ err: deptErr }, '[STAFF_REQUESTS] Failed to fetch academic departments/programs for mapping, using raw codes');
    }

    const processedRequests = (requests || []).map(req => {
      let affils = req.academic_affiliations;
      if (typeof affils === 'string') {
        try { affils = JSON.parse(affils); } catch { affils = []; }
      }

      if (Array.isArray(affils)) {
        affils = affils.map(a => {
          if (!a || typeof a !== 'object') return a;
          return {
            department_code: a.department_code,
            department_name: deptMap[a.department_code] || a.department_code,
            program_codes: a.program_codes || [],
            program_names: (a.program_codes || []).map(pc => progMap[pc] || pc),
          };
        });
      }

      const job = latestJobByRequest.get(req.id) || null;

      return {
        ...req,
        academic_affiliations: affils,
        delivery_status: job?.status || null,
        delivery_job_type: job?.job_type || null,
        delivery_attempts: job?.attempt_count ?? null,
        delivery_max_attempts: job?.max_attempts ?? null,
        delivery_next_retry_at: job?.next_retry_at || null,
        delivery_last_error: job?.last_error || null,
        delivery_sent_at: job?.sent_at || null,
      };
    });

    return { success: true, requests: processedRequests };
  },
});
