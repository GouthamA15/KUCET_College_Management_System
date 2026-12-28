/**
 * Pure filter, subject-resolution, and URL-synchronization helpers for the
 * Lab Batch Allocations workspace (`/staff/faculty/lab-allocations`).
 */

/**
 * Normalize a branch/department code into an uppercase string.
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function normalizeBranchCode(value) {
  return String(value || '').trim().toUpperCase();
}

/**
 * Parse deep-link query parameters safely. Supports both `?subject=` and legacy `?subject_code=`.
 * @param {string | URLSearchParams | null | undefined} search
 * @returns {{ branch: string, semester: number | null, academicYear: string, subject: string }}
 */
export function parseLabAllocationSearchParams(search) {
  const params =
    search instanceof URLSearchParams
      ? search
      : new URLSearchParams(typeof search === 'string' ? search : '');

  const branch = normalizeBranchCode(params.get('branch'));
  const semRaw = String(params.get('semester') || '').trim();
  const semNum = semRaw ? Number(semRaw) : NaN;
  const semester = Number.isInteger(semNum) && semNum >= 1 && semNum <= 8 ? semNum : null;
  const academicYear = String(params.get('academic_year') || '').trim();
  const subject = String(params.get('subject') || params.get('subject_code') || '').trim();

  return {
    branch,
    semester,
    academicYear,
    subject,
  };
}

/**
 * Determine whether a subject entry represents a laboratory/practical course.
 * @param {{ subject_type?: string, subject_code?: string, code?: string, subject_name?: string, name?: string }} item
 * @returns {boolean}
 */
export function isPracticalSubject(item) {
  if (!item) return false;
  if (item.subject_type) {
    return String(item.subject_type).trim().toLowerCase() === 'lab';
  }
  const code = String(item.subject_code || item.code || '').trim().toUpperCase();
  const name = String(item.subject_name || item.name || '').trim().toLowerCase();
  return code.endsWith('L') || code.endsWith('LAB') || name.includes('lab') || name.includes('practical');
}

/**
 * Pick the faculty member's preferred initial assignment, prioritizing own active lab subjects.
 * @param {Array<object>} assignments
 * @param {number | string | null | undefined} staffId
 * @returns {object | null}
 */
export function pickDefaultAssignment(assignments = [], staffId = null) {
  const active = assignments.filter((a) => a && a.is_active !== false && a.is_active !== 0);
  const ownOnly = staffId
    ? active.filter((a) => Number(a.staff_account_id) === Number(staffId))
    : active;

  const chooseLabFirst = (arr) => arr.find((a) => isPracticalSubject(a)) || arr[0] || null;
  return chooseLabFirst(ownOnly) || chooseLabFirst(active);
}

/**
 * Compute initial filter values cleanly without allowing URL parameters to be overwritten.
 * @param {{
 *   urlFilters: { branch: string, semester: number | null, academicYear: string, subject: string },
 *   assignments?: Array<object>,
 *   staffData?: object | null,
 * }} params
 * @returns {{ branch: string, semester: number, academicYear: string, pendingSubject: string }}
 */
export function resolveInitialLabFilters({ urlFilters, assignments = [], staffData = null }) {
  const staffId = staffData?.id ?? null;
  const defaultLab = pickDefaultAssignment(assignments, staffId);

  const hasExplicitUrlScope = Boolean(urlFilters.branch || urlFilters.semester !== null || urlFilters.subject);

  const branch =
    urlFilters.branch ||
    normalizeBranchCode(defaultLab?.branch) ||
    normalizeBranchCode(staffData?.branch) ||
    (Array.isArray(staffData?.hod_branches) && normalizeBranchCode(staffData.hod_branches[0])) ||
    (Array.isArray(staffData?.branches) && normalizeBranchCode(staffData.branches[0])) ||
    'CSE';

  const semester =
    urlFilters.semester !== null
      ? urlFilters.semester
      : !hasExplicitUrlScope && defaultLab?.course_semester
        ? Number(defaultLab.course_semester) || 1
        : 1;

  const academicYear =
    urlFilters.academicYear ||
    (!hasExplicitUrlScope && defaultLab?.academic_year ? String(defaultLab.academic_year).trim() : '') ||
    String(staffData?.academic_year || '').trim();

  const pendingSubject =
    urlFilters.subject ||
    (!hasExplicitUrlScope && defaultLab?.subject_code ? String(defaultLab.subject_code).trim() : '');

  return {
    branch,
    semester,
    academicYear,
    pendingSubject,
  };
}

/**
 * Check whether the current user has branch/semester-scoped oversight rights for subject listing.
 * Preserves branch isolation: cross-department HODs only query branches they actually head.
 * @param {{ staffData?: object | null, branch: string, semester: number }} params
 * @returns {boolean}
 */
export function hasBranchOversightScope({ staffData, branch, semester }) {
  if (!staffData) return false;
  const role = String(staffData.role || '').toLowerCase();
  if (
    ['admin', 'super_admin', 'principal'].includes(role) ||
    staffData.is_principal ||
    staffData.is_designated_supervisor
  ) {
    return true;
  }
  const normBranch = normalizeBranchCode(branch);
  if (staffData.is_hod) {
    const hodBranches = [
      ...(Array.isArray(staffData.hod_branches) ? staffData.hod_branches : []),
      ...(staffData.hod_department_code ? [staffData.hod_department_code] : []),
      ...(!staffData.hod_department_code &&
      !(Array.isArray(staffData.hod_branches) && staffData.hod_branches.length > 0) &&
      staffData.branch
        ? [staffData.branch]
        : []),
    ]
      .map((b) => normalizeBranchCode(b))
      .filter(Boolean);
    if (normBranch && hodBranches.includes(normBranch)) return true;
  }
  if (staffData.is_first_year_coordinator && (Number(semester) === 1 || Number(semester) === 2)) {
    return true;
  }
  return false;
}

