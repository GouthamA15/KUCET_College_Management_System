'use client';

import { 
  createContext, 
  useContext, 
  useState, 
  useEffect, 
  useCallback, 
  useRef, 
  useMemo 
} from 'react';
import toast from 'react-hot-toast';
import { 
  savePendingAttendance, 
  getPendingAttendance, 
  deletePendingAttendance,
  updatePendingAttendance,
  saveAttendanceDraft,
  getAttendanceDraft,
  getLatestAttendanceDraft,
  clearAttendanceDraft,
  requestBackgroundSync
} from '@/lib/idb-attendance';
import RealtimeListener from '@/components/RealtimeListener';

const FacultyAttendanceContext = createContext(null);

export function FacultyAttendanceProvider({ assignment, children }) {
  const [selectedDate, setSelectedDate] = useState(null);
  const [selectedSession, setSelectedSession] = useState(1);
  const [selectedBatch, setSelectedBatch] = useState(0); // 0 = Whole Class, 1 = Batch 1, 2 = Batch 2
  const [baseStudents, setBaseStudents] = useState([]);
  const [attendanceStatusMap, setAttendanceStatusMap] = useState({});
  const [currentTopicCovered, setCurrentTopicCovered] = useState('');
  const [isDraftDirty, setIsDraftDirty] = useState(false);

  const isLabSubject = useMemo(() => {
    if (assignment?.subject_type) {
      return String(assignment.subject_type).toLowerCase() === 'lab';
    }
    const code = String(assignment?.subject_code || '').toUpperCase();
    const name = String(assignment?.subject_name || '').toLowerCase();
    return code.endsWith('L') || code.endsWith('LAB') || name.includes('lab') || name.includes('practical');
  }, [assignment]);

  const [batchAllocationMeta, setBatchAllocationMeta] = useState(null);
  const [loadedBatchScope, setLoadedBatchScope] = useState(null);
  const isBatchBlocked = Boolean(
    isLabSubject && selectedBatch > 0 && batchAllocationMeta && batchAllocationMeta.batch_configured === false
  );

  const [existingSessionsForSelectedDate, setExistingSessionsForSelectedDate] = useState([]);
  const [dayInfo, setDayInfo] = useState(null);
  const [dateValidation, setDateValidation] = useState({
    isValid: false,
    message: 'Select a WORKING day from the academic calendar.',
  });
  const [loading, setLoading] = useState(true);
  const [statusLoading, setStatusLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [updatingStudentIds, setUpdatingStudentIds] = useState(new Set());
  const updatingStudentsRef = useRef(new Set());
  const attendanceCacheRef = useRef({});
  const studentsSeqRef = useRef(0);
  const studentsAbortRef = useRef(null);
  const sessionSeqRef = useRef(0);
  const sessionAbortRef = useRef(null);
  const statusSeqRef = useRef(0);
  const statusAbortRef = useRef(null);
  const selectedDateRef = useRef(selectedDate);
  const selectedBatchRef = useRef(selectedBatch);
  useEffect(() => {
    selectedDateRef.current = selectedDate;
    selectedBatchRef.current = selectedBatch;
  }, [selectedDate, selectedBatch]);
  const [activeSession, setActiveSession] = useState(null);
  const [verifiedStudentIds, setVerifiedStudentIds] = useState(new Set());
  const [pendingSyncs, setPendingSyncs] = useState([]);
  const [topicModalSession, setTopicModalSession] = useState(null);
  const [reusedSessionInfo, setReusedSessionInfo] = useState(null);
  const autoSaveTimerRef = useRef(null);

  const isRosterReady = Boolean(
    assignment?.id &&
    !loading &&
    loadedBatchScope &&
    Number(loadedBatchScope.assignmentId) === Number(assignment.id) &&
    Number(loadedBatchScope.batch) === Number(selectedBatch)
  );

  // --- ACTIONS (useCallback) ---

  const fetchBaseStudents = useCallback(async () => {
    if (!assignment?.id) {
      setLoading(false);
      return;
    }
    if (studentsAbortRef.current) {
      studentsAbortRef.current.abort();
      studentsAbortRef.current = null;
    }
    const controller = new AbortController();
    studentsAbortRef.current = controller;
    const reqId = ++studentsSeqRef.current;
    const reqAssignmentId = assignment.id;
    const reqBatch = selectedBatch;

    setLoading(true);
    setBaseStudents([]);
    setBatchAllocationMeta(null);
    setLoadedBatchScope(null);

    try {
      const batchParam = reqBatch > 0 ? `&batch=${reqBatch}` : '';
      const url = `/api/staff/faculty/students?assignment_id=${reqAssignmentId}&base=1${batchParam}`;
      const res = await fetch(url, { signal: controller.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch students');

      if (
        controller.signal.aborted ||
        reqId !== studentsSeqRef.current ||
        Number(selectedBatchRef.current) !== Number(reqBatch)
      ) {
        return;
      }

      if (data?.meta?.batch_number !== undefined && Number(data.meta.batch_number) !== Number(reqBatch)) {
        return;
      }

      const base = (data.data || []).map((s) => ({
        id: s.id,
        roll_no: s.roll_no,
        name: s.name,
        pfp: s.pfp || null,
      }));
      setBaseStudents(base);
      setBatchAllocationMeta(data.meta || null);
      setLoadedBatchScope({ assignmentId: reqAssignmentId, batch: reqBatch });
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted) return;
      if (reqId === studentsSeqRef.current) {
        setBaseStudents([]);
        setBatchAllocationMeta(null);
        setLoadedBatchScope(null);
        toast.error(error.message);
      }
    } finally {
      if (!controller.signal.aborted && reqId === studentsSeqRef.current) {
        setLoading(false);
      }
    }
  }, [assignment, selectedBatch]);

  const fetchActiveSession = useCallback(async () => {
    if (!assignment?.id) return;
    if (sessionAbortRef.current) {
      sessionAbortRef.current.abort();
      sessionAbortRef.current = null;
    }
    const controller = new AbortController();
    sessionAbortRef.current = controller;
    const reqId = ++sessionSeqRef.current;
    const reqBatch = selectedBatch;
    try {
      const batchParam = reqBatch > 0 ? `&batch=${reqBatch}` : '';
      const res = await fetch(`/api/staff/faculty/attendance/session?assignment_id=${assignment.id}${batchParam}`, {
        signal: controller.signal,
      });
      const json = await res.json();
      if (
        controller.signal.aborted ||
        reqId !== sessionSeqRef.current ||
        Number(selectedBatchRef.current) !== Number(reqBatch)
      ) {
        return;
      }
      if (res.ok && json.active) {
        setActiveSession(json.session);
      } else {
        setActiveSession(null);
      }
    } catch (e) {
      if (e?.name === 'AbortError' || controller.signal.aborted) return;
      console.error('Failed to fetch active session:', e);
    }
  }, [assignment, selectedBatch]);

  const fetchAttendanceStatus = useCallback(async (forcedDate, forcedSession, bypassCache = false) => {
    if (!assignment?.id) return;

    const dateToUse = forcedDate || selectedDate;
    const sessionToUse = forcedSession || selectedSession;
    const reqBatch = selectedBatch;

    if (!dateToUse && !activeSession) return;

    const cacheKey = `${assignment.id}-${dateToUse}-${sessionToUse}-B${reqBatch}`;
    if (!bypassCache && !activeSession && dateToUse && attendanceCacheRef.current[cacheKey]) {
      const cached = attendanceCacheRef.current[cacheKey];
      setAttendanceStatusMap(cached.statusMap || {});
      setExistingSessionsForSelectedDate(cached.sessions || []);
      if (cached.topicCovered) {
        setCurrentTopicCovered(cached.topicCovered);
      }
      return;
    }

    if (statusAbortRef.current) {
      statusAbortRef.current.abort();
      statusAbortRef.current = null;
    }
    const controller = new AbortController();
    statusAbortRef.current = controller;
    const reqId = ++statusSeqRef.current;

    if (dateToUse) setStatusLoading(true);
    try {
      let url = `/api/staff/faculty/attendance/status?assignment_id=${assignment.id}&batch=${reqBatch}`;
      if (dateToUse) url += `&date=${encodeURIComponent(dateToUse)}&session=${encodeURIComponent(sessionToUse)}`;
      
      const res = await fetch(url, { signal: controller.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch attendance status');

      if (
        controller.signal.aborted ||
        reqId !== statusSeqRef.current ||
        Number(selectedBatchRef.current) !== Number(reqBatch) ||
        (data.batch_number !== undefined && Number(data.batch_number) !== Number(reqBatch))
      ) {
        return;
      }

      const verifiedIds = new Set((data.verified_ids || []).map(Number));
      setVerifiedStudentIds(verifiedIds);

      const topicFromApi = data.topic_covered || '';
      setCurrentTopicCovered(topicFromApi);

      if (dateToUse) {
        const serverStatusMap = (data.data || []).reduce((acc, r) => {
          acc[r.student_id] = r.status;
          return acc;
        }, {});

        verifiedIds.forEach(id => {
          if (!serverStatusMap[id]) serverStatusMap[id] = 'PRESENT';
        });

        const sessions = data.sessions || [];
        setAttendanceStatusMap((prev) => {
          // Only merge partial states during live verification polling for the same batch
          if (activeSession) {
            return {
              ...prev,
              ...serverStatusMap,
            };
          }
          return serverStatusMap;
        });
        setExistingSessionsForSelectedDate(sessions);

        if (!activeSession) {
          attendanceCacheRef.current[cacheKey] = {
            statusMap: serverStatusMap,
            sessions,
            topicCovered: topicFromApi,
          };
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted) return;
      if (reqId !== statusSeqRef.current) return;
      if (dateToUse) {
        // If offline or network error, attempt to load local draft
        if (!navigator.onLine || error.message?.includes('Failed to fetch') || error.message?.includes('NetworkError')) {
          try {
            const draft = await getAttendanceDraft(assignment.staff_account_id, assignment.id, dateToUse, sessionToUse, reqBatch);
            if (draft && reqId === statusSeqRef.current && Number(selectedBatchRef.current) === Number(reqBatch)) {
              if (draft.status_map) setAttendanceStatusMap(draft.status_map);
              if (draft.topic) setCurrentTopicCovered(draft.topic);
            }
          } catch (_e) {
            // Silently fall through if draft lookup fails in offline mode
          }
        } else {
          toast.error(error.message);
        }
      }
    } finally {
      if (!controller.signal.aborted && reqId === statusSeqRef.current) {
        setStatusLoading(false);
      }
    }
  }, [assignment, selectedDate, selectedSession, selectedBatch, activeSession]);

  const refreshPendingSyncs = useCallback(async () => {
    try {
      const pending = await getPendingAttendance();
      setPendingSyncs(pending || []);
    } catch (e) {
      console.error('Failed to fetch pending syncs:', e);
    }
  }, []);

  const syncOfflineAttendance = useCallback(async (idToSync = null) => {
    try {
      const allPending = await getPendingAttendance();
      const toSync = idToSync ? allPending.filter((p) => p.id === idToSync || p.client_op_id === idToSync) : allPending;

      if (toSync.length === 0) return;

      setSubmitting(true);
      toast.loading('Syncing offline attendance...', { id: 'bulk-sync' });

      const res = await fetch('/api/staff/faculty/attendance/bulk-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: toSync }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to perform bulk offline sync');

      if (data.synced_ids && data.synced_ids.length > 0) {
        for (const syncedId of data.synced_ids) {
          await deletePendingAttendance(syncedId);
        }
        toast.success(`Successfully synced ${data.synced_ids.length} offline attendance records.`, { id: 'bulk-sync' });
      }

      if (data.errors && data.errors.length > 0) {
        for (const errItem of data.errors) {
          if (errItem.id) {
            await updatePendingAttendance(errItem.id, {
              sync_status: 'FAILED',
              last_error: errItem.error
            });
          }
        }
        toast.error(`Some records failed to sync: ${data.errors[0].error}`, { id: 'bulk-sync-err' });
      }

      await refreshPendingSyncs();
      fetchAttendanceStatus(null, null, true);
    } catch (err) {
      console.error('Bulk Offline Sync Error:', err);
      toast.error(err.message || 'Failed to sync offline attendance records.', { id: 'bulk-sync' });
    } finally {
      setSubmitting(false);
    }
  }, [refreshPendingSyncs, fetchAttendanceStatus]);

  const startSession = async () => {
    if (!assignment?.id) return;
    if (isBatchBlocked) {
      toast.error(`No published Batch ${selectedBatch} allocation exists. Configure and publish batches before starting a batch session.`);
      return;
    }

    let latitude = null;
    let longitude = null;
    let _accuracy = null;

    try {
      setSubmitting(true);

      if (navigator.geolocation) {
        toast.loading('Requesting location access...', { id: 'geo-loading' });
        try {
          const pos = await new Promise((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, { 
              enableHighAccuracy: true,
              timeout: 8000,
              maximumAge: 0
            });
          });
          latitude = pos.coords.latitude;
          longitude = pos.coords.longitude;
          _accuracy = pos.coords.accuracy;
          toast.dismiss('geo-loading');
        } catch (geoErr) {
          toast.dismiss('geo-loading');
          console.warn('Geolocation failed, falling back to PIN-only:', geoErr);
          const proceed = window.confirm('GPS is blocked or unavailable (requires HTTPS on mobile). Start session with PIN-only security?');
          if (!proceed) throw new Error('Session cancelled by user.');
        }
      } else {
        const proceed = window.confirm('Your browser doesn\'t support GPS. Start session with PIN-only security?');
        if (!proceed) return;
      }

      toast.loading('Creating secure session...', { id: 'session-loading' });

      const res = await fetch('/api/staff/faculty/attendance/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_id: assignment.id,
          latitude,
          longitude,
          attendance_date: selectedDate,
          session_number: selectedSession,
          batch_number: selectedBatch
        }),
      });
      
      const json = await res.json();
      toast.dismiss('session-loading');

      if (!res.ok) throw new Error(json.error || 'Failed to start session');
      
      setActiveSession(json.session);
      toast.success('Attendance session started!');
    } catch (error) {
      toast.dismiss('geo-loading');
      toast.dismiss('session-loading');
      console.error('Start Session Error:', error);
      
      let msg = error.message;
      if (error.code === 1) msg = 'Location permission denied. Please enable location in your browser settings.';
      if (error.code === 2) msg = 'Location unavailable.';
      if (error.code === 3) msg = 'Location request timed out. Please try again.';
      
      toast.error(msg || 'Geolocation is required to start a session.');
    } finally {
      setSubmitting(false);
    }
  };

  const endSession = useCallback(async () => {
    if (!assignment?.id) return;
    try {
      setSubmitting(true);
      const batchParam = selectedBatch > 0 ? `&batch=${selectedBatch}` : '';
      const res = await fetch(`/api/staff/faculty/attendance/session?assignment_id=${assignment.id}${batchParam}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setActiveSession(null);
        toast.success('Session ended.');
      }
    } catch (_error) {
      toast.error('Failed to end session');
    } finally {
      setSubmitting(false);
    }
  }, [assignment, selectedBatch]);

  const handleManualRefresh = useCallback(() => {
    fetchAttendanceStatus(null, null, true);
  }, [fetchAttendanceStatus]);

  const setAttendanceStatus = useCallback((studentId, status) => {
    setAttendanceStatusMap((prev) => ({ ...prev, [studentId]: status }));
  }, []);

  const setBatchAttendanceStatus = useCallback((statusMapOrFn) => {
    setAttendanceStatusMap((prev) => {
      const updates = typeof statusMapOrFn === 'function' ? statusMapOrFn(prev) : statusMapOrFn;
      return { ...prev, ...updates };
    });
  }, []);

  const cycleStudentStatus = useCallback(async (studentId) => {
    if (!assignment?.id || !assignment.is_active || !selectedDate || !dateValidation?.isValid) {
      toast.error('Cannot mark attendance: Assignment is inactive or selected date is not a valid working day.');
      return;
    }
    if (!isRosterReady || loading) {
      toast.error('Roster is still loading for this batch scope.');
      return;
    }
    if (isBatchBlocked) {
      toast.error(`No published Batch ${selectedBatch} allocation exists for this subject. Configure and publish allocations first.`);
      return;
    }
    // Prevent conflicting rapid updates on the same student
    if (updatingStudentsRef.current.has(studentId)) {
      return;
    }

    const currentStatus = attendanceStatusMap[studentId] || null;
    let nextStatus = 'PRESENT';
    if (currentStatus === null || currentStatus === 'MEDICAL') nextStatus = 'PRESENT';
    else if (currentStatus === 'PRESENT') nextStatus = 'ABSENT';
    else if (currentStatus === 'ABSENT') nextStatus = 'NCC';
    else if (currentStatus === 'NCC') nextStatus = 'MEDICAL';

    // 1. Immediate optimistic UI update
    setAttendanceStatusMap((prev) => ({
      ...prev,
      [studentId]: nextStatus
    }));

    updatingStudentsRef.current.add(studentId);
    setUpdatingStudentIds(new Set(updatingStudentsRef.current));

    // 2. Prepare payload: all students in session with this student updated
    const attendanceData = baseStudents.map((s) => ({
      student_id: s.id,
      status: s.id === studentId ? nextStatus : (attendanceStatusMap[s.id] ?? 'ABSENT'),
    }));

    const cleanTopic = (typeof currentTopicCovered === 'string' && currentTopicCovered.trim().length >= 2)
      ? currentTopicCovered.trim()
      : null;

    try {
      const cacheKey = `${assignment.id}-${selectedDate}-${selectedSession}-B${selectedBatch}`;
      delete attendanceCacheRef.current[cacheKey];

      const res = await fetch('/api/staff/faculty/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_id: assignment.id,
          date: selectedDate,
          session: selectedSession,
          batch_number: selectedBatch,
          allocation_id: batchAllocationMeta?.allocation_id || null,
          topic_covered: cleanTopic,
          attendance_data: attendanceData,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update attendance status');
      }

      // Update cached session
      attendanceCacheRef.current[cacheKey] = {
        statusMap: { ...attendanceStatusMap, [studentId]: nextStatus },
        sessions: existingSessionsForSelectedDate.includes(selectedSession)
          ? existingSessionsForSelectedDate
          : [...existingSessionsForSelectedDate, selectedSession].sort((a, b) => a - b),
        topicCovered: cleanTopic,
      };

      if (!existingSessionsForSelectedDate.includes(selectedSession)) {
        setExistingSessionsForSelectedDate((prev) => 
          prev.includes(selectedSession) ? prev : [...prev, selectedSession].sort((a, b) => a - b)
        );
      }
    } catch (err) {
      console.error('[AttendanceCycleError]', err);
      // Rollback to previous status on error
      setAttendanceStatusMap((prev) => ({
        ...prev,
        [studentId]: currentStatus
      }));
      toast.error(err.message || 'Failed to persist status change. Rolled back.');
    } finally {
      updatingStudentsRef.current.delete(studentId);
      setUpdatingStudentIds(new Set(updatingStudentsRef.current));
    }
  }, [assignment, selectedDate, selectedSession, selectedBatch, batchAllocationMeta, isBatchBlocked, isRosterReady, loading, dateValidation?.isValid, attendanceStatusMap, baseStudents, currentTopicCovered, existingSessionsForSelectedDate]);

  const toggleAttendanceStatus = cycleStudentStatus;

  const confirmBulkAttendance = useCallback(async (targetStatus) => {
    if (!assignment?.id || !assignment.is_active || !selectedDate || !dateValidation?.isValid) {
      toast.error('Cannot mark attendance: Assignment is inactive or selected date is not a valid working day.');
      return;
    }
    if (!isRosterReady || loading || baseStudents.length === 0) {
      toast.error('Please wait for the roster to finish loading for the selected attendance scope.');
      return;
    }
    if (isBatchBlocked) {
      toast.error(`No published Batch ${selectedBatch} allocation exists for this subject. Configure and publish allocations first.`);
      return;
    }
    if (bulkSubmitting || submitting) return;

    if (!['PRESENT', 'ABSENT'].includes(targetStatus)) {
      toast.error('Invalid bulk attendance status.');
      return;
    }

    const previousStatusMap = { ...attendanceStatusMap };
    setBulkSubmitting(true);

    const nextStatusMap = {};
    baseStudents.forEach((s) => {
      nextStatusMap[s.id] = targetStatus;
    });

    // 1. Immediate optimistic UI update
    setAttendanceStatusMap(nextStatusMap);

    const attendanceData = baseStudents.map((s) => ({
      student_id: s.id,
      status: targetStatus,
    }));

    const cleanTopic = (typeof currentTopicCovered === 'string' && currentTopicCovered.trim().length >= 2)
      ? currentTopicCovered.trim()
      : null;

    try {
      const cacheKey = `${assignment.id}-${selectedDate}-${selectedSession}-B${selectedBatch}`;
      delete attendanceCacheRef.current[cacheKey];

      const res = await fetch('/api/staff/faculty/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_id: assignment.id,
          date: selectedDate,
          session: selectedSession,
          batch_number: selectedBatch,
          allocation_id: batchAllocationMeta?.allocation_id || null,
          topic_covered: cleanTopic,
          attendance_data: attendanceData,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Failed to mark all students as ${targetStatus}`);
      }

      toast.success(`Marked all ${baseStudents.length} students as ${targetStatus === 'PRESENT' ? 'Present' : 'Absent'}.`);

      attendanceCacheRef.current[cacheKey] = {
        statusMap: nextStatusMap,
        sessions: existingSessionsForSelectedDate.includes(selectedSession)
          ? existingSessionsForSelectedDate
          : [...existingSessionsForSelectedDate, selectedSession].sort((a, b) => a - b),
        topicCovered: cleanTopic,
      };

      if (!existingSessionsForSelectedDate.includes(selectedSession)) {
        setExistingSessionsForSelectedDate((prev) => 
          prev.includes(selectedSession) ? prev : [...prev, selectedSession].sort((a, b) => a - b)
        );
      }
    } catch (err) {
      console.error('[BulkAttendanceError]', err);
      // Rollback
      setAttendanceStatusMap(previousStatusMap);
      toast.error(err.message || 'Failed to perform bulk attendance update. Rolled back.');
      throw err;
    } finally {
      setBulkSubmitting(false);
    }
  }, [assignment, selectedDate, selectedSession, selectedBatch, batchAllocationMeta, isBatchBlocked, isRosterReady, loading, dateValidation?.isValid, bulkSubmitting, submitting, attendanceStatusMap, baseStudents, currentTopicCovered, existingSessionsForSelectedDate]);

  const setAllAttendanceStatus = useCallback((status) => {
    setAttendanceStatusMap((prev) => {
      const next = { ...prev };
      baseStudents.forEach((s) => {
        next[s.id] = status;
      });
      return next;
    });
  }, [baseStudents]);

  const clearReusedSessionInfo = useCallback(() => {
    setReusedSessionInfo(null);
  }, []);

  const applyReusedAttendance = useCallback((reusedData) => {
    if (!reusedData || !Array.isArray(reusedData.attendance_records)) return;

    const { source_session, attendance_records, missing_students = [] } = reusedData;

    setAttendanceStatusMap((prev) => {
      const next = { ...prev };
      attendance_records.forEach((rec) => {
        next[rec.student_id] = rec.status;
      });
      // For any missing students in destination roster not recorded in source session,
      // default safely to 'ABSENT' so no student remains unassigned
      missing_students.forEach((ms) => {
        if (!next[ms.id]) {
          next[ms.id] = 'ABSENT';
        }
      });
      return next;
    });

    setReusedSessionInfo({
      source_session,
      matched_count: attendance_records.length,
      missing_students,
      appliedAt: new Date().toISOString(),
    });

    setIsDraftDirty(true);

    if (missing_students.length > 0) {
      toast.success(
        `Copied attendance from ${source_session.subject_name || 'source session'} (${attendance_records.length} matched, ${missing_students.length} unrecorded defaulted to Absent). Review before saving.`,
        { duration: 6000 }
      );
    } else {
      toast.success(
        `Copied attendance from ${source_session.subject_name || 'source session'} (Session S${source_session.session_number}). Review before saving.`,
        { duration: 5000 }
      );
    }
  }, []);

  const handleSaveAttendance = useCallback(async (explicitTopic = undefined) => {
    if (!assignment?.id) return;
    if (submitting) return; // Prevent duplicate rapid submission
    
    // 1. Strict topic normalization (defends against React SyntheticMouseEvent from onClick)
    const topicToSave = typeof explicitTopic === 'string' 
      ? explicitTopic 
      : (typeof currentTopicCovered === 'string' ? currentTopicCovered : '');
    const cleanTopic = topicToSave.trim() || null;

    // 2. Pre-flight validation (Before doing ANY state mutation or rollback tracking)
    if (!selectedDate || !dateValidation?.isValid) {
      toast.error('Select a valid WORKING day from the calendar.', { id: 'attendance-save' });
      return;
    }
    if (!isRosterReady || loading || baseStudents.length === 0) {
      toast.error('Roster is still loading for this scope. Please wait before saving.', { id: 'attendance-save' });
      return;
    }
    if (isBatchBlocked) {
      toast.error(`No published Batch ${selectedBatch} allocation exists. Configure and publish allocations first.`, { id: 'attendance-save' });
      return;
    }

    const attendanceData = baseStudents.map((s) => ({
      student_id: s.id,
      status: attendanceStatusMap[s.id] ?? null,
    }));

    const missing = attendanceData.filter((a) => a.status === null);
    if (missing.length > 0) {
      toast.error(`Please set attendance status for all students. (${missing.length} remaining)`, { id: 'attendance-save' });
      return;
    }

    // 3. Rollback snapshots only for network / server-side persistence failures
    const previousStatusMap = { ...attendanceStatusMap };
    const previousActiveSession = activeSession;

    setSubmitting(true);
    toast.loading('Saving attendance...', { id: 'attendance-save' });

    try {
      const cacheKey = `${assignment.id}-${selectedDate}-${selectedSession}-B${selectedBatch}`;
      delete attendanceCacheRef.current[cacheKey];

      const res = await fetch('/api/staff/faculty/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_id: assignment.id,
          date: selectedDate,
          session: selectedSession,
          batch_number: selectedBatch,
          allocation_id: batchAllocationMeta?.allocation_id || null,
          topic_covered: cleanTopic,
          copied_from_session_id: reusedSessionInfo?.source_session?.session_id || null,
          attendance_data: attendanceData,
        }),
      }).catch(async (err) => {
        if (!navigator.onLine || err.message?.includes('Failed to fetch') || err.message?.includes('NetworkError')) {
          const payload = {
            assignment_id: assignment.id,
            subject_name: assignment.subject_name,
            date: selectedDate,
            session: selectedSession,
            batch_number: selectedBatch,
            allocation_id: batchAllocationMeta?.allocation_id || null,
            topic_covered: cleanTopic,
            copied_from_session_id: reusedSessionInfo?.source_session?.session_id || null,
            attendance_data: attendanceData,
          };
          await savePendingAttendance(payload);
          await requestBackgroundSync('sync-attendance');
          await refreshPendingSyncs();
          throw new Error('OFFLINE_SAVED');
        }
        throw err;
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save attendance');

      toast.success('Attendance saved successfully', { id: 'attendance-save' });

      if (data.topic_covered) {
        setCurrentTopicCovered(data.topic_covered);
      } else if (cleanTopic) {
        setCurrentTopicCovered(cleanTopic);
      }

      // Clear draft on successful save
      try {
        await clearAttendanceDraft(assignment.staff_account_id, assignment.id, selectedDate, selectedSession, selectedBatch);
        setIsDraftDirty(false);
      } catch (_e) {
        // Silently continue if draft cleanup fails
      }

      if (activeSession) {
        await endSession();
      }

      await fetchAttendanceStatus(selectedDate, selectedSession, true);

      // Topic Popup logic: ONLY prompt modal if topic is genuinely missing/empty!
      const effectiveTopic = data.topic_covered || cleanTopic || currentTopicCovered;
      const hasValidTopic = typeof effectiveTopic === 'string' && effectiveTopic.trim().length >= 2;

      if (!hasValidTopic) {
        setTopicModalSession({
          assignmentId: assignment.id,
          date: selectedDate,
          session: selectedSession,
          batchNumber: selectedBatch,
          initialTopic: ''
        });
      } else {
        setTopicModalSession(null);
      }
    } catch (error) {
      if (error.message === 'OFFLINE_SAVED') {
        toast.success('Offline: Attendance saved to device. It will sync automatically when you are back online.', { duration: 5000, id: 'attendance-save' });
        setActiveSession(null);
        setSubmitting(false);
        setIsDraftDirty(false);
        setTopicModalSession(null);
        return;
      }

      console.error('[AttendanceSaveRollback]', error);
      setAttendanceStatusMap(previousStatusMap);
      setActiveSession(previousActiveSession);
      
      toast.error(error.message || 'Failed to save attendance', { id: 'attendance-save' });
    } finally {
      setSubmitting(false);
    }
  }, [assignment, baseStudents, attendanceStatusMap, dateValidation?.isValid, selectedDate, selectedSession, selectedBatch, batchAllocationMeta, isBatchBlocked, isRosterReady, loading, activeSession, endSession, refreshPendingSyncs, currentTopicCovered, fetchAttendanceStatus, submitting, reusedSessionInfo]);

  const handleDeleteAttendance = useCallback(async () => {
    if (!assignment?.id) return;
    if (!selectedDate) {
      toast.error('No date selected');
      return;
    }

    const batchLabel = selectedBatch > 0 ? ` (Batch ${selectedBatch})` : '';
    if (!window.confirm(`Are you sure you want to delete attendance for Session ${selectedSession}${batchLabel} on ${selectedDate}?`)) {
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/staff/faculty/attendance?assignment_id=${assignment.id}&date=${selectedDate}&session=${selectedSession}&batch=${selectedBatch}`,
        {
          method: 'DELETE',
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete attendance');

      toast.success('Attendance deleted successfully');

      // Clear draft for this session & batch
      try {
        await clearAttendanceDraft(assignment.staff_account_id, assignment.id, selectedDate, selectedSession, selectedBatch);
        setIsDraftDirty(false);
      } catch (_e) {
        // Silently continue if draft cleanup fails
      }

      const cacheKey = `${assignment.id}-${selectedDate}-${selectedSession}-B${selectedBatch}`;
      delete attendanceCacheRef.current[cacheKey];

      await fetchAttendanceStatus(selectedDate, selectedSession, true);
      setSelectedSession(1);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSubmitting(false);
    }
  }, [assignment, fetchAttendanceStatus, selectedDate, selectedSession, selectedBatch]);

  const handleCalendarSelect = useCallback((dateStr, info) => {
    setSelectedDate(dateStr);
    if (info) {
      setDayInfo(info);
      if (info.day_type === 'WORKING') {
        setDateValidation({ isValid: true, message: null });
      } else {
        setDateValidation({
          isValid: false,
          message: `Attendance cannot be marked. Reason: ${info.day_type}`,
        });
      }
    } else {
      setDayInfo(null);
      setDateValidation({
        isValid: false,
        message: 'Select a WORKING day from the academic calendar.',
      });
    }
  }, []);

  const handleRealtimeUpdate = useCallback((data) => {
    if (data.type === 'STUDENT_VERIFIED' && data.payload.assignment_id === assignment.id) {
      console.info('[AttendanceSync] Student verified, refreshing...');
      fetchAttendanceStatus();
    } else if (data.type === 'PROXY_ATTEMPTED' && data.payload.assignment_id === assignment.id) {
      const { attempting_roll_no, original_roll_no } = data.payload;

      // Original student's legitimate attendance record is strictly preserved!
      toast.error(
        (_t) => (
          <div className="flex flex-col gap-1 border-l-4 border-amber-500 pl-2">
            <span className="font-black text-xs uppercase tracking-widest text-amber-800">Shared-Device Collision Flagged</span>
            <div className="text-[11px] font-bold text-gray-700 leading-tight">
              Attempt by <span className="text-red-600">{attempting_roll_no}</span> matched device already used by <span className="text-blue-700">{original_roll_no}</span>.
            </div>
            <div className="text-[9px] font-bold text-gray-500 uppercase mt-1">
              Status: {original_roll_no} preserved; {attempting_roll_no} awaiting faculty review.
            </div>
          </div>
        ),
        { 
          duration: 10000, 
          id: `proxy-${attempting_roll_no}-${original_roll_no}`,
          style: {
            borderRadius: '0px',
            border: '1px solid #fde68a',
            background: '#fff',
            boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)',
            padding: '12px'
          }
        }
      );

      // Signal refresh event cleanly so ProxyReviewPanel picks up the newly logged SUSPICIOUS_PROXY event
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kucet:proxy-event-logged', { detail: data.payload }));
      }
    }
  }, [assignment.id, fetchAttendanceStatus]);

  // --- AUTO-SAVE DRAFTS TO INDEXEDDB ---
  useEffect(() => {
    if (!assignment?.id || !selectedDate || !dateValidation?.isValid) return;

    const hasMarks = Object.keys(attendanceStatusMap).length > 0;
    const hasTopic = Boolean(currentTopicCovered && currentTopicCovered.trim().length > 0);

    if (!hasMarks && !hasTopic) return;

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }

    autoSaveTimerRef.current = setTimeout(async () => {
      try {
        await saveAttendanceDraft({
          facultyId: assignment.staff_account_id,
          assignmentId: assignment.id,
          date: selectedDate,
          session: selectedSession,
          batchNumber: selectedBatch,
          topic: currentTopicCovered,
          statusMap: attendanceStatusMap,
          dayInfo,
          dateValidation,
          isDirty: true
        });
        setIsDraftDirty(true);
      } catch (e) {
        console.warn('Auto-save draft error:', e);
      }
    }, 600);

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [attendanceStatusMap, currentTopicCovered, selectedDate, selectedSession, selectedBatch, assignment?.id, assignment?.staff_account_id, dayInfo, dateValidation]);

  // --- SYNCS (useEffect) ---

  useEffect(() => {
    const initSync = async () => {
      await refreshPendingSyncs();
    };
    initSync();

    const handleOnline = () => {
      toast.success('Back online! Checking for pending attendance...', { icon: '🔄' });
      syncOfflineAttendance();
    };

    window.addEventListener('online', handleOnline);

    const handleSWMessage = (event) => {
      if (event.data?.type === 'ATTENDANCE_SYNCED') {
        refreshPendingSyncs();
        fetchAttendanceStatus(null, null, true);
        if (event.data.synced_count > 0) {
          toast.success(`Background sync: ${event.data.synced_count} offline record(s) synchronized.`, { id: 'sw-sync-complete' });
        }
      }
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSWMessage);
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSWMessage);
      }
    };
  }, [refreshPendingSyncs, syncOfflineAttendance, fetchAttendanceStatus]);

  // --- INITIALIZATION & DRAFT RECOVERY ---
  useEffect(() => {
    let isCancelled = false;
    const init = async () => {
      if (statusAbortRef.current) {
        statusAbortRef.current.abort();
        statusAbortRef.current = null;
      }
      ++statusSeqRef.current;
      setBaseStudents([]);
      setLoadedBatchScope(null);
      setBatchAllocationMeta(null);
      setAttendanceStatusMap({});
      setCurrentTopicCovered('');
      setExistingSessionsForSelectedDate([]);
      setVerifiedStudentIds(new Set());
      setActiveSession(null);

      await fetchBaseStudents();
      if (isCancelled) return;
      await fetchActiveSession();
      if (isCancelled) return;

      // Only auto-restore an unchosen date's draft (never hijack an already-selected date when switching batches)
      try {
        const latestDraft = await getLatestAttendanceDraft(assignment?.staff_account_id, assignment?.id, selectedBatch);
        if (latestDraft && !isCancelled && latestDraft.date) {
          const activeDate = selectedDateRef.current;
          if (!activeDate || activeDate === latestDraft.date) {
            if (!activeDate) setSelectedDate(latestDraft.date);
            if (!activeDate) setSelectedSession(latestDraft.session || 1);
            if (!activeDate && latestDraft.day_info) setDayInfo(latestDraft.day_info);
            if (!activeDate && latestDraft.date_validation) setDateValidation(latestDraft.date_validation);
            if (latestDraft.topic) setCurrentTopicCovered(latestDraft.topic);
            if (latestDraft.status_map && Object.keys(latestDraft.status_map).length > 0) {
              setAttendanceStatusMap(latestDraft.status_map);
              setIsDraftDirty(Boolean(latestDraft.is_dirty));
              toast.success(`Restored draft for ${latestDraft.date} (Session ${latestDraft.session || 1})`, { id: 'draft-restored', duration: 4000 });
            }
          }
        }
      } catch (draftErr) {
        console.warn('Draft recovery check:', draftErr);
      }
    };
    init();
    return () => {
      isCancelled = true;
      if (studentsAbortRef.current) studentsAbortRef.current.abort();
      if (sessionAbortRef.current) sessionAbortRef.current.abort();
      if (statusAbortRef.current) statusAbortRef.current.abort();
    };
  }, [assignment, fetchBaseStudents, fetchActiveSession, selectedBatch]);

  useEffect(() => {
    if (!isRosterReady) return;
    const fetchStatus = async () => {
      if (selectedDate) {
        await fetchAttendanceStatus();
      } else {
        setAttendanceStatusMap({});
        setCurrentTopicCovered('');
        setExistingSessionsForSelectedDate([]);
      }
    };
    fetchStatus();
  }, [selectedDate, selectedSession, isRosterReady, fetchAttendanceStatus]);

  // Polling fallback: While activeSession is live, refresh verification logs every 5s so attendance works even if Realtime (WebSocket) is offline/degraded.
  useEffect(() => {
    if (!activeSession || !selectedDate) return;

    const interval = setInterval(() => {
      fetchAttendanceStatus(selectedDate, selectedSession, true);
    }, 5000);

    return () => clearInterval(interval);
  }, [activeSession, selectedDate, selectedSession, fetchAttendanceStatus]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReusedSessionInfo(null);
  }, [selectedDate, selectedSession, selectedBatch]);

  // --- DERIVED STATE (useMemo) ---

  const students = useMemo(
    () => baseStudents.map((s) => ({ ...s, status: attendanceStatusMap[s.id] ?? null })),
    [baseStudents, attendanceStatusMap],
  );

  const value = {
    assignment,
    selectedDate,
    setSelectedDate,
    selectedSession,
    setSelectedSession,
    selectedBatch,
    setSelectedBatch,
    isLabSubject,
    batchAllocationMeta,
    isBatchBlocked,
    isRosterReady,
    baseStudents,
    attendanceStatusMap,
    setAttendanceStatus,
    setBatchAttendanceStatus,
    toggleAttendanceStatus,
    cycleStudentStatus,
    confirmBulkAttendance,
    updatingStudentIds,
    bulkSubmitting,
    setAllAttendanceStatus,
    existingSessionsForSelectedDate,
    currentTopicCovered,
    setCurrentTopicCovered,
    dayInfo,
    dateValidation,
    loading,
    statusLoading,
    submitting,
    students,
    handleManualRefresh,
    handleSaveAttendance,
    handleDeleteAttendance,
    handleCalendarSelect,
    activeSession,
    startSession,
    endSession,
    verifiedStudentIds,
    setVerifiedStudentIds,
    fetchAttendanceStatus,
    pendingSyncs,
    syncOfflineAttendance,
    topicModalSession,
    setTopicModalSession,
    isDraftDirty,
    reusedSessionInfo,
    setReusedSessionInfo,
    applyReusedAttendance,
    clearReusedSessionInfo,
  };

  return (
    <FacultyAttendanceContext.Provider value={value}>
      <RealtimeListener onUpdate={handleRealtimeUpdate} />
      {children}
    </FacultyAttendanceContext.Provider>
  );
}

export function useFacultyAttendance() {
  const context = useContext(FacultyAttendanceContext);
  if (!context) {
    throw new Error('useFacultyAttendance must be used within a FacultyAttendanceProvider');
  }
  return context;
}
