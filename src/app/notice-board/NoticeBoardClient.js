'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Search,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  RefreshCw,
  ShieldAlert,
  Clock,
} from 'lucide-react';
import TurnstileCaptcha from '@/components/security/TurnstileCaptcha';

const NOTICE_CATEGORIES = [
  { id: 'attendance', label: 'Attendance', icon: ClipboardList },
  // Future notice categories (e.g., exams, circulars, events) can be added here.
];

function formatPercent(val) {
  if (val === null || val === undefined) return '—';
  return `${Number(val).toFixed(1)}%`;
}

export default function NoticeBoardClient() {
  const [activeCategory, setActiveCategory] = useState('attendance');

  const [branches, setBranches] = useState([]);
  const [semesters, setSemesters] = useState([]);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedSemesterKey, setSelectedSemesterKey] = useState(''); // `${academic_year}__${semester}`
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    page_size: 25,
    total_items: 0,
    total_pages: 0,
  });
  const [selectedMeta, setSelectedMeta] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [errorCode, setErrorCode] = useState(null);
  const [captchaSiteKey, setCaptchaSiteKey] = useState(null);
  const [captchaAction, setCaptchaAction] = useState('notice_board_attendance');
  const [captchaToken, setCaptchaToken] = useState('');
  const [verifyingCaptcha, setVerifyingCaptcha] = useState(false);
  const captchaRef = useRef(null);

  // Debounce search input while preserving search across branch/semester changes
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchAttendanceBoard = useCallback(async (overrideToken = null) => {
    if (activeCategory !== 'attendance') return;

    setLoading(true);
    setError(null);
    setErrorCode(null);

    try {
      const params = new URLSearchParams();
      if (selectedBranch) params.set('branch', selectedBranch);
      if (selectedSemesterKey) {
        const [ay, sem] = selectedSemesterKey.split('__');
        if (ay) params.set('academic_year', ay);
        if (sem) params.set('semester', sem);
      }
      if (debouncedSearch) params.set('search', debouncedSearch);
      params.set('page', String(page));

      const headers = {};
      const tokenToSend = overrideToken !== null ? overrideToken : captchaToken;
      if (tokenToSend) {
        headers['x-turnstile-token'] = tokenToSend;
      }

      const res = await fetch(`/api/public/notice-board/attendance?${params.toString()}`, {
        cache: 'no-store',
        headers,
      });
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        setErrorCode(json?.code || (res.status === 429 ? 'RATE_LIMITED' : 'ERROR'));
        setCaptchaSiteKey(json?.siteKey || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || null);
        if (json?.action) setCaptchaAction(json.action);
        setError(json?.error || 'Failed to load attendance data.');
        // Clear stale token and reset widget on any verification failure
        setCaptchaToken('');
        if (captchaRef.current && typeof captchaRef.current.reset === 'function') {
          captchaRef.current.reset();
        }
        setRows([]);
        return;
      }

      // Clear single-use token after successful verified request
      if (tokenToSend) {
        setCaptchaToken('');
      }
      setCaptchaSiteKey(null);

      const payload = json?.data || {};
      const meta = payload.metadata || {};

      if (Array.isArray(meta.branches)) setBranches(meta.branches);
      if (Array.isArray(meta.semesters)) setSemesters(meta.semesters);

      if (!selectedBranch && payload.selected?.branch) {
        setSelectedBranch(payload.selected.branch);
      }
      if (!selectedSemesterKey && payload.selected?.academic_year && payload.selected?.semester) {
        setSelectedSemesterKey(`${payload.selected.academic_year}__${payload.selected.semester}`);
      }

      setSelectedMeta(payload.selected || null);
      setRows(Array.isArray(payload.students) ? payload.students : []);
      setPagination(
        payload.pagination || { page: 1, page_size: 25, total_items: 0, total_pages: 0 }
      );
    } catch {
      setErrorCode('NETWORK_ERROR');
      setError('Unable to reach the Notice Board service. Please check your connection and retry.');
      setRows([]);
    } finally {
      setLoading(false);
      setVerifyingCaptcha(false);
    }
  }, [activeCategory, selectedBranch, selectedSemesterKey, debouncedSearch, page, captchaToken]);

  const handleCaptchaVerify = useCallback(
    async (token) => {
      if (verifyingCaptcha || !token) return;
      setVerifyingCaptcha(true);
      setCaptchaToken(token);
      await fetchAttendanceBoard(token);
    },
    [fetchAttendanceBoard, verifyingCaptcha]
  );

  const handleCaptchaExpire = useCallback(() => {
    setCaptchaToken('');
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchAttendanceBoard();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchAttendanceBoard]);

  const currentSemesters = useMemo(
    () => semesters.filter((s) => s.is_current),
    [semesters]
  );
  const previousSemesters = useMemo(
    () => semesters.filter((s) => !s.is_current),
    [semesters]
  );

  // Group displayed rows by branch (preserving API roll_no ascending sort)
  const groupedByBranch = useMemo(() => {
    const groups = new Map();
    for (const r of rows) {
      const b = r.branch || selectedBranch || 'UNKNOWN';
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b).push(r);
    }
    return Array.from(groups.entries());
  }, [rows, selectedBranch]);

  const handleBranchChange = (newBranch) => {
    setSelectedBranch(newBranch);
    // Preserve search term and reset pagination to page 1
    setPage(1);
  };

  const handleSemesterChange = (newKey) => {
    setSelectedSemesterKey(newKey);
    // Preserve search term and reset pagination to page 1
    setPage(1);
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#0b3578] tracking-tight">Public Notice Board</h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Official campus notices and finalized attendance summaries. No login required.
            </p>
          </div>
          {selectedMeta?.academic_year && selectedMeta?.semester && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-blue-50 text-[#0b3578] border border-blue-200 self-start sm:self-auto whitespace-nowrap">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              {selectedMeta.is_current ? 'Current: ' : 'Historical: '}
              Sem {selectedMeta.semester} ({selectedMeta.academic_year})
            </div>
          )}
        </div>

        {/* Category Tabs */}
        <div className="mt-3.5 flex flex-wrap gap-2 border-t border-slate-100 pt-3.5" role="tablist" aria-label="Notice Board Categories">
          {NOTICE_CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const isActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveCategory(cat.id)}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b3578] focus-visible:ring-offset-1 ${
                  isActive
                    ? 'bg-[#0b3578] text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Controls: Branch, Semester (current first, historical darker at bottom), Search — NO sections */}
      {activeCategory === 'attendance' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
            {/* Branch Selection */}
            <div className="md:col-span-4">
              <label htmlFor="nb-branch" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Branch
              </label>
              <select
                id="nb-branch"
                value={selectedBranch}
                onChange={(e) => handleBranchChange(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0b3578] focus:border-[#0b3578]"
              >
                {branches.length === 0 && <option value="">Loading branches...</option>}
                {branches.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name && b.name !== b.code ? `${b.code} — ${b.name}` : b.code}
                  </option>
                ))}
              </select>
            </div>

            {/* Search by Name or Roll Number */}
            <div className="md:col-span-8">
              <label htmlFor="nb-search" className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                Search Student
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="nb-search"
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search by full name or roll number..."
                  className="w-full h-10 pl-9 pr-4 rounded-lg border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0b3578] focus:border-[#0b3578]"
                />
              </div>
            </div>
          </div>

          {/* Semester Selection UI: Current Semesters prominent on top, Previous/Historical darker at bottom */}
          <div className="space-y-3 pt-3 border-t border-slate-100">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-600 mb-2">
                Current Semester
              </p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Current Semesters">
                {currentSemesters.length === 0 ? (
                  <span className="text-xs text-slate-500 italic">No active semester configured.</span>
                ) : (
                  currentSemesters.map((s) => {
                    const key = `${s.academic_year}__${s.semester}`;
                    const isSelected = selectedSemesterKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSemesterChange(key)}
                        className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0b3578] focus-visible:ring-offset-1 ${
                          isSelected
                            ? 'bg-[#0b3578] text-white border-[#0b3578] shadow-sm'
                            : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-blue-50 hover:border-[#0b3578] hover:text-[#0b3578]'
                        }`}
                      >
                        Sem {s.semester} ({s.academic_year})
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {previousSemesters.length > 0 && (
              <div className="rounded-lg bg-slate-200/80 border border-slate-300 p-2.5 sm:p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-700 mb-1.5">
                  Previous Semesters (Historical Archive)
                </p>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Previous Semesters">
                  {previousSemesters.map((s) => {
                    const key = `${s.academic_year}__${s.semester}`;
                    const isSelected = selectedSemesterKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSemesterChange(key)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1 ${
                          isSelected
                            ? 'bg-slate-900 text-white border-slate-950 shadow-sm ring-1 ring-white/30'
                            : 'bg-slate-700 text-slate-100 border-slate-600 hover:bg-slate-800'
                        }`}
                      >
                        Sem {s.semester} ({s.academic_year})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Results Area */}
      {activeCategory === 'attendance' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          {loading ? (
            <div className="py-16 px-4 text-center text-slate-500">
              <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-3 text-[#0b3578]" />
              <p className="text-sm font-medium">Loading attendance records...</p>
            </div>
          ) : error ? (
            <div className="py-12 px-6 text-center">
              <div className="mx-auto w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mb-3">
                {errorCode === 'RATE_LIMITED' || errorCode === 'CAPTCHA_REQUIRED' ? (
                  <ShieldAlert className="w-6 h-6 text-amber-700" />
                ) : (
                  <AlertTriangle className="w-6 h-6 text-rose-600" />
                )}
              </div>
              <h3 className="text-base font-semibold text-slate-900">
                {errorCode === 'CAPTCHA_REQUIRED'
                  ? 'Verification Required'
                  : errorCode === 'RATE_LIMITED'
                    ? 'Too Many Requests'
                    : 'Unable to Load Attendance'}
              </h3>
              <p className="text-sm text-slate-600 mt-1 max-w-md mx-auto">{error}</p>
              {errorCode === 'CAPTCHA_REQUIRED' && (
                <div className="mt-5">
                  <TurnstileCaptcha
                    ref={captchaRef}
                    siteKey={captchaSiteKey}
                    action={captchaAction}
                    disabled={verifyingCaptcha}
                    onVerify={handleCaptchaVerify}
                    onExpire={handleCaptchaExpire}
                    onError={handleCaptchaExpire}
                  />
                </div>
              )}
              {errorCode !== 'CAPTCHA_REQUIRED' && (
                <button
                  type="button"
                  onClick={() => fetchAttendanceBoard()}
                  className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0b3578] text-white text-sm font-medium hover:bg-blue-900 cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  Retry
                </button>
              )}
            </div>
          ) : rows.length === 0 ? (
            <div className="py-16 px-4 text-center text-slate-500">
              <ClipboardList className="w-8 h-8 mx-auto mb-2 text-slate-300" />
              <p className="text-sm font-medium text-slate-700">No attendance records found</p>
              <p className="text-xs text-slate-500 mt-1">
                {debouncedSearch
                  ? 'Try clearing your search term or selecting another branch or semester.'
                  : 'No finalized attendance sessions are available for this branch and semester yet.'}
              </p>
            </div>
          ) : (
            <>
              <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span>
                  Showing <strong>{rows.length}</strong> of <strong>{pagination.total_items}</strong> students
                </span>
                <span>
                  Warning badge is shown strictly when <strong>Overall &lt; 75%</strong>
                </span>
              </div>

              {groupedByBranch.map(([branchCode, branchRows]) => (
                <div key={branchCode}>
                  <div className="px-5 py-2 bg-[#0b3578]/5 border-b border-slate-200">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-[#0b3578]">
                      Branch: {branchCode}
                    </h2>
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto max-w-full">
                    <table className="w-full min-w-[820px] text-sm border-collapse tabular-nums">
                      <thead className="sticky top-0 z-10 shadow-xs">
                        <tr className="bg-slate-100 text-slate-700 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
                          <th scope="col" className="py-2.5 px-4 text-left whitespace-nowrap" rowSpan={2}>Roll No</th>
                          <th scope="col" className="py-2.5 px-4 text-left min-w-[180px]" rowSpan={2}>Student Name</th>
                          <th scope="colgroup" className="py-2 px-3 text-center border-l border-slate-200 bg-blue-50/70 text-[#0b3578]" colSpan={3}>Theory</th>
                          <th scope="colgroup" className="py-2 px-3 text-center border-l border-slate-200 bg-indigo-50/70 text-indigo-900" colSpan={3}>Lab</th>
                          <th scope="colgroup" className="py-2 px-3 text-center border-l border-slate-200 bg-emerald-50/70 text-emerald-900" colSpan={3}>Overall</th>
                          <th scope="col" className="py-2.5 px-3 text-center border-l border-slate-200 whitespace-nowrap" rowSpan={2}>Status</th>
                        </tr>
                        <tr className="bg-slate-50 text-slate-600 text-[11px] font-semibold uppercase border-b border-slate-300">
                          <th scope="col" className="py-2 px-2.5 text-center border-l border-slate-200 bg-blue-50/40 whitespace-nowrap">Cond.</th>
                          <th scope="col" className="py-2 px-2.5 text-center bg-blue-50/40 whitespace-nowrap">Att.</th>
                          <th scope="col" className="py-2 px-2.5 text-center bg-blue-50/40 whitespace-nowrap">%</th>
                          <th scope="col" className="py-2 px-2.5 text-center border-l border-slate-200 bg-indigo-50/40 whitespace-nowrap">Cond.</th>
                          <th scope="col" className="py-2 px-2.5 text-center bg-indigo-50/40 whitespace-nowrap">Att.</th>
                          <th scope="col" className="py-2 px-2.5 text-center bg-indigo-50/40 whitespace-nowrap">%</th>
                          <th scope="col" className="py-2 px-2.5 text-center border-l border-slate-200 bg-emerald-50/40 whitespace-nowrap">Att./Cond.</th>
                          <th scope="col" className="py-2 px-2.5 text-center bg-emerald-50/40 whitespace-nowrap">%</th>
                          <th scope="col" className="py-2 px-2.5 text-center bg-emerald-50/40 whitespace-nowrap">Total Absent</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {branchRows.map((st) => (
                          <tr
                            key={st.roll_no}
                            className={st.low_attendance_warning ? 'bg-rose-50/50 hover:bg-rose-50' : 'hover:bg-slate-50'}
                          >
                            <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {st.roll_no}
                            </td>
                            <td className="py-3 px-4 text-slate-900 font-medium">
                              {st.name}
                            </td>
                            <td className="py-3 px-2 text-center border-l border-slate-100 text-slate-700">
                              {st.theory_conducted}
                            </td>
                            <td className="py-3 px-2 text-center text-slate-700">
                              {st.theory_attended}
                            </td>
                            <td className="py-3 px-2 text-center font-medium text-slate-900">
                              {formatPercent(st.theory_percentage)}
                            </td>
                            <td className="py-3 px-2 text-center border-l border-slate-100 text-slate-700">
                              {st.lab_conducted}
                            </td>
                            <td className="py-3 px-2 text-center text-slate-700">
                              {st.lab_attended}
                            </td>
                            <td className="py-3 px-2 text-center font-medium text-slate-900">
                              {formatPercent(st.lab_percentage)}
                            </td>
                            <td className="py-3 px-2 text-center border-l border-slate-100 font-medium text-slate-800 whitespace-nowrap">
                              {st.overall_attended} / {st.overall_conducted}
                            </td>
                            <td className={`py-3 px-2 text-center font-bold ${st.low_attendance_warning ? 'text-rose-700' : 'text-emerald-700'}`}>
                              {formatPercent(st.overall_percentage)}
                            </td>
                            <td className="py-3 px-2 text-center text-slate-700 font-medium">
                              {st.total_absent}
                            </td>
                            <td className="py-3 px-3 text-center border-l border-slate-100 whitespace-nowrap">
                              {st.low_attendance_warning ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-200">
                                  <AlertTriangle className="w-3 h-3" />
                                  Below 75%
                                </span>
                              ) : (
                                <span className="text-[11px] font-medium text-slate-500">
                                  {st.overall_percentage === null ? 'No Sessions' : 'OK'}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Card View */}
                  <div className="md:hidden divide-y divide-slate-200">
                    {branchRows.map((st) => (
                      <div
                        key={st.roll_no}
                        className={`p-4 space-y-3 ${st.low_attendance_warning ? 'bg-rose-50/40' : 'bg-white'}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-mono text-xs font-bold text-[#0b3578]">{st.roll_no}</p>
                            <p className="text-sm font-semibold text-slate-900">{st.name}</p>
                          </div>
                          {st.low_attendance_warning && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-800 border border-rose-200 shrink-0">
                              <AlertTriangle className="w-3 h-3" />
                              Below 75%
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-xs">
                          <div className="bg-slate-50 rounded-md p-2 border border-slate-100">
                            <p className="text-[10px] font-semibold uppercase text-slate-500">Theory</p>
                            <p className="font-semibold text-slate-900 mt-0.5">
                              {st.theory_attended}/{st.theory_conducted}
                            </p>
                            <p className="text-slate-600">{formatPercent(st.theory_percentage)}</p>
                          </div>
                          <div className="bg-slate-50 rounded-md p-2 border border-slate-100">
                            <p className="text-[10px] font-semibold uppercase text-slate-500">Lab</p>
                            <p className="font-semibold text-slate-900 mt-0.5">
                              {st.lab_attended}/{st.lab_conducted}
                            </p>
                            <p className="text-slate-600">{formatPercent(st.lab_percentage)}</p>
                          </div>
                          <div className={`rounded-md p-2 border ${st.low_attendance_warning ? 'bg-rose-50 border-rose-200' : 'bg-emerald-50 border-emerald-200'}`}>
                            <p className="text-[10px] font-semibold uppercase text-slate-600">Overall</p>
                            <p className="font-bold text-slate-900 mt-0.5">
                              {formatPercent(st.overall_percentage)}
                            </p>
                            <p className="text-slate-600">
                              {st.overall_attended}/{st.overall_conducted} · Abs: {st.total_absent}
                            </p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}

              {/* Pagination (25 per page) */}
              {pagination.total_pages > 1 && (
                <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page <= 1}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Prev
                  </button>
                  <span className="text-xs font-medium text-slate-600">
                    Page <strong>{pagination.page}</strong> of <strong>{pagination.total_pages}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(pagination.total_pages, p + 1))}
                    disabled={page >= pagination.total_pages}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    Next
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
