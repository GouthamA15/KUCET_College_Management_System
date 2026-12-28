'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { useStaff } from '@/context/StaffContext';
import { ArrowLeft, CheckCircle, Users, RefreshCw, Send, Save, ArrowRightLeft, Lock, ShieldAlert, History, AlertCircle } from 'lucide-react';
import {
  normalizeBranchCode,
  parseLabAllocationSearchParams,
  resolveInitialLabFilters,
  hasBranchOversightScope,
  buildAvailableSubjectList,
  resolveNextSubjectSelection,
  buildLabAllocationQueryString,
} from './labAllocationFilters';

export default function LabBatchAllocationsPage() {
  const router = useRouter();
  const { staffData, loading: staffLoading } = useStaff();

  const [initMeData, setInitMeData] = useState(null);
  const resolvedStaff = staffData || initMeData;

  const hasOversightRole = !!(
    resolvedStaff?.is_hod ||
    resolvedStaff?.is_first_year_coordinator ||
    resolvedStaff?.is_principal ||
    resolvedStaff?.is_designated_supervisor ||
    ['admin', 'super_admin', 'principal'].includes(String(resolvedStaff?.role || '').toLowerCase())
  );

  const [myAssignments, setMyAssignments] = useState([]);
  const [assignmentsLoaded, setAssignmentsLoaded] = useState(false);
  const [initializingFilters, setInitializingFilters] = useState(true);
  const [assignmentsError, setAssignmentsError] = useState('');

  const [selectedBranch, setSelectedBranch] = useState('');
  const [selectedSemester, setSelectedSemester] = useState(1);
  const [selectedAcademicYear, setSelectedAcademicYear] = useState('');
  const [selectedSubject, setSelectedSubject] = useState('');

  const branches = useMemo(() => {
    const set = new Set();
    if (Array.isArray(resolvedStaff?.branches)) resolvedStaff.branches.forEach(b => b && set.add(normalizeBranchCode(b)));
    myAssignments
      .filter(a => !resolvedStaff?.id || Number(a.staff_account_id) === Number(resolvedStaff.id))
      .forEach(a => a.branch && set.add(normalizeBranchCode(a.branch)));
    if (Array.isArray(resolvedStaff?.hod_branches)) resolvedStaff.hod_branches.forEach(b => b && set.add(normalizeBranchCode(b)));
    if (Array.isArray(resolvedStaff?.authorized_branches)) resolvedStaff.authorized_branches.forEach(b => b && set.add(normalizeBranchCode(b)));
    if (resolvedStaff?.branch) set.add(normalizeBranchCode(resolvedStaff.branch));
    if (selectedBranch) set.add(normalizeBranchCode(selectedBranch));
    return set.size > 0 ? Array.from(set) : ['CSE'];
  }, [resolvedStaff, myAssignments, selectedBranch]);

  const [availableSubjects, setAvailableSubjects] = useState([]);
  const [loadingSubjects, setLoadingSubjects] = useState(false);
  const [subjectsError, setSubjectsError] = useState('');
  const [unavailableSubjectNotice, setUnavailableSubjectNotice] = useState('');

  // Allocation & Permission State
  const [allocationData, setAllocationData] = useState(null);
  const [allocationHistory, setAllocationHistory] = useState({ versions: [], audit_logs: [] });
  const [assignedFacultyInfo, setAssignedFacultyInfo] = useState(null);
  const [assignedFacultyList, setAssignedFacultyList] = useState([]);
  const [periodEnded, setPeriodEnded] = useState(false);
  const [canManageFromApi, setCanManageFromApi] = useState(null);
  const [permissionMode, setPermissionMode] = useState(null); // null | 'LOADING' | 'ASSIGNED_FACULTY' | 'ADMINISTRATIVE_OVERSIGHT' | 'UNAUTHORIZED' | 'ERROR'
  const [allocationError, setAllocationError] = useState('');
  const [loadingAllocation, setLoadingAllocation] = useState(false);
  const [saving, setSaving] = useState(false);

  const initSeqRef = useRef(0);
  const initCompletedForStaffRef = useRef(null);
  const pendingUrlSubjectRef = useRef('');
  const selectedSubjectRef = useRef('');
  const subjectsSeqRef = useRef(0);
  const subjectsAbortRef = useRef(null);
  const fetchSeqRef = useRef(0);
  const allocationAbortRef = useRef(null);
  const activeSelectionRef = useRef({ branch: '', semester: 1, academicYear: '', subject: '' });

  // Range Auto-allocation
  const [batch1Range, setBatch1Range] = useState('');
  const [batch2Range, setBatch2Range] = useState('');
  const [batch1Name, setBatch1Name] = useState('Batch 1');
  const [batch2Name, setBatch2Name] = useState('Batch 2');
  const [changeReason, setChangeReason] = useState('');
  const [previewWarnings, setPreviewWarnings] = useState([]);
  const [previewError, setPreviewError] = useState('');

  // Working Student Sets
  const [batch1StudentIds, setBatch1StudentIds] = useState(new Set());
  const [batch2StudentIds, setBatch2StudentIds] = useState(new Set());
  const [allStudents, setAllStudents] = useState([]);

  const resetAllocationTransientState = useCallback(() => {
    ++fetchSeqRef.current;
    if (allocationAbortRef.current) {
      allocationAbortRef.current.abort();
      allocationAbortRef.current = null;
    }
    setAllocationData(null);
    setAllocationHistory({ versions: [], audit_logs: [] });
    setAssignedFacultyInfo(null);
    setAssignedFacultyList([]);
    setPeriodEnded(false);
    setCanManageFromApi(null);
    setPermissionMode(null);
    setAllocationError('');
    setPreviewWarnings([]);
    setPreviewError('');
    setBatch1StudentIds(new Set());
    setBatch2StudentIds(new Set());
    setAllStudents([]);
  }, []);

  const currentAuthStaffId = staffData?.id || null;
  const staffDataRef = useRef(staffData);
  useEffect(() => {
    staffDataRef.current = staffData;
  }, [staffData]);

  const runInitialization = useCallback(async ({ signal, isRetry = false } = {}) => {
    const myInitSeq = ++initSeqRef.current;
    const urlFilters =
      typeof window !== 'undefined'
        ? parseLabAllocationSearchParams(window.location.search)
        : { branch: '', semester: null, academicYear: '', subject: '' };

    setInitializingFilters(true);
    setAssignmentsError('');

    // Apply URL query parameters immediately (Strict-Mode & SSR-safe) without pre-setting subject before list verification
    if (!isRetry) {
      if (urlFilters.branch) setSelectedBranch(urlFilters.branch);
      if (urlFilters.semester !== null) setSelectedSemester(urlFilters.semester);
      if (urlFilters.academicYear) setSelectedAcademicYear(urlFilters.academicYear);
      if (urlFilters.subject) {
        pendingUrlSubjectRef.current = urlFilters.subject;
        selectedSubjectRef.current = '';
        setSelectedSubject('');
      }
      activeSelectionRef.current = {
        branch: urlFilters.branch || activeSelectionRef.current.branch,
        semester: urlFilters.semester !== null ? urlFilters.semester : activeSelectionRef.current.semester,
        academicYear: urlFilters.academicYear || activeSelectionRef.current.academicYear,
        subject: '',
      };
    }

    let list = [];
    let meData = staffDataRef.current || null;
    let assignLoadError = '';

    try {
      const requests = [fetch('/api/staff/faculty/assignments', { signal })];
      if (!meData) {
        requests.push(fetch('/api/staff/me', { signal }));
      }
      const responses = await Promise.all(requests);
      const assignRes = responses[0];
      const meRes = responses[1] || null;

      if (signal?.aborted || myInitSeq !== initSeqRef.current) return;

      if (assignRes.ok) {
        const json = await assignRes.json();
        list = Array.isArray(json.data) ? json.data : [];
      } else {
        let errJson = null;
        try {
          errJson = await assignRes.json();
        } catch (_e) {
          // ignore
        }
        assignLoadError = errJson?.error || `Failed to load faculty assignments (HTTP ${assignRes.status}).`;
      }

      if (meRes && meRes.ok) {
        const meJson = await meRes.json();
        meData = meJson.data || null;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      assignLoadError = 'Network error loading faculty assignments. Please retry.';
    }

    if (signal?.aborted || myInitSeq !== initSeqRef.current) return;

    if (meData) {
      setInitMeData(meData);
    }

    const resolvedStaffId = meData?.id || staffDataRef.current?.id || 'ANON';
    initCompletedForStaffRef.current = resolvedStaffId;

    setMyAssignments(list);
    setAssignmentsError(assignLoadError);
    setAssignmentsLoaded(true);

    const resolved = resolveInitialLabFilters({
      urlFilters,
      assignments: list,
      staffData: meData,
    });

    if (!isRetry) {
      activeSelectionRef.current = {
        branch: resolved.branch,
        semester: resolved.semester,
        academicYear: resolved.academicYear,
        subject: '',
      };

      setSelectedBranch(resolved.branch);
      setSelectedSemester(resolved.semester);
      if (resolved.pendingSubject) {
        pendingUrlSubjectRef.current = resolved.pendingSubject;
      }

      if (resolved.academicYear) {
        setSelectedAcademicYear(resolved.academicYear);
      } else if (meData?.is_hod || meData?.is_first_year_coordinator || meData?.role === 'admin') {
        try {
          const res = await fetch('/api/staff/hod/timetable-instances', { signal });
          if (res.ok && !signal?.aborted && myInitSeq === initSeqRef.current) {
            const json = await res.json();
            if (json.systemYear) {
              activeSelectionRef.current.academicYear = json.systemYear;
              setSelectedAcademicYear(json.systemYear);
            }
          }
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
    }

    if (!signal?.aborted && myInitSeq === initSeqRef.current) {
      setInitializingFilters(false);
    }
  }, []);

  // Strict-Mode-safe URL & assignment initialization on mount (never aborted by StaffContext loading the same user)
  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    runInitialization({ signal: controller.signal, isRetry: false });
    return () => {
      controller.abort();
    };
  }, [runInitialization]);

  // Reset and re-initialize only when authenticated staff ID genuinely changes to a different account
  useEffect(() => {
    const completedFor = initCompletedForStaffRef.current;
    if (
      completedFor !== null &&
      completedFor !== 'ANON' &&
      currentAuthStaffId !== null &&
      Number(completedFor) !== Number(currentAuthStaffId)
    ) {
      ++subjectsSeqRef.current;
      if (subjectsAbortRef.current) {
        subjectsAbortRef.current.abort();
        subjectsAbortRef.current = null;
      }
      resetAllocationTransientState();
      setMyAssignments([]);
      setAssignmentsLoaded(false);
      setAvailableSubjects([]);
      selectedSubjectRef.current = '';
      setSelectedSubject('');
      pendingUrlSubjectRef.current = '';
      initCompletedForStaffRef.current = null;

      const controller = new AbortController();
      runInitialization({ signal: controller.signal, isRetry: false });
      return () => {
        controller.abort();
      };
    }
    return undefined;
  }, [currentAuthStaffId, resetAllocationTransientState, runInitialization]);

  const isAuthorized = hasOversightRole || myAssignments.length > 0 || !assignmentsLoaded || !!assignmentsError;

  const hasOversightForSelected = useMemo(
    () => hasBranchOversightScope({ staffData: resolvedStaff, branch: selectedBranch, semester: selectedSemester }),
    [resolvedStaff, selectedBranch, selectedSemester]
  );

  const isAssignedToSelected = useMemo(() => {
    if (!selectedSubject || !selectedBranch || !selectedSemester || !selectedAcademicYear) return false;
    return myAssignments.some(
      a =>
        (!resolvedStaff?.id || Number(a.staff_account_id) === Number(resolvedStaff.id)) &&
        a.subject_code === selectedSubject &&
        normalizeBranchCode(a.branch) === normalizeBranchCode(selectedBranch) &&
        Number(a.course_semester) === Number(selectedSemester) &&
        a.academic_year === selectedAcademicYear
    );
  }, [myAssignments, resolvedStaff, selectedSubject, selectedBranch, selectedSemester, selectedAcademicYear]);

  const canManageCurrent =
    permissionMode === 'ASSIGNED_FACULTY'
      ? true
      : permissionMode === 'ADMINISTRATIVE_OVERSIGHT' || permissionMode === 'UNAUTHORIZED' || permissionMode === 'ERROR'
        ? false
        : (canManageFromApi !== null ? canManageFromApi : isAssignedToSelected);

  const isPublishedLocked = allocationData?.status === 'PUBLISHED' || allocationData?.status === 'ARCHIVED';
  const isReadOnly = !canManageCurrent || isPublishedLocked || permissionMode === 'LOADING';

  // Fetch subjects for branch and semester (faculty assigned practicals + branch-scoped HOD oversight fallback)
  const fetchSubjects = useCallback(async (externalSignal) => {
    if (initializingFilters || !assignmentsLoaded || (staffLoading && !resolvedStaff)) return;
    if (!selectedBranch || !selectedSemester) return;

    const normSelectedBranch = normalizeBranchCode(selectedBranch);
    const semNum = Number(selectedSemester);
    const reqId = ++subjectsSeqRef.current;

    if (subjectsAbortRef.current) {
      subjectsAbortRef.current.abort();
    }
    const controller = new AbortController();
    subjectsAbortRef.current = controller;

    const validSignal = externalSignal && typeof externalSignal.aborted === 'boolean' ? externalSignal : null;
    const onExternalAbort = () => controller.abort();
    if (validSignal) {
      if (validSignal.aborted) {
        controller.abort();
        return;
      }
      validSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    setLoadingSubjects(true);
    setSubjectsError('');
    setUnavailableSubjectNotice('');

    try {
      let hodSubs = [];
      let hodErrorMsg = '';

      if (hasOversightForSelected) {
        try {
          const res = await fetch(
            `/api/staff/hod/available-subjects?branch=${encodeURIComponent(normSelectedBranch)}&semester=${semNum}`,
            { signal: controller.signal }
          );
          if (controller.signal.aborted || reqId !== subjectsSeqRef.current) return;
          const json = await res.json().catch(() => ({}));
          if (controller.signal.aborted || reqId !== subjectsSeqRef.current) return;

          if (res.ok) {
            hodSubs = Array.isArray(json.data) ? json.data : [];
          } else {
            hodErrorMsg = json?.error || `Failed to load available subjects (HTTP ${res.status}).`;
          }
        } catch (err) {
          if (err?.name === 'AbortError' || controller.signal.aborted) return;
          hodErrorMsg = 'Network error loading available subjects. Please retry.';
        }
      }

      if (controller.signal.aborted || reqId !== subjectsSeqRef.current) return;
      if (
        normalizeBranchCode(activeSelectionRef.current.branch) !== normSelectedBranch ||
        Number(activeSelectionRef.current.semester) !== semNum
      ) {
        return;
      }

      const merged = buildAvailableSubjectList({
        myAssignments,
        hodSubjects: hodSubs,
        staffId: resolvedStaff?.id || null,
        branch: normSelectedBranch,
        semester: semNum,
        academicYear: selectedAcademicYear,
      });

      const blockingError =
        (hodErrorMsg && merged.length === 0)
          ? hodErrorMsg
          : (!hasOversightForSelected && assignmentsError && merged.length === 0)
            ? assignmentsError
            : '';

      if (blockingError) {
        setAvailableSubjects([]);
        selectedSubjectRef.current = '';
        setSelectedSubject('');
        setSubjectsError(blockingError);
        resetAllocationTransientState();
        return;
      }

      const selectionOutcome = resolveNextSubjectSelection({
        subjects: merged,
        currentSubject: selectedSubjectRef.current,
        pendingUrlSubject: pendingUrlSubjectRef.current,
        branch: normSelectedBranch,
        semester: semNum,
      });

      if (selectionOutcome.clearPendingUrlSubject) {
        pendingUrlSubjectRef.current = '';
      }

      activeSelectionRef.current.subject = selectionOutcome.nextSubject;
      selectedSubjectRef.current = selectionOutcome.nextSubject;

      setAvailableSubjects((prev) => {
        if (
          prev.length === merged.length &&
          prev.every((p, idx) => p.subject_code === merged[idx].subject_code && p.branch === merged[idx].branch && p.semester === merged[idx].semester)
        ) {
          return prev;
        }
        return merged;
      });
      setSelectedSubject(selectionOutcome.nextSubject);
      setUnavailableSubjectNotice(selectionOutcome.unavailableNotice);

      if (!selectionOutcome.nextSubject) {
        resetAllocationTransientState();
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      setSubjectsError('Failed to load subjects for this semester.');
      toast.error('Failed to load subjects for this semester.');
    } finally {
      if (validSignal) {
        validSignal.removeEventListener('abort', onExternalAbort);
      }
      if (!controller.signal.aborted && reqId === subjectsSeqRef.current) {
        setLoadingSubjects(false);
      }
    }
  }, [
    initializingFilters,
    assignmentsLoaded,
    assignmentsError,
    staffLoading,
    resolvedStaff,
    selectedBranch,
    selectedSemester,
    selectedAcademicYear,
    myAssignments,
    hasOversightForSelected,
    resetAllocationTransientState,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchSubjects(controller.signal);
    return () => {
      controller.abort();
    };
  }, [fetchSubjects]);

  // Synchronize URL query parameters cleanly in-place without triggering Next.js router navigation loops
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (initializingFilters || !assignmentsLoaded || loadingSubjects || pendingUrlSubjectRef.current) return;
    if (!selectedBranch) return;

    const nextQs = buildLabAllocationQueryString({
      branch: selectedBranch,
      semester: selectedSemester,
      academicYear: selectedAcademicYear,
      subject: selectedSubject,
    });
    const currentQs = window.location.search.startsWith('?') ? window.location.search.slice(1) : window.location.search;
    if (nextQs !== currentQs) {
      const nextUrl = nextQs ? `${window.location.pathname}?${nextQs}` : window.location.pathname;
      window.history.replaceState(window.history.state, '', nextUrl);
    }
  }, [initializingFilters, assignmentsLoaded, loadingSubjects, selectedBranch, selectedSemester, selectedAcademicYear, selectedSubject]);

  // Load allocation and students
  const fetchAllocation = useCallback(async (externalSignal) => {
    if (!selectedAcademicYear || !selectedBranch || !selectedSemester || !selectedSubject) return;
    const normBranch = normalizeBranchCode(selectedBranch);
    const semNum = Number(selectedSemester);
    const reqKey = {
      branch: normBranch,
      semester: semNum,
      academicYear: selectedAcademicYear,
      subject: selectedSubject
    };
    activeSelectionRef.current = reqKey;

    const reqId = ++fetchSeqRef.current;
    if (allocationAbortRef.current) {
      allocationAbortRef.current.abort();
    }
    const controller = new AbortController();
    allocationAbortRef.current = controller;

    const validSignal = externalSignal && typeof externalSignal.aborted === 'boolean' ? externalSignal : null;
    const onExternalAbort = () => controller.abort();
    if (validSignal) {
      if (validSignal.aborted) {
        controller.abort();
        return;
      }
      validSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    setLoadingAllocation(true);
    setPermissionMode('LOADING');
    setCanManageFromApi(null);
    setAssignedFacultyInfo(null);
    setAssignedFacultyList([]);
    setAllocationData(null);
    setAllocationHistory({ versions: [], audit_logs: [] });
    setAllocationError('');
    setPreviewWarnings([]);
    setPreviewError('');

    try {
      const url = `/api/staff/hod/lab-batches?academic_year=${encodeURIComponent(selectedAcademicYear)}&branch=${encodeURIComponent(normBranch)}&semester=${semNum}&subject_code=${encodeURIComponent(selectedSubject)}`;
      const res = await fetch(url, { signal: controller.signal });
      const json = await res.json();

      if (controller.signal.aborted || reqId !== fetchSeqRef.current) return;
      const cur = activeSelectionRef.current;
      if (
        normalizeBranchCode(cur.branch) !== reqKey.branch ||
        Number(cur.semester) !== reqKey.semester ||
        cur.academicYear !== reqKey.academicYear ||
        cur.subject !== reqKey.subject
      ) {
        return;
      }

      if (res.status === 403) {
        setCanManageFromApi(false);
        setPermissionMode('UNAUTHORIZED');
        setAssignedFacultyInfo(null);
        setAssignedFacultyList([]);
        setAllocationError(json?.error || 'Forbidden: You are not authorized to view or manage this subject batch allocation.');
        setAllStudents([]);
        setBatch1StudentIds(new Set());
        setBatch2StudentIds(new Set());
        return;
      }

      if (!res.ok) {
        setCanManageFromApi(null);
        setPermissionMode('ERROR');
        setAssignedFacultyInfo(null);
        setAssignedFacultyList([]);
        setAllocationError(json?.error || `Failed to load allocation permissions (HTTP ${res.status}).`);
        setAllStudents([]);
        setBatch1StudentIds(new Set());
        setBatch2StudentIds(new Set());
        return;
      }

      const apiCanManage =
        typeof json?.data?.can_manage_allocation === 'boolean'
          ? json.data.can_manage_allocation
          : typeof json?.meta?.can_manage_allocation === 'boolean'
            ? json.meta.can_manage_allocation
            : null;
      const resolvedMode =
        json?.meta?.mode ||
        (apiCanManage === true ? 'ASSIGNED_FACULTY' : apiCanManage === false ? 'ADMINISTRATIVE_OVERSIGHT' : 'ERROR');

      setCanManageFromApi(apiCanManage);
      setPermissionMode(resolvedMode);
      setAssignedFacultyInfo(json?.meta?.assigned_faculty || json?.data?.assigned_faculty || null);
      const listFromApi = json?.meta?.assigned_faculty_list || json?.data?.assigned_faculty_list || [];
      setAssignedFacultyList(Array.isArray(listFromApi) ? listFromApi : []);

      if (json.data) {
        const data = json.data;
        setAllocationData(data.allocation || null);
        setAllocationHistory(data.history || { versions: [], audit_logs: [] });
        setPeriodEnded(Boolean(data.period_ended));
        setBatch1Name(data.allocation?.batch_1_name || 'Batch 1');
        setBatch2Name(data.allocation?.batch_2_name || 'Batch 2');

        const b1Ids = new Set((data.batch_1_students || []).map(s => s.id));
        const b2Ids = new Set((data.batch_2_students || []).map(s => s.id));
        setBatch1StudentIds(b1Ids);
        setBatch2StudentIds(b2Ids);

        const combined = [
          ...(data.batch_1_students || []),
          ...(data.batch_2_students || []),
          ...(data.unallocated_students || [])
        ].sort((a, b) => (a.roll_no || '').localeCompare(b.roll_no || ''));
        setAllStudents(combined);
      } else {
        setAllocationData(null);
        setAllocationHistory({ versions: [], audit_logs: [] });
        setPeriodEnded(false);
        setBatch1Name('Batch 1');
        setBatch2Name('Batch 2');
        setAllStudents([]);
        setBatch1StudentIds(new Set());
        setBatch2StudentIds(new Set());
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      if (reqId === fetchSeqRef.current) {
        setCanManageFromApi(null);
        setPermissionMode('ERROR');
        setAllocationError('Network error loading batch allocation permissions. Please retry.');
        toast.error('Failed to load lab batch data.');
      }
    } finally {
      if (validSignal) {
        validSignal.removeEventListener('abort', onExternalAbort);
      }
      if (!controller.signal.aborted && reqId === fetchSeqRef.current) {
        setLoadingAllocation(false);
      }
    }
  }, [selectedAcademicYear, selectedBranch, selectedSemester, selectedSubject]);

  useEffect(() => {
    if (initializingFilters || loadingSubjects || subjectsError) return;
    if (!selectedAcademicYear || !selectedBranch || !selectedSemester || !selectedSubject) return;

    const subjectMatchesScope = availableSubjects.some(
      s =>
        s.subject_code === selectedSubject &&
        normalizeBranchCode(s.branch) === normalizeBranchCode(selectedBranch) &&
        Number(s.semester) === Number(selectedSemester)
    );
    if (!subjectMatchesScope) return;

    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchAllocation(controller.signal);
    return () => {
      controller.abort();
    };
  }, [
    initializingFilters,
    loadingSubjects,
    subjectsError,
    availableSubjects,
    selectedAcademicYear,
    selectedBranch,
    selectedSemester,
    selectedSubject,
    fetchAllocation,
  ]);

  const handleBranchChange = (nextBranch) => {
    const norm = normalizeBranchCode(nextBranch);
    pendingUrlSubjectRef.current = '';
    setUnavailableSubjectNotice('');
    activeSelectionRef.current = {
      branch: norm,
      semester: Number(selectedSemester),
      academicYear: selectedAcademicYear,
      subject: selectedSubjectRef.current
    };
    resetAllocationTransientState();
    setSelectedBranch(norm);
  };

  const handleSemesterChange = (nextSem) => {
    const semNum = Number(nextSem);
    pendingUrlSubjectRef.current = '';
    setUnavailableSubjectNotice('');
    activeSelectionRef.current = {
      branch: normalizeBranchCode(selectedBranch),
      semester: semNum,
      academicYear: selectedAcademicYear,
      subject: selectedSubjectRef.current
    };
    resetAllocationTransientState();
    setSelectedSemester(semNum);
  };

  const handleAcademicYearChange = (nextYear) => {
    pendingUrlSubjectRef.current = '';
    setUnavailableSubjectNotice('');
    activeSelectionRef.current = {
      branch: normalizeBranchCode(selectedBranch),
      semester: Number(selectedSemester),
      academicYear: nextYear,
      subject: selectedSubjectRef.current
    };
    resetAllocationTransientState();
    setSelectedAcademicYear(nextYear);
  };

  const handleSubjectChange = (nextSub) => {
    pendingUrlSubjectRef.current = '';
    setUnavailableSubjectNotice('');
    selectedSubjectRef.current = nextSub;
    activeSelectionRef.current = {
      branch: normalizeBranchCode(selectedBranch),
      semester: Number(selectedSemester),
      academicYear: selectedAcademicYear,
      subject: nextSub
    };
    resetAllocationTransientState();
    setSelectedSubject(nextSub);
  };

  // Apply Range Preview (both batches or single batch preview)
  const handleApplyRange = async (scope = 'both') => {
    if (isReadOnly) {
      return toast.error('Allocation is read-only or locked for the current academic period.');
    }
    if (scope === 1 && !batch1Range.trim()) {
      return toast.error('Please enter a Batch 1 range (e.g. R1-R30 or L1-L5).');
    }
    if (scope === 2 && !batch2Range.trim()) {
      return toast.error('Please enter a Batch 2 range (e.g. R31-R66 or L6-L10).');
    }
    if (scope === 'both' && !batch1Range.trim() && !batch2Range.trim()) {
      return toast.error('Please enter at least one batch range (e.g. R1-R30 or L1-L10).');
    }

    setPreviewError('');
    setPreviewWarnings([]);
    setLoadingAllocation(true);
    try {
      const payload = {
        academic_year: selectedAcademicYear,
        branch: selectedBranch,
        semester: selectedSemester,
        subject_code: selectedSubject,
        batch_1_range: scope === 2 ? '' : batch1Range,
        batch_2_range: scope === 1 ? '' : batch2Range
      };
      const res = await fetch('/api/staff/hod/lab-batches/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (res.ok && json.data) {
        if (scope === 1) {
          const nextB1 = new Set((json.data.batch_1_students || []).map(s => s.id));
          const conflictId = Array.from(nextB1).find(id => batch2StudentIds.has(id));
          if (conflictId) {
            const st = (json.data.batch_1_students || []).find(s => s.id === conflictId);
            const msg = `Overlap detected: ${st?.roll_no || conflictId} is already in Batch 2.`;
            setPreviewError(msg);
            toast.error(msg);
            return;
          }
          setBatch1StudentIds(nextB1);
          setPreviewWarnings(json.data.warnings || []);
          toast.success(`Batch 1 preview resolved ${nextB1.size} students.`);
        } else if (scope === 2) {
          const nextB2 = new Set((json.data.batch_2_students || []).map(s => s.id));
          const conflictId = Array.from(nextB2).find(id => batch1StudentIds.has(id));
          if (conflictId) {
            const st = (json.data.batch_2_students || []).find(s => s.id === conflictId);
            const msg = `Overlap detected: ${st?.roll_no || conflictId} is already in Batch 1.`;
            setPreviewError(msg);
            toast.error(msg);
            return;
          }
          setBatch2StudentIds(nextB2);
          setPreviewWarnings(json.data.warnings || []);
          toast.success(`Batch 2 preview resolved ${nextB2.size} students.`);
        } else {
          const b1Ids = new Set((json.data.batch_1_students || []).map(s => s.id));
          const b2Ids = new Set((json.data.batch_2_students || []).map(s => s.id));
          setBatch1StudentIds(b1Ids);
          setBatch2StudentIds(b2Ids);
          setPreviewWarnings(json.data.warnings || []);
          toast.success(`Preview applied: Batch 1 (${b1Ids.size}), Batch 2 (${b2Ids.size}), Unallocated (${json.data.unallocated_count})`);
        }
      } else {
        const errMsg = json.error || 'Failed to calculate batch ranges.';
        setPreviewError(errMsg);
        toast.error(errMsg);
      }
    } catch (_e) {
      toast.error('Error applying ranges. Please check format.');
    } finally {
      setLoadingAllocation(false);
    }
  };

  // Quick 50/50 Split
  const handleSplitEvenly = () => {
    if (isReadOnly) {
      return toast.error('Allocation is read-only or locked for the current academic period.');
    }
    if (allStudents.length === 0) return;
    const mid = Math.ceil(allStudents.length / 2);
    const b1 = new Set();
    const b2 = new Set();
    allStudents.forEach((st, idx) => {
      if (idx < mid) b1.add(st.id);
      else b2.add(st.id);
    });
    setBatch1StudentIds(b1);
    setBatch2StudentIds(b2);
    toast.success(`Split evenly: Batch 1 (${b1.size} students), Batch 2 (${b2.size} students)`);
  };

  // Move student to specific batch
  const handleMoveStudent = (studentId, targetBatch) => {
    if (isReadOnly) return;
    setBatch1StudentIds(prev => {
      const next = new Set(prev);
      if (targetBatch === 1) next.add(studentId);
      else next.delete(studentId);
      return next;
    });
    setBatch2StudentIds(prev => {
      const next = new Set(prev);
      if (targetBatch === 2) next.add(studentId);
      else next.delete(studentId);
      return next;
    });
  };

  // Save Allocation (Draft or Publish)
  const handleSave = async (autoPublish = false) => {
    if (!canManageCurrent) {
      return toast.error('Only the faculty member assigned to this practical subject can configure or publish batches.');
    }
    if (isPublishedLocked) {
      return toast.error('Batch membership is locked for the current academic period and cannot be edited or transferred.');
    }
    if (!selectedSubject) return toast.error('Please select a subject.');
    if (batch1StudentIds.size === 0 && batch2StudentIds.size === 0) {
      return toast.error('Cannot save empty batch allocation. Assign at least one student.');
    }

    setSaving(true);
    try {
      const res = await fetch('/api/staff/hod/lab-batches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          academic_year: selectedAcademicYear,
          branch: selectedBranch,
          semester: Number(selectedSemester),
          subject_code: selectedSubject,
          batch_1_name: batch1Name || 'Batch 1',
          batch_2_name: batch2Name || 'Batch 2',
          batch_1_student_ids: Array.from(batch1StudentIds),
          batch_2_student_ids: Array.from(batch2StudentIds),
          change_reason: changeReason || null,
          auto_publish: autoPublish
        })
      });

      const json = await res.json();
      if (res.ok) {
        toast.success(autoPublish ? 'Lab batch allocation published successfully!' : 'Draft allocation saved.');
        setChangeReason('');
        fetchAllocation();
      } else {
        toast.error(json.error || 'Failed to save batch allocation.');
      }
    } catch (_e) {
      toast.error('Server connection error. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  if (!isAuthorized) {
    return (
      <div className="p-8 text-center text-slate-600">
        <p>You are not authorized to view or edit lab batch allocations.</p>
      </div>
    );
  }

  const batch1Students = allStudents.filter(s => batch1StudentIds.has(s.id));
  const batch2Students = allStudents.filter(s => batch2StudentIds.has(s.id));
  const unallocatedStudents = allStudents.filter(s => !batch1StudentIds.has(s.id) && !batch2StudentIds.has(s.id));
  const selectedSubjectMeta = availableSubjects.find(s => s.subject_code === selectedSubject) || null;
  const resolvedAssignedFacultyName =
    (assignedFacultyList.length > 0
      ? assignedFacultyList.map(f => f?.name).filter(Boolean).join(', ')
      : null) ||
    assignedFacultyInfo?.name ||
    (canManageCurrent ? resolvedStaff?.name : null) ||
    'Not resolved';
  const allocationStatusLabel = allocationData?.status || (selectedSubject ? 'DRAFT' : 'UNCONFIGURED');

  return (
    <div className="w-full max-w-6xl mx-auto space-y-6 text-sm pb-12">
      {/* Back button */}
      <div>
        <button
          onClick={() => router.push('/staff/faculty/time-table')}
          className="text-[#0b3578] hover:underline font-medium text-xs cursor-pointer flex items-center gap-1"
        >
          <ArrowLeft size={14} /> Back to Timetables
        </button>
      </div>

      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-800">
              {selectedSubject ? `Lab Batch Allocation — ${selectedSubject}` : 'Lab Batch Allocations'}
            </h1>
            {allocationData?.status === 'PUBLISHED' && (
              <span className="bg-emerald-100 text-emerald-800 text-xs px-2.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-1">
                <Lock size={12} /> PUBLISHED (v{allocationData.version})
              </span>
            )}
            {(!allocationData || allocationData?.status === 'DRAFT') && selectedSubject && (
              <span className="bg-amber-100 text-amber-800 text-xs px-2.5 py-0.5 rounded-full font-semibold">
                {allocationData ? `DRAFT (v${allocationData.version})` : 'DRAFT'}
              </span>
            )}
            {allocationData?.status === 'ARCHIVED' && (
              <span className="bg-slate-200 text-slate-700 text-xs px-2.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-1">
                <Lock size={12} /> ARCHIVED (v{allocationData.version})
              </span>
            )}
          </div>
          {selectedSubject && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 mt-1.5">
              <span><strong>Branch:</strong> {selectedBranch}</span>
              <span><strong>Semester:</strong> {selectedSemester}</span>
              <span><strong>Academic Year:</strong> {selectedAcademicYear || '—'}</span>
              <span>
                <strong>Laboratory Subject:</strong>{' '}
                {selectedSubjectMeta?.subject_name ? `${selectedSubjectMeta.subject_name} (${selectedSubject})` : selectedSubject}
              </span>
              <span><strong>Assigned faculty:</strong> {resolvedAssignedFacultyName}</span>
              <span><strong>Allocation status:</strong> {allocationStatusLabel}</span>
            </div>
          )}
          <p className="text-slate-500 text-xs mt-1">
            Assigned practical faculty configure independent two-batch rosters (Batch 1 &amp; Batch 2) for the academic period.
          </p>
        </div>

        {/* Global Save Actions — hidden for administrative observers */}
        {canManageCurrent && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleSave(false)}
              disabled={saving || loadingAllocation || isReadOnly}
              className="px-3.5 py-2 bg-white text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 font-medium text-xs transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Save size={14} />
              <span>Save Draft</span>
            </button>
            <button
              type="button"
              onClick={() => handleSave(true)}
              disabled={saving || loadingAllocation || isReadOnly}
              className="px-4 py-2 bg-[#0b3578] text-white rounded-lg hover:bg-blue-900 font-medium text-xs transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Send size={14} />
              <span>Publish Allocation</span>
            </button>
          </div>
        )}
      </header>

      {/* Period Immutability & Ownership Notices */}
      {isPublishedLocked && (
        <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 flex items-start gap-3 text-emerald-950">
          <Lock size={18} className="text-emerald-700 shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <p className="font-bold">Published batch allocation is locked until the semester ends.</p>
            <p className="mt-1">
              {selectedAcademicYear} • Semester {selectedSemester} ({selectedBranch} — {selectedSubject}): Student membership in Batch 1 and Batch 2 is immutable for this academic period. {periodEnded ? 'This semester has ended; a fresh allocation can now be prepared for the next eligible semester.' : 'Mid-semester edits, swaps, and reassignments are disabled.'}
            </p>
          </div>
        </div>
      )}

      {permissionMode === 'ADMINISTRATIVE_OVERSIGHT' && selectedSubject && !allocationError && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-3 text-amber-950">
          <ShieldAlert size={18} className="text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <p className="font-bold">Administrative Oversight Mode — Read-Only</p>
            <p className="mt-1">
              Only the faculty member officially assigned to teach <strong>{selectedSubject}</strong> ({selectedBranch} Sem {selectedSemester}, {selectedAcademicYear}) may create, modify, or publish its batch allocation. Administrative oversight permits inspection of current rosters and allocation history only.
            </p>
          </div>
        </div>
      )}

      {(permissionMode === 'UNAUTHORIZED' || permissionMode === 'ERROR') && selectedSubject && (
        <div className="bg-red-50 border border-red-300 rounded-xl p-4 flex items-start justify-between gap-3 text-red-950">
          <div className="flex items-start gap-3">
            <AlertCircle size={18} className="text-red-700 shrink-0 mt-0.5" />
            <div className="text-xs leading-relaxed">
              <p className="font-bold">
                {permissionMode === 'UNAUTHORIZED'
                  ? 'Unauthorized Subject Access'
                  : 'Unable to Load Allocation Permissions'}
              </p>
              <p className="mt-1">{allocationError}</p>
            </div>
          </div>
          {permissionMode === 'ERROR' && (
            <button
              type="button"
              onClick={() => fetchAllocation()}
              className="px-3 py-1.5 bg-white border border-red-300 text-red-800 rounded-md text-xs font-semibold hover:bg-red-100 shrink-0 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Subject Loading Error / Unavailable Subject Feedback */}
      {subjectsError && (
        <div className="bg-red-50 border border-red-300 rounded-xl p-4 flex items-start justify-between gap-3 text-red-950">
          <div className="flex items-start gap-3">
            <AlertCircle size={18} className="text-red-700 shrink-0 mt-0.5" />
            <div className="text-xs leading-relaxed">
              <p className="font-bold">Unable to Load Subjects</p>
              <p className="mt-1">{subjectsError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (assignmentsError) {
                runInitialization({ isRetry: true });
              } else {
                fetchSubjects();
              }
            }}
            className="px-3 py-1.5 bg-white border border-red-300 text-red-800 rounded-md text-xs font-semibold hover:bg-red-100 shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {!subjectsError && unavailableSubjectNotice && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-3 text-amber-950">
          <AlertCircle size={18} className="text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <p className="font-bold">Requested Subject Not Available</p>
            <p className="mt-1">{unavailableSubjectNotice}</p>
          </div>
        </div>
      )}

      {/* Academic Context Selector Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Branch</label>
          <select
            aria-label="Branch"
            value={selectedBranch}
            onChange={(e) => handleBranchChange(e.target.value)}
            disabled={initializingFilters}
            className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs font-medium text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100"
          >
            {!selectedBranch && (
              <option value="">{initializingFilters ? 'Loading...' : 'Select Branch'}</option>
            )}
            {branches.map(b => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Semester</label>
          <select
            aria-label="Semester"
            value={selectedSemester}
            onChange={(e) => handleSemesterChange(e.target.value)}
            disabled={initializingFilters}
            className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs font-medium text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100"
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map(s => (
              <option key={s} value={s}>Semester {s}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Academic Year</label>
          <input
            aria-label="Academic Year"
            type="text"
            value={selectedAcademicYear}
            onChange={(e) => handleAcademicYearChange(e.target.value)}
            placeholder="e.g. 2026-27"
            className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs font-medium text-slate-800 outline-none focus:border-[#0b3578]"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Laboratory Subject</label>
          <select
            aria-label="Laboratory Subject"
            value={selectedSubject}
            onChange={(e) => handleSubjectChange(e.target.value)}
            disabled={initializingFilters || loadingSubjects || !!subjectsError || availableSubjects.length === 0}
            className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs font-medium text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100"
          >
            {initializingFilters || loadingSubjects ? (
              <option value="">Loading subjects...</option>
            ) : subjectsError ? (
              <option value="">Unable to load subjects</option>
            ) : availableSubjects.length === 0 ? (
              <option value="">No subjects found</option>
            ) : (
              <>
                <option value="">Select Laboratory Subject...</option>
                {availableSubjects.map(s => (
                  <option key={s.subject_code} value={s.subject_code}>
                    {s.subject_name ? `${s.subject_name} (${s.subject_code})` : s.subject_code}
                  </option>
                ))}
              </>
            )}
          </select>
        </div>
      </div>

      {/* Auto-Allocation Range & Quick Tools — shown ONLY for assigned faculty */}
      {canManageCurrent && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Users size={16} className="text-[#0b3578]" />
                <span className="font-bold text-xs uppercase tracking-wider text-slate-700">Batch Names &amp; Roll-Number Range Configuration</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Use <code className="font-mono bg-white px-1 border rounded">R1-R30</code> for Regular rolls (<code className="font-mono">YY567TBBSS</code>) and <code className="font-mono bg-white px-1 border rounded">L1-L10</code> for Lateral-entry rolls (<code className="font-mono">YY567BBSSL</code>) to prevent serial <code className="font-mono">01</code> collisions. Range previews resolve explicit student IDs before saving.
              </p>
            </div>
            <button
              type="button"
              onClick={handleSplitEvenly}
              disabled={isReadOnly}
              className="text-xs text-blue-700 hover:text-blue-900 font-semibold underline cursor-pointer flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            >
              <ArrowRightLeft size={13} /> Split Cohort 50 / 50 Evenly
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Batch 1 Name</label>
              <input
                type="text"
                value={batch1Name}
                onChange={(e) => setBatch1Name(e.target.value)}
                disabled={isReadOnly}
                placeholder="Batch 1"
                className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100 disabled:cursor-not-allowed"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Batch 2 Name</label>
              <input
                type="text"
                value={batch2Name}
                onChange={(e) => setBatch2Name(e.target.value)}
                disabled={isReadOnly}
                placeholder="Batch 2"
                className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100 disabled:cursor-not-allowed"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Batch 1 Range (e.g. R1-R30, L1-L5)</label>
              <input
                type="text"
                value={batch1Range}
                onChange={(e) => setBatch1Range(e.target.value)}
                disabled={isReadOnly}
                placeholder="e.g. R1-R30 or R1-R25, L1-L5"
                className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100 disabled:cursor-not-allowed"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Batch 2 Range (e.g. R31-R66, L6-L10)</label>
              <input
                type="text"
                value={batch2Range}
                onChange={(e) => setBatch2Range(e.target.value)}
                disabled={isReadOnly}
                placeholder="e.g. R31-R66 or L1-L10"
                className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100 disabled:cursor-not-allowed"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleApplyRange(1)}
                disabled={loadingAllocation || isReadOnly}
                className="flex-1 py-2 px-2.5 bg-blue-50 text-[#0b3578] border border-blue-200 hover:bg-blue-100 rounded-md font-semibold text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Preview Batch 1
              </button>
              <button
                type="button"
                onClick={() => handleApplyRange(2)}
                disabled={loadingAllocation || isReadOnly}
                className="flex-1 py-2 px-2.5 bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 rounded-md font-semibold text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Preview Batch 2
              </button>
              <button
                type="button"
                onClick={() => handleApplyRange('both')}
                disabled={loadingAllocation || isReadOnly}
                className="w-full py-2 bg-blue-100 text-[#0b3578] hover:bg-blue-200 rounded-md font-semibold text-xs transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RefreshCw size={13} className={loadingAllocation ? 'animate-spin' : ''} />
                Calculate &amp; Preview Both Ranges
              </button>
            </div>
          </div>

          {previewError && (
            <div className="bg-red-50 border border-red-200 rounded-md p-2.5 text-xs text-red-800 font-medium">
              {previewError}
            </div>
          )}

          {previewWarnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-md p-2.5 text-xs text-amber-900 space-y-1">
              {previewWarnings.map((w, idx) => (
                <p key={idx}>{w}</p>
              ))}
            </div>
          )}

          {/* Change reason input */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Allocation Note (Optional before publishing)</label>
            <input
              type="text"
              value={changeReason}
              onChange={(e) => setChangeReason(e.target.value)}
              disabled={isReadOnly}
              placeholder="e.g. Semester initial Batch 1 / Batch 2 split per lab terminal capacity"
              className="w-full bg-white border border-slate-300 rounded-md p-2 text-xs text-slate-800 outline-none focus:border-[#0b3578] disabled:bg-slate-100 disabled:cursor-not-allowed"
            />
          </div>
        </div>
      )}

      {/* Cohort Summary Badges */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-center">
        <div className="bg-white border border-slate-200 rounded-lg p-3 shadow-sm">
          <p className="text-[10px] uppercase font-bold text-slate-400">Total Cohort</p>
          <p className="text-xl font-bold text-slate-800 mt-0.5">{allStudents.length}</p>
        </div>
        <div className="bg-blue-50/60 border border-blue-200 rounded-lg p-3 shadow-sm">
          <p className="text-[10px] uppercase font-bold text-blue-700">Batch 1 Enrolled</p>
          <p className="text-xl font-bold text-blue-900 mt-0.5">{batch1Students.length}</p>
        </div>
        <div className="bg-emerald-50/60 border border-emerald-200 rounded-lg p-3 shadow-sm">
          <p className="text-[10px] uppercase font-bold text-emerald-700">Batch 2 Enrolled</p>
          <p className="text-xl font-bold text-emerald-900 mt-0.5">{batch2Students.length}</p>
        </div>
        <div className={`border rounded-lg p-3 shadow-sm ${unallocatedStudents.length > 0 ? 'bg-amber-50/60 border-amber-200' : 'bg-slate-50 border-slate-200'}`}>
          <p className="text-[10px] uppercase font-bold text-slate-500">Unallocated</p>
          <p className={`text-xl font-bold mt-0.5 ${unallocatedStudents.length > 0 ? 'text-amber-700' : 'text-slate-600'}`}>
            {unallocatedStudents.length}
          </p>
        </div>
      </div>

      {/* Tri-Column Student Allocation Board */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Batch 1 Column */}
        <div className="bg-white border-2 border-blue-200 rounded-xl overflow-hidden shadow-sm flex flex-col max-h-[600px]">
          <div className="bg-blue-50/80 px-4 py-3 border-b border-blue-100 flex items-center justify-between">
            <div>
              <span className="font-bold text-xs uppercase tracking-wider text-blue-900">{batch1Name || 'Batch 1'}</span>
              <span className="ml-2 text-xs font-semibold text-blue-600">({batch1Students.length})</span>
            </div>
          </div>
          <div className="p-3 overflow-y-auto space-y-2 flex-1 divide-y divide-slate-100">
            {batch1Students.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-8">No students assigned to Batch 1</p>
            ) : (
              batch1Students.map((st) => (
                <div key={st.id} className="pt-2 first:pt-0 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-bold text-slate-800">{st.roll_no}</p>
                    <p className="text-[11px] text-slate-500 truncate">{st.name}</p>
                  </div>
                  {!isReadOnly && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleMoveStudent(st.id, 2)}
                        className="px-2 py-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded border border-emerald-200 cursor-pointer"
                        title="Move to Batch 2"
                      >
                        &rarr; B2
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveStudent(st.id, 0)}
                        className="px-1.5 py-1 text-[10px] font-semibold text-slate-500 hover:text-red-600 rounded cursor-pointer"
                        title="Unassign"
                      >
                        &times;
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Batch 2 Column */}
        <div className="bg-white border-2 border-emerald-200 rounded-xl overflow-hidden shadow-sm flex flex-col max-h-[600px]">
          <div className="bg-emerald-50/80 px-4 py-3 border-b border-emerald-100 flex items-center justify-between">
            <div>
              <span className="font-bold text-xs uppercase tracking-wider text-emerald-900">{batch2Name || 'Batch 2'}</span>
              <span className="ml-2 text-xs font-semibold text-emerald-600">({batch2Students.length})</span>
            </div>
          </div>
          <div className="p-3 overflow-y-auto space-y-2 flex-1 divide-y divide-slate-100">
            {batch2Students.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-8">No students assigned to Batch 2</p>
            ) : (
              batch2Students.map((st) => (
                <div key={st.id} className="pt-2 first:pt-0 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-bold text-slate-800">{st.roll_no}</p>
                    <p className="text-[11px] text-slate-500 truncate">{st.name}</p>
                  </div>
                  {!isReadOnly && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleMoveStudent(st.id, 1)}
                        className="px-2 py-1 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 cursor-pointer"
                        title="Move to Batch 1"
                      >
                        &larr; B1
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveStudent(st.id, 0)}
                        className="px-1.5 py-1 text-[10px] font-semibold text-slate-500 hover:text-red-600 rounded cursor-pointer"
                        title="Unassign"
                      >
                        &times;
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Unallocated Column */}
        <div className="bg-white border-2 border-slate-200 rounded-xl overflow-hidden shadow-sm flex flex-col max-h-[600px]">
          <div className="bg-slate-100 px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <span className="font-bold text-xs uppercase tracking-wider text-slate-700">Unallocated</span>
              <span className="ml-2 text-xs font-semibold text-slate-500">({unallocatedStudents.length})</span>
            </div>
          </div>
          <div className="p-3 overflow-y-auto space-y-2 flex-1 divide-y divide-slate-100">
            {unallocatedStudents.length === 0 ? (
              <div className="text-center py-8">
                <CheckCircle size={20} className="text-emerald-500 mx-auto mb-1" />
                <p className="text-xs text-slate-500 font-medium">All students allocated!</p>
              </div>
            ) : (
              unallocatedStudents.map((st) => (
                <div key={st.id} className="pt-2 first:pt-0 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-xs font-bold text-slate-700">{st.roll_no}</p>
                    <p className="text-[11px] text-slate-500 truncate">{st.name}</p>
                  </div>
                  {!isReadOnly && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleMoveStudent(st.id, 1)}
                        className="px-2 py-1 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 cursor-pointer"
                      >
                        + B1
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveStudent(st.id, 2)}
                        className="px-2 py-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded border border-emerald-200 cursor-pointer"
                      >
                        + B2
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Allocation History Panel (Administrative Oversight & Audit Visibility) */}
      {(allocationHistory.versions?.length > 0 || allocationHistory.audit_logs?.length > 0) && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
            <History size={15} className="text-[#0b3578]" />
            <span>Allocation Version &amp; Audit History</span>
          </div>
          {allocationHistory.versions?.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {allocationHistory.versions.map((v) => (
                <div key={v.id} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs flex items-center gap-2">
                  <span className="font-semibold text-slate-800">v{v.version}</span>
                  <span className="font-medium text-slate-600">{v.status}</span>
                </div>
              ))}
            </div>
          )}
          {allocationHistory.audit_logs?.length > 0 && (
            <div className="divide-y divide-slate-100 text-xs">
              {allocationHistory.audit_logs.map((log) => (
                <div key={log.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-slate-600">
                  <span>
                    <strong className="text-slate-800">{log.action}</strong> (v{log.version})
                    {log.reason ? ` — ${log.reason}` : ''}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Staff #{log.performed_by_staff_id}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
