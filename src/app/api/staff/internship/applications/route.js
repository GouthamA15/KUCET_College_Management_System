import { apiResponse, apiError, getAuthUser } from '@/lib/api-utils';
import { StudentInternshipService } from '@/services/internships/StudentInternshipService';
import logger from '@/lib/logger';

export async function GET(req) {
  try {
    const user = await getAuthUser('internship_coordinator_read');
    if (!user) {
      return apiError('Forbidden: Access restricted to the designated Internship Coordinator, Principal (read-only), or Administrator', 403);
    }

    const { searchParams } = new URL(req.url);
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const limit = Math.min(100, Math.max(1, Number(searchParams.get('limit')) || 20));
    const queue = searchParams.get('queue') || 'ALL';
    const branch = searchParams.get('branch') || 'ALL';
    const academicYear = searchParams.get('academicYear') || 'ALL';
    const status = searchParams.get('status') || 'ALL';
    const search = searchParams.get('search') || '';

    const result = await StudentInternshipService.getApplicationsQueue({
      page,
      limit,
      queue,
      branch,
      academicYear,
      status,
      search,
    });

    return apiResponse({
      success: true,
      data: result,
    });
  } catch (err) {
    logger.error({ err: err.message }, '[GET_COORDINATOR_APPLICATIONS_ERROR]');
    return apiError('Failed to fetch internship applications queue', 500);
  }
}