/**
 * Normalize, deduplicate, and merge assigned subjects + oversight syllabus subjects
 * for the selected branch, semester, and academic year.
 * @param {{
 *   myAssignments?: Array<object>,
 *   hodSubjects?: Array<object>,
 *   staffId?: number | string | null,
 *   branch: string,
 *   semester: number,
 *   academicYear?: string,
 * }} params
 * @returns {Array<{
 *   subject_code: string,
 *   subject_name: string,
 *   subject_type: string | null,
 *   branch: string,
 *   semester: number,
 *   academic_year: string,
 *   is_assigned_owner: boolean,
 * }>}
 */
export function buildAvailableSubjectList({
  myAssignments = [],
  hodSubjects = [],
  staffId = null,
  branch,
  semester,
  academicYear = '',
}) {
  const normBranch = normalizeBranchCode(branch);
  const semNum = Number(semester);
  const normYear = String(academicYear || '').trim();
  if (!normBranch || !Number.isInteger(semNum)) return [];

  const seen = new Map();

  for (const a of myAssignments) {
    if (!a || a.is_active === false || a.is_active === 0) continue;
    if (staffId && Number(a.staff_account_id) !== Number(staffId)) continue;
    if (normalizeBranchCode(a.branch) !== normBranch) continue;
    if (Number(a.course_semester) !== semNum) continue;
    if (normYear && a.academic_year && String(a.academic_year).trim() !== normYear) continue;

    const code = String(a.subject_code || a.code || '').trim();
    if (!code) continue;

    seen.set(code, {
      subject_code: code,
      subject_name: String(a.subject_name || a.name || '').trim() || code,
      subject_type: a.subject_type || null,
      branch: normBranch,
      semester: semNum,
      academic_year: String(a.academic_year || normYear || '').trim(),
      is_assigned_owner: true,
    });
  }

  for (const s of hodSubjects) {
    if (!s) continue;
    const sBranch = normalizeBranchCode(s.branch);
    const sSem = Number(s.semester);
    if (sBranch !== normBranch || sSem !== semNum) continue;

    const code = String(s.subject_code || s.code || '').trim();
    if (!code || seen.has(code)) continue;

    seen.set(code, {
      subject_code: code,
      subject_name: String(s.subject_name || s.name || '').trim() || code,
      subject_type: s.subject_type || null,
      branch: normBranch,
      semester: semNum,
      academic_year: String(s.academic_year || normYear || '').trim(),
      is_assigned_owner: false,
    });
  }

  return Array.from(seen.values()).sort((a, b) => {
    if (a.is_assigned_owner !== b.is_assigned_owner) {
      return a.is_assigned_owner ? -1 : 1;
    }
    const aLab = isPracticalSubject(a);
    const bLab = isPracticalSubject(b);
    if (aLab !== bLab) return aLab ? -1 : 1;
    return a.subject_name.localeCompare(b.subject_name);
  });
}

/**
 * Determine the next selected subject after a subject list finishes loading.
 * - Verifies pending URL subject before selecting it; warns if unavailable.
 * - Preserves an existing selection only if still valid in the loaded list.
 * - Otherwise clears the selection deliberately (`''`).
 * @param {{
 *   subjects: Array<{ subject_code: string }>,
 *   currentSubject: string,
 *   pendingUrlSubject: string,
 *   branch: string,
 *   semester: number,
 * }} params
 * @returns {{ nextSubject: string, clearPendingUrlSubject: boolean, unavailableNotice: string }}
 */
export function resolveNextSubjectSelection({
  subjects = [],
  currentSubject = '',
  pendingUrlSubject = '',
  branch = '',
  semester = '',
}) {
  const findMatch = (target) => {
    const trimmed = String(target || '').trim();
    if (!trimmed) return null;
    return (
      subjects.find((s) => s.subject_code === trimmed) ||
      subjects.find((s) => s.subject_code.toUpperCase() === trimmed.toUpperCase()) ||
      null
    );
  };

  if (pendingUrlSubject) {
    const matched = findMatch(pendingUrlSubject);
    if (matched) {
      return {
        nextSubject: matched.subject_code,
        clearPendingUrlSubject: true,
        unavailableNotice: '',
      };
    }
    return {
      nextSubject: '',
      clearPendingUrlSubject: true,
      unavailableNotice: `Subject "${pendingUrlSubject}" is not available for ${branch || 'selected branch'} Semester ${semester || ''}.`.trim(),
    };
  }

  const stillValid = findMatch(currentSubject);
  if (stillValid) {
    return {
      nextSubject: stillValid.subject_code,
      clearPendingUrlSubject: false,
      unavailableNotice: '',
    };
  }

  return {
    nextSubject: '',
    clearPendingUrlSubject: false,
    unavailableNotice: '',
  };
}

/**
 * Build a deterministic query string for URL synchronization without navigation loops.
 * @param {{ branch?: string, semester?: number | string, academicYear?: string, subject?: string }} params
 * @returns {string}
 */
export function buildLabAllocationQueryString({ branch, semester, academicYear, subject }) {
  const params = new URLSearchParams();
  const normBranch = normalizeBranchCode(branch);
  if (normBranch) params.set('branch', normBranch);
  if (semester !== undefined && semester !== null && String(semester).trim() !== '') {
    params.set('semester', String(Number(semester)));
  }
  const year = String(academicYear || '').trim();
  if (year) params.set('academic_year', year);
  const sub = String(subject || '').trim();
  if (sub) params.set('subject', sub);
  return params.toString();
}
