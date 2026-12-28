'use client';
import { useState, useRef } from 'react';
import toast from 'react-hot-toast';
import FacultyAcademicCalendar from './FacultyAcademicCalendar';
import { useFacultyAttendance } from '@/context/FacultyAttendanceContext';
import { canonicalizeRollNo } from '@/lib/rollNumber';
import dynamic from 'next/dynamic';
import LectureTopicModal from './LectureTopicModal';
import BulkAttendanceModal from './BulkAttendanceModal';
import ReuseAttendanceModal from './ReuseAttendanceModal';
import { formatDate } from '@/lib/date';
import ImageWithLoading from '@/components/ui/ImageWithLoading';

const QRScannerPanel = dynamic(() => import('./QRScannerPanel'), {
  ssr: false,
  loading: () => <div className="p-4 text-center text-emerald-600 bg-emerald-50 rounded-lg mb-4 text-sm font-bold">Loading camera module...</div>
});

const formatDisplayDate = (dateStr) => formatDate(dateStr, '—');

const MobileSubjectIdentityPanel = () => {
  const { assignment, isLabSubject, selectedBatch, setSelectedBatch, isBatchBlocked } = useFacultyAttendance();
  return (
    <div className="bg-white border-b shadow-sm p-3 mb-4 sticky top-[52px] z-20">
      <div className="flex justify-between items-start gap-2">
        <div className="flex-1">
          <h2 className="text-sm font-black text-gray-900 uppercase leading-tight line-clamp-1">{assignment.subject_name}</h2>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-[10px] font-bold bg-gray-100 px-1.5 py-0.5 rounded text-gray-600 uppercase">{assignment.subject_code}</span>
            <span className="text-[10px] font-bold text-indigo-600">{assignment.branch} • Sem {assignment.semester}</span>
          </div>
        </div>
        <div className={`text-[10px] font-black px-2 py-1 rounded-full shrink-0 ${assignment.is_active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
          {assignment.is_active ? 'ACTIVE' : 'HISTORY'}
        </div>
      </div>

      {isLabSubject && (
        <div className="mt-2.5 pt-2.5 border-t border-gray-100 flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wide shrink-0">Lab Batch:</span>
          <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden flex-1 max-w-[260px]">
            <button
              type="button"
              onClick={() => setSelectedBatch(0)}
              className={`flex-1 py-1.5 text-[11px] font-bold transition-colors ${selectedBatch === 0 ? 'bg-[#0b3578] text-white' : 'bg-white text-slate-700'}`}
            >
              Whole Class
            </button>
            <button
              type="button"
              onClick={() => setSelectedBatch(1)}
              className={`flex-1 py-1.5 text-[11px] font-bold border-l border-r border-slate-200 transition-colors ${selectedBatch === 1 ? 'bg-blue-600 text-white' : 'bg-white text-slate-700'}`}
            >
              Batch 1
            </button>
            <button
              type="button"
              onClick={() => setSelectedBatch(2)}
              className={`flex-1 py-1.5 text-[11px] font-bold transition-colors ${selectedBatch === 2 ? 'bg-emerald-600 text-white' : 'bg-white text-slate-700'}`}
            >
              Batch 2
            </button>
          </div>
        </div>
      )}

      {isBatchBlocked && (
        <div className="mt-2.5 p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[11px] text-amber-900">
          <p className="font-bold">Batch {selectedBatch} Not Configured</p>
          <p className="mt-0.5 leading-snug">No published batch allocation exists for this practical subject. Configure and publish batches before recording Batch {selectedBatch} attendance.</p>
          <a
            href={`/staff/faculty/lab-allocations?branch=${encodeURIComponent(assignment.branch || '')}&semester=${encodeURIComponent(assignment.semester || assignment.course_semester || 1)}&academic_year=${encodeURIComponent(assignment.academic_year || '')}&subject=${encodeURIComponent(assignment.subject_code || '')}`}
            className="inline-block mt-1.5 font-bold text-amber-800 underline"
          >
            Configure Lab Batches →
          </a>
        </div>
      )}
    </div>
  );
};

const MobileSessionControlPanel = () => {
  const { 
    activeSession, 
    startSession, 
    endSession, 
    submitting, 
    selectedDate, 
    dateValidation,
    verifiedStudentIds,
    students,
    setBatchAttendanceStatus,
    fetchAttendanceStatus
  } = useFacultyAttendance();

  const isStudentVerified = (id) =>
    Boolean(
      verifiedStudentIds?.has?.(id) ||
      verifiedStudentIds?.has?.(Number(id)) ||
      verifiedStudentIds?.has?.(String(id))
    );

  const verifiedList = students.filter(s => isStudentVerified(s.id));

  const handleConfirmAll = () => {
    const updates = {};
    students.forEach(s => {
      if (isStudentVerified(s.id)) {
        updates[s.id] = 'PRESENT';
      } else if (s.status === null) {
        updates[s.id] = 'ABSENT';
      }
    });
    setBatchAttendanceStatus(updates);
    toast.success(`Marked verified students as PRESENT and others as ABSENT.`);
  };

  return (
    <div className="bg-indigo-50 border-2 border-indigo-200 p-4 rounded-xl mb-6 shadow-sm">
      <h3 className="text-indigo-900 font-bold flex items-center gap-2 text-sm mb-3">
        <span className="relative flex h-3 w-3">
          <span className={`animate-ping absolute inline-flex h-full w-full rounded-full ${activeSession ? 'bg-green-400' : 'bg-gray-400'} opacity-75`}></span>
          <span className={`relative inline-flex rounded-full h-3 w-3 ${activeSession ? 'bg-green-500' : 'bg-gray-500'}`}></span>
        </span>
        SECURE ATTENDANCE
      </h3>

      {activeSession ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex-1 bg-white p-3 rounded-lg border border-indigo-100 text-center">
              <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-0.5">PIN</p>
              <p className="text-3xl font-black text-indigo-600 tracking-tight">{activeSession.session_pin}</p>
            </div>
            <button
              onClick={endSession}
              disabled={submitting}
              className="px-4 py-3 bg-red-600 text-white text-xs font-bold rounded-lg uppercase shadow-sm active:bg-red-700"
            >
              End
            </button>
          </div>

          {/* Live verification list for mobile */}
          <div className="bg-white p-3 rounded-lg border border-indigo-100 shadow-inner">
            <div className="flex justify-between items-center mb-2">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black text-indigo-400 uppercase tracking-wider">Live Logs ({verifiedList.length})</span>
                <button 
                  onClick={() => {
                    fetchAttendanceStatus();
                    toast.success('List updated', { duration: 1000, id: 'mobile-refresh' });
                  }}
                  className="p-1 text-indigo-500 hover:bg-indigo-50 rounded-full transition-all group"
                >
                  <svg className="w-3.5 h-3.5 group-active:rotate-180 transition-transform duration-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path></svg>
                </button>
              </div>
              {(activeSession || verifiedList.length > 0) && (
                <button 
                  onClick={handleConfirmAll}
                  className="text-[9px] bg-indigo-600 text-white px-2 py-1 rounded-md font-bold uppercase active:scale-95 transition-all"
                  title="Mark verified as PRESENT and unverified as ABSENT"
                >
                  Confirm All
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto pr-1">
              {verifiedList.length > 0 ? verifiedList.map(s => (
                <div key={s.id} className="text-[9px] font-bold bg-green-50 text-green-700 px-1.5 py-0.5 rounded border border-green-100">
                  {s.roll_no}
                </div>
              )) : (
                <p className="text-[9px] text-gray-400 italic">No one has entered PIN yet...</p>
              )}
            </div>
          </div>
        </div>
      ) : (
        <button
          onClick={startSession}
          disabled={submitting || !selectedDate || !dateValidation.isValid}
          className="w-full py-3 bg-indigo-600 text-white font-bold rounded-xl shadow-md flex items-center justify-center gap-2 text-sm active:bg-indigo-700 disabled:opacity-50 disabled:grayscale"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A10.003 10.003 0 0012 3c4.183 0 7.66 2.567 9.106 6H22.25m-9.448 10a10.003 10.003 0 01-1.106-2.04m0 0l.054-.09A10.003 10.003 0 0122.5 12"></path></svg>
          START SECURE SESSION
        </button>
      )}
    </div>
  );
};

const MobilePendingSyncIndicator = () => {
  const { pendingSyncs, syncOfflineAttendance, submitting } = useFacultyAttendance();

  if (!pendingSyncs || pendingSyncs.length === 0) return null;

  return (
    <div className="bg-amber-50 border-2 border-amber-200 p-3 rounded-xl mb-4 shadow-sm">
      <div className="flex justify-between items-start gap-3">
        <div className="flex-1">
          <h3 className="text-amber-900 font-black text-[10px] uppercase tracking-wider">Offline Sync Pending ({pendingSyncs.length})</h3>
          <p className="text-[10px] text-amber-700 mt-0.5 leading-tight">
            Recorded while offline. Click to sync with server.
          </p>
        </div>
        <button
          onClick={() => syncOfflineAttendance()}
          disabled={submitting}
          className="px-3 py-1.5 bg-amber-600 text-white text-[9px] font-black uppercase tracking-widest rounded-md shadow-sm active:scale-95 disabled:opacity-50"
        >
          {submitting ? '...' : 'Sync Now'}
        </button>
      </div>
      <div className="mt-2 flex gap-1 overflow-x-auto no-scrollbar">
        {pendingSyncs.map(p => (
          <div key={p.id} className="text-[8px] font-bold bg-white/60 text-amber-800 px-1.5 py-0.5 rounded border border-amber-100 whitespace-nowrap">
            {formatDate(p.date)} • S{p.session}{Number(p.batch_number) > 0 ? ` • B${p.batch_number}` : ''}
          </div>
        ))}
      </div>
    </div>
  );
};

const MobileLectureTopicInlinePanel = () => {
  const { 
    assignment, 
    selectedDate, 
    selectedSession, 
    selectedBatch,
    currentTopicCovered, 
    setCurrentTopicCovered, 
    dateValidation, 
    existingSessionsForSelectedDate,
    setTopicModalSession 
  } = useFacultyAttendance();
  const [savingTopic, setSavingTopic] = useState(false);

  if (!selectedDate || !dateValidation?.isValid) return null;

  const isSessionRecorded = existingSessionsForSelectedDate.includes(selectedSession);

  const handleQuickSaveTopic = async () => {
    if (!currentTopicCovered || currentTopicCovered.trim().length < 2) {
      toast.error('Topic covered is required (minimum 2 characters).');
      return;
    }
    setSavingTopic(true);
    try {
      const res = await fetch('/api/staff/faculty/attendance/session/topic', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_id: assignment.id,
          date: selectedDate,
          session: selectedSession,
          batch_number: selectedBatch,
          topic_covered: currentTopicCovered.trim()
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save topic');
      toast.success('Lecture topic saved successfully');
    } catch (err) {
      toast.error(err.message || 'Failed to save topic');
    } finally {
      setSavingTopic(false);
    }
  };

  return (
    <div className="mb-4 bg-blue-50/70 border border-blue-200 rounded-xl p-3 shadow-xs">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-1.5">
          <svg className="w-3.5 h-3.5 text-blue-800 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
          </svg>
          <label htmlFor="mobile-inline-topic-input" className="text-[11px] font-bold text-blue-900 uppercase tracking-wide">
            Topic (S{selectedSession})
          </label>
        </div>
        <div className="flex items-center gap-1">
          {isSessionRecorded && (
            <span className="text-[8px] font-black px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 uppercase">
              Recorded
            </span>
          )}
          <button
            type="button"
            onClick={() => setTopicModalSession({
              assignmentId: assignment.id,
              date: selectedDate,
              session: selectedSession,
              batchNumber: selectedBatch,
              initialTopic: currentTopicCovered || ''
            })}
            className="text-[10px] font-bold text-blue-700 hover:text-blue-900 underline cursor-pointer"
          >
            Modal
          </button>
        </div>
      </div>
      <div className="flex gap-1.5 items-center">
        <input
          id="mobile-inline-topic-input"
          type="text"
          value={currentTopicCovered || ''}
          onChange={(e) => setCurrentTopicCovered(e.target.value.slice(0, 500))}
          placeholder="e.g. Tree Traversal Algorithms"
          maxLength={500}
          className="flex-1 text-xs bg-white border border-blue-200 rounded-lg px-2.5 py-1.5 text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-400"
        />
        <button
          type="button"
          onClick={handleQuickSaveTopic}
          disabled={savingTopic || !currentTopicCovered || currentTopicCovered.trim().length < 2}
          className="px-2.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-[10px] font-bold uppercase tracking-wider transition-colors disabled:opacity-50 cursor-pointer shrink-0"
        >
          {savingTopic ? '...' : 'Save'}
        </button>
      </div>
    </div>
  );
};

export default function MobileAttendanceSheet({ onBack, mode }) {
  const {
    assignment,
    students,
    loading,
    statusLoading,
    selectedDate,
    selectedSession,
    setSelectedSession,
    selectedBatch,
    isBatchBlocked,
    attendanceStatusMap,
    setAttendanceStatus,
    setBatchAttendanceStatus,
    cycleStudentStatus,
    confirmBulkAttendance,
    applyReusedAttendance,
    reusedSessionInfo,
    clearReusedSessionInfo,
    updatingStudentIds,
    bulkSubmitting,
    submitting,
    isRosterReady,
    dateValidation,
    dayInfo,
    existingSessionsForSelectedDate,
    handleSaveAttendance,
    handleDeleteAttendance,
    handleCalendarSelect,
    verifiedStudentIds,
    setVerifiedStudentIds,
    topicModalSession,
    setTopicModalSession,
    currentTopicCovered,
    setCurrentTopicCovered,
    isDraftDirty,
  } = useFacultyAttendance();

  const [bulkModalStatus, setBulkModalStatus] = useState(null);
  const [reuseModalOpen, setReuseModalOpen] = useState(false);

  const handleOpenBulk = (status) => {
    if (!assignment?.is_active || !dateValidation?.isValid || bulkSubmitting || submitting || loading || !isRosterReady || isBatchBlocked) return;
    setBulkModalStatus(status);
  };

  const handleConfirmBulk = async () => {
    if (!bulkModalStatus) return;
    try {
      await confirmBulkAttendance(bulkModalStatus);
      setBulkModalStatus(null);
    } catch (_err) {
      // Toast notification is managed by context
    }
  };

  const lastScannedRollRef = useRef('');
  const lastScannedTimeRef = useRef(0);

  const handleQRScan = (rollNo) => {
    if (!selectedDate || !dateValidation?.isValid) {
      toast.error('Select a valid WORKING day from the calendar first.', { id: 'qr-error-mobile' });
      return;
    }
    const targetRoll = canonicalizeRollNo(rollNo);
    const now = Date.now();
    if (lastScannedRollRef.current === targetRoll && (now - lastScannedTimeRef.current) < 1500) {
      return; // Debounce rapid repeat scan
    }
    lastScannedRollRef.current = targetRoll;
    lastScannedTimeRef.current = now;

    const student = students.find(s => canonicalizeRollNo(s.roll_no) === targetRoll);
    if (student) {
      if (student.status === 'PRESENT') {
        toast.success(`${rollNo} is already marked PRESENT`, { id: 'qr-success-mobile' });
      } else {
        setAttendanceStatus(student.id, 'PRESENT');
        toast.success(`Marked ${rollNo} present!`, { id: 'qr-success-mobile' });
      }
      if (setVerifiedStudentIds) {
        setVerifiedStudentIds(prev => {
          const next = new Set(prev);
          next.add(student.id);
          return next;
        });
      }
    } else {
      toast.error(`Student with Roll No ${rollNo} not found in this class.`);
    }
  };

  const handleQRStop = () => {
    const updates = {};
    (students || []).forEach(s => {
      if (s.status === null) {
        updates[s.id] = 'ABSENT';
      }
    });
    if (Object.keys(updates).length > 0) {
      setBatchAttendanceStatus(updates);
      toast.success('Scanner stopped. Remaining students marked as ABSENT.', { id: 'qr-stop-mobile' });
    }
  };

  return (
    <div className="pb-24">
      {/* Back Button */}
      <button onClick={onBack} className="text-sm font-medium text-indigo-600 hover:text-indigo-800 mb-4 inline-flex items-center">
        <svg className="w-4 h-4 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7"></path></svg>
        Back to Subjects
      </button>

      {/* Pending Sync (Mobile) */}
      <MobilePendingSyncIndicator />

      {/* Subject Identity Panel */}
      <MobileSubjectIdentityPanel />

      {/* MODE SPECIFIC PANELS (MOBILE) */}
      {assignment.is_active && mode === 'gps' && <MobileSessionControlPanel />}
      {assignment.is_active && mode === 'qr' && <QRScannerPanel onScanSuccess={handleQRScan} onScannerStop={handleQRStop} />}

      {/* FACULTY ACADEMIC CALENDAR (MOBILE) */}
      <FacultyAcademicCalendar
        assignment={assignment}
        selectedDate={selectedDate}
        onSelectDate={handleCalendarSelect}
        attendanceSectionId="mobile-faculty-attendance-section"
      />

      {/* ATTENDANCE ENTRY SECTION */}
      <section id="mobile-faculty-attendance-section" className="bg-white p-4 rounded-lg border-2 mb-6">
        <div className="mb-4 border-b pb-3 flex flex-col gap-2">
          <div>
            <p className="text-[11px] font-bold text-gray-500 tracking-[0.18em] uppercase">ATTENDANCE ENTRY</p>
            <p className="text-xs text-gray-600 mt-1">
              Select a WORKING day from the calendar to record attendance.
            </p>
          </div>
          <div className="flex justify-between text-[11px] text-gray-600">
            <div>
              <span className="font-semibold mr-2">DATE</span>
              <span className="font-mono text-gray-900">{selectedDate ? formatDisplayDate(selectedDate) : '—'}</span>
            </div>
            <div className="text-right">
              <span className="font-semibold mr-2">DAY TYPE</span>
              <span className="font-semibold text-gray-900">{dayInfo?.day_type || '—'}</span>
            </div>
          </div>
        </div>

        {!selectedDate && (
          <div className="text-xs text-gray-600 bg-gray-50 border border-dashed border-gray-300 rounded-md p-3 mb-2">
            Select a WORKING day in the academic calendar above to enable attendance entry.
          </div>
        )}

        {selectedDate && !dateValidation.isValid && (
          <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-3 mb-3 font-semibold">
            {dateValidation.message}
          </div>
        )}

        {selectedDate && dateValidation.isValid && (
          <>
            {/* Session Selector */}
            <div className="mb-4">
              <div className="flex items-center justify-between mb-2">
                <label className="text-[11px] font-bold text-gray-500 uppercase">Sessions</label>
                {verifiedStudentIds.size > 0 && (
                  <div className="flex items-center gap-1 bg-green-50 px-2 py-0.5 rounded border border-green-100">
                    <span className="flex h-1.5 w-1.5 rounded-full bg-green-500 animate-pulse"></span>
                    <span className="text-[9px] font-black text-green-700">{verifiedStudentIds.size} VERIFIED</span>
                  </div>
                )}
              </div>
              <div className="flex gap-1 overflow-x-auto pb-1 no-scrollbar">
                {[1, 2, 3, 4, 5].map(num => {
                  const isExisting = existingSessionsForSelectedDate.includes(num);
                  const isAllowedSequential = num === 1 || existingSessionsForSelectedDate.includes(num - 1);
                  const isDisabled = !assignment.is_active || !isAllowedSequential;
                  const isSelected = selectedSession === num;

                  return (
                    <button
                      key={num}
                      type="button"
                      onClick={() => !isDisabled && setSelectedSession(num)}
                      disabled={isDisabled}
                      className={`flex-1 h-10 rounded-lg text-[11px] font-black flex items-center justify-center min-w-[50px] border-2 transition-all ${
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : isExisting
                          ? 'bg-indigo-50 text-indigo-900 border-indigo-100'
                          : 'bg-white text-gray-400 border-gray-100'
                      } ${isDisabled ? 'opacity-30' : 'active:scale-95'}`}
                    >
                      S{num}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Bulk Confirmation Modal */}
            <BulkAttendanceModal
              isOpen={Boolean(bulkModalStatus)}
              targetStatus={bulkModalStatus}
              studentCount={students?.length || 0}
              sessionNumber={selectedSession}
              date={selectedDate}
              submitting={bulkSubmitting}
              onConfirm={handleConfirmBulk}
              onCancel={() => !bulkSubmitting && setBulkModalStatus(null)}
            />

            {/* Action Buttons (Condensed) */}
            <div className="space-y-2 mb-6">
              {assignment.is_active && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenBulk('PRESENT')}
                      disabled={submitting || bulkSubmitting || loading || !isRosterReady || isBatchBlocked || !students.length || !assignment.is_active || !dateValidation.isValid}
                      className="bg-green-50 text-green-700 py-2.5 rounded-xl font-bold text-[10px] uppercase border-2 border-green-200 active:bg-green-100 disabled:opacity-50 cursor-pointer"
                    >
                      All Present
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenBulk('ABSENT')}
                      disabled={submitting || bulkSubmitting || loading || !isRosterReady || isBatchBlocked || !students.length || !assignment.is_active || !dateValidation.isValid}
                      className="bg-red-50 text-red-700 py-2.5 rounded-xl font-bold text-[10px] uppercase border-2 border-red-200 active:bg-red-100 disabled:opacity-50 cursor-pointer"
                    >
                      All Absent
                    </button>
                  </div>

                  {/* Reuse Previous Session Attendance (Mobile) */}
                  <button
                    type="button"
                    onClick={() => setReuseModalOpen(true)}
                    disabled={submitting || bulkSubmitting || loading || !isRosterReady || isBatchBlocked || !students.length || !assignment.is_active || !dateValidation.isValid}
                    className="w-full bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border-2 border-indigo-200 py-2.5 rounded-xl font-bold text-[10px] uppercase tracking-wider flex items-center justify-center gap-1.5 active:scale-95 transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    <svg className="w-3.5 h-3.5 text-indigo-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2" />
                    </svg>
                    <span>Reuse Previous Session Attendance</span>
                  </button>
                  
                  {selectedSession > 1 && existingSessionsForSelectedDate.includes(selectedSession - 1) && (
                    <FollowPreviousMobileButton
                      assignment={assignment}
                      prevSession={selectedSession - 1}
                      selectedDate={selectedDate}
                      students={students}
                      setBatchAttendanceStatus={setBatchAttendanceStatus}
                    />
                  )}
                </>
              )}
            </div>

            {/* Reused Session Alert Banner (Mobile) */}
            {reusedSessionInfo && (
              <div className="mb-4 bg-gradient-to-r from-blue-50 to-indigo-50 border-2 border-indigo-200 rounded-xl p-3 shadow-xs flex items-start justify-between gap-2 animate-fadeIn">
                <div className="flex items-start gap-2.5 text-xs">
                  <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </div>
                  <div>
                    <span className="text-[9px] font-black uppercase tracking-wider bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded border border-indigo-200 block w-fit mb-0.5">
                      Copied Attendance
                    </span>
                    <span className="font-bold text-indigo-950 block text-[11px]">
                      {reusedSessionInfo.source_session.subject_name} • S{reusedSessionInfo.source_session.session_number} ({formatDate(reusedSessionInfo.source_session.attendance_date)})
                    </span>
                    <p className="text-[10px] text-slate-600 mt-0.5 leading-tight">
                      Prefilled {reusedSessionInfo.matched_count} student statuses. Review and save below.
                    </p>
                    {reusedSessionInfo.missing_students?.length > 0 && (
                      <p className="text-[9px] text-amber-800 font-semibold mt-1 bg-amber-50 p-1 rounded border border-amber-200">
                        {reusedSessionInfo.missing_students.length} unrecorded student(s) defaulted to Absent.
                      </p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearReusedSessionInfo}
                  className="text-slate-400 hover:text-slate-600 p-1 rounded"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            )}

            {/* In-Line Lecture Topic Section (Mobile) */}
            <MobileLectureTopicInlinePanel />

            {/* Mobile Table */}
            <div className="mt-2">
              {loading && students.length === 0 ? (
                <div className="text-center py-4 text-gray-500 text-xs">Loading students...</div>
              ) : students.length > 0 ? (
                <div className="space-y-3">
                  <div className="flex justify-between items-center px-1 mb-2">
                    <span className="text-xs font-semibold text-gray-500">Student List</span>
                    {statusLoading && (
                      <span className="inline-flex items-center gap-2 text-xs text-gray-500">
                        <span className="inline-block h-3 w-3 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
                        Updating...
                      </span>
                    )}
                  </div>
                  {students.map(student => (
                    <div key={student.id} className="bg-white border border-gray-200 rounded-xl p-3 sm:p-3.5 shadow-sm">
                      <div className="flex justify-between items-center gap-2.5 sm:gap-3">
                        <ImageWithLoading
                          src={student.pfp}
                          alt={student.name || 'Student'}
                          width={40}
                          height={40}
                          variant="avatar"
                          fallbackText={student.name?.charAt(0).toUpperCase()}
                          className="w-10 h-10 rounded-full border border-slate-200 shrink-0"
                          imageClassName="w-full h-full object-cover rounded-full"
                        />
                        <div className="flex-1 min-w-0 pr-1">
                          <div className="font-mono text-gray-900 text-sm sm:text-base font-black tracking-tight leading-none mb-1 flex items-center flex-wrap gap-1.5">
                            <span className="select-all break-all">{student.roll_no}</span>
                            {verifiedStudentIds.has(student.id) && (
                              <span className="inline-flex items-center gap-1 bg-green-50 px-1.5 py-0.5 rounded border border-green-100">
                                <span className="flex h-1.5 w-1.5 rounded-full bg-green-500 animate-pulse"></span>
                                <span className="text-[9px] font-black text-green-700 uppercase tracking-widest">Verified</span>
                              </span>
                            )}
                          </div>
                          <div className="text-gray-500 text-xs font-medium leading-snug break-words uppercase">
                            {student.name}
                          </div>
                        </div>
                        <div className="flex-shrink-0">
                          <button
                            type="button"
                            onClick={() => assignment.is_active && dateValidation.isValid && !updatingStudentIds?.has?.(student.id) && cycleStudentStatus(student.id)}
                            disabled={!assignment.is_active || !dateValidation.isValid || updatingStudentIds?.has?.(student.id)}
                            aria-label={`Status for ${student.roll_no}: ${student.status || 'Not Set'}. Tap to cycle: Present, Absent, NCC, Medical.`}
                            title="Cycle status: Present → Absent → NCC → Medical → Present"
                            className={`w-[80px] sm:w-[84px] h-[36px] flex items-center justify-center text-xs font-black rounded-lg transition-colors border-2 uppercase tracking-wide ${
                              student.status === null 
                                ? 'bg-gray-50 text-gray-600 border-gray-200' 
                                : student.status === 'PRESENT' 
                                ? 'bg-green-50 text-green-700 border-green-300' 
                                : student.status === 'ABSENT' 
                                ? 'bg-red-50 text-red-700 border-red-300'
                                : student.status === 'NCC' 
                                ? 'bg-blue-50 text-blue-700 border-blue-300'
                                : student.status === 'MEDICAL' 
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-gray-50 text-gray-600 border-gray-200'
                            } ${(!assignment.is_active || !dateValidation.isValid) ? 'cursor-default opacity-50' : 'cursor-pointer active:scale-95'}`}
                          >
                            {updatingStudentIds?.has?.(student.id) ? (
                              <span className="inline-block h-3.5 w-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : student.status === null ? (
                              'N/A'
                            ) : (
                              student.status
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-4 text-gray-500 text-xs">No students found.</div>
              )}
            </div>
          </>
        )}
      </section>

      {/* STICKY BOTTOM ACTION BAR */}
      {selectedDate && dateValidation.isValid && assignment.is_active && (
        <div className="fixed bottom-0 left-0 right-0 bg-white border-t p-4 flex gap-3 z-30 shadow-[0_-4px_10px_rgba(0,0,0,0.05)]">
          <button
            type="button"
            onClick={handleDeleteAttendance}
            disabled={submitting || !existingSessionsForSelectedDate.includes(selectedSession)}
            className="p-3 text-red-600 border-2 border-red-50 rounded-xl active:bg-red-50 disabled:opacity-30"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
          </button>
          <button
            type="button"
            onClick={() => handleSaveAttendance()}
            disabled={submitting || loading || !isRosterReady || !students.length || isBatchBlocked}
            className="flex-1 bg-indigo-600 text-white font-black py-3 rounded-xl shadow-lg shadow-indigo-200 active:scale-[0.98] transition-all flex items-center justify-center gap-2 uppercase tracking-wider text-sm disabled:bg-gray-300 disabled:shadow-none"
          >
            {submitting ? (
              <span className="inline-block h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path></svg>
            )}
            Save S{selectedSession}{selectedBatch > 0 ? ` • B${selectedBatch}` : ''}
            {isDraftDirty && (
              <span className="ml-1 text-[9px] bg-amber-400 text-amber-950 font-black px-1.5 py-0.5 rounded uppercase">
                Draft
              </span>
            )}
          </button>
        </div>
      )}

      {/* Reuse Previous Session Modal (Mobile) */}
      <ReuseAttendanceModal
        isOpen={reuseModalOpen}
        onClose={() => setReuseModalOpen(false)}
        assignment={assignment}
        selectedDate={selectedDate}
        selectedSession={selectedSession}
        destinationBatch={selectedBatch}
        currentStatusMap={attendanceStatusMap}
        onAttendanceReused={applyReusedAttendance}
      />

      {/* Lecture Topic Modal after successful attendance save (Mobile) */}
      <LectureTopicModal
        isOpen={Boolean(topicModalSession)}
        assignmentId={topicModalSession?.assignmentId}
        date={topicModalSession?.date}
        session={topicModalSession?.session}
        batchNumber={topicModalSession?.batchNumber ?? selectedBatch}
        initialTopic={topicModalSession?.initialTopic || currentTopicCovered || ''}
        onClose={() => setTopicModalSession(null)}
        onTopicSaved={(newTopic) => {
          setCurrentTopicCovered(newTopic);
          setTopicModalSession(null);
        }}
      />
    </div>
  );
}

  {/* Follow Previous Mobile Button Component */}
  function FollowPreviousMobileButton({ assignment, prevSession, selectedDate, students, setBatchAttendanceStatus }) {
    const { selectedBatch } = useFacultyAttendance();
    const [loading, setLoading] = useState(false);

    const handleFollow = async () => {
      if (!assignment?.id || !selectedDate) return;
      setLoading(true);
      try {
        const url = `/api/staff/faculty/attendance/status?assignment_id=${assignment.id}&date=${encodeURIComponent(
          selectedDate,
        )}&session=${encodeURIComponent(prevSession)}&batch=${encodeURIComponent(selectedBatch)}`;
        const res = await fetch(url);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to fetch previous session');

        const statusMap = (data.data || []).reduce((acc, r) => {
          acc[r.student_id] = r.status;
          return acc;
        }, {});

        const updates = {};
        (students || []).forEach((s) => {
          updates[s.id] = statusMap[s.id] ?? null;
        });

        setBatchAttendanceStatus(updates);

        toast.success('Session attendance copied from previous session');
      } catch (err) {
        toast.error(err.message || 'Unable to copy previous session');
      } finally {
        setLoading(false);
      }
    };

    return (
      <button
        type="button"
        onClick={handleFollow}
        disabled={loading}
        className="w-full py-2 rounded-lg bg-white border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
      >
        {loading ? 'Copying…' : 'Follow previous session'}
      </button>
    );
  }
