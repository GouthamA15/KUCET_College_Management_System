'use client';

import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { ShieldAlert, CheckCircle2, XCircle, RefreshCw } from 'lucide-react';
import { formatDate } from '@/lib/date';
import { useFacultyAttendance } from '@/context/FacultyAttendanceContext';

export default function ProxyReviewPanel({ assignmentId }) {
  const { fetchAttendanceStatus } = useFacultyAttendance();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [activeLogId, setActiveLogId] = useState(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [submittingId, setSubmittingId] = useState(null);

  const fetchProxyEvents = useCallback(async () => {
    if (!assignmentId) return [];
    const res = await fetch(`/api/staff/faculty/attendance/proxy-reviews?assignment_id=${assignmentId}`);
    const json = await res.json();
    return res.ok && Array.isArray(json.data) ? json.data : null;
  }, [assignmentId]);

  const loadProxyEvents = useCallback(async () => {
    if (!assignmentId) return;
    setLoading(true);
    try {
      const data = await fetchProxyEvents();
      if (data) setEvents(data);
    } catch {
      // Non-fatal silent failure on panel load
    } finally {
      setLoading(false);
    }
  }, [assignmentId, fetchProxyEvents]);

  useEffect(() => {
    let active = true;
    fetchProxyEvents()
      .then((data) => {
        if (active && data) setEvents(data);
      })
      .catch(() => {});

    const handler = () => loadProxyEvents();
    window.addEventListener('kucet:proxy-event-logged', handler);
    return () => {
      active = false;
      window.removeEventListener('kucet:proxy-event-logged', handler);
    };
  }, [fetchProxyEvents, loadProxyEvents]);

  const handleResolve = async (logId, decision) => {
    const cleanNotes = reviewNotes.trim() || (
      decision === 'LEGITIMATE_SHARED_DEVICE'
        ? 'Verified student physically present; legitimate shared device case.'
        : 'Confirmed proxy attempt after classroom verification.'
    );

    if (cleanNotes.length < 3) {
      toast.error('Please enter at least 3 characters in review notes.');
      return;
    }

    setSubmittingId(logId);
    try {
      const res = await fetch('/api/staff/faculty/attendance/proxy-reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ log_id: logId, decision, review_notes: cleanNotes }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || 'Failed to record review decision.');
        return;
      }

      toast.success(
        decision === 'LEGITIMATE_SHARED_DEVICE'
          ? 'Resolved as legitimate shared device — attempting student marked PRESENT.'
          : 'Confirmed proxy violation — attempting student marked ABSENT.'
      );
      setActiveLogId(null);
      setReviewNotes('');
      await loadProxyEvents();
      fetchAttendanceStatus();
    } catch {
      toast.error('Network error while recording decision.');
    } finally {
      setSubmittingId(null);
    }
  };

  if (!events.length && !loading) {
    return null;
  }

  const pendingCount = events.filter((e) => !e.review_status || e.review_status === 'PENDING').length;

  return (
    <div className="bg-amber-50 border-2 border-amber-200 rounded-xl p-4 mb-6 shadow-sm">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-5 h-5 text-amber-700" />
          <h3 className="text-sm font-bold text-amber-900 uppercase tracking-wide">
            Shared-Device / Proxy Review Queue {pendingCount > 0 ? `(${pendingCount} Pending)` : ''}
          </h3>
        </div>
        <button
          type="button"
          onClick={loadProxyEvents}
          className="text-xs font-semibold text-amber-800 hover:text-amber-950 flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <p className="text-xs text-amber-800 mb-3">
        Original students&apos; verified attendance records are automatically preserved. Review flagged collisions below to record an auditable final decision.
      </p>

      <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
        {events.map((ev) => {
          const isPending = !ev.review_status || ev.review_status === 'PENDING';
          return (
            <div key={ev.log_id} className="bg-white border border-amber-200 rounded-lg p-3 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-gray-900">{ev.attempting_roll_no}</span>{' '}
                  <span className="text-gray-600">({ev.attempting_name || 'Student'})</span>{' '}
                  <span className="text-gray-500">
                    on {formatDate(ev.attendance_date, ev.attendance_date)} (S{ev.session_number})
                  </span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] w-fit ${
                    isPending
                      ? 'bg-amber-100 text-amber-800'
                      : ev.review_status === 'LEGITIMATE_SHARED_DEVICE'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-800'
                  }`}
                >
                  {ev.review_status || 'PENDING'}
                </span>
              </div>

              {!isPending && ev.review_notes && (
                <p className="mt-1.5 text-gray-600">
                  <span className="font-semibold">Decision Note:</span> {ev.review_notes}
                </p>
              )}

              {isPending && (
                <div className="mt-2.5 pt-2 border-t border-gray-100 space-y-2">
                  {activeLogId === ev.log_id ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={reviewNotes}
                        onChange={(e) => setReviewNotes(e.target.value)}
                        placeholder="Enter audit note (e.g., 'Student battery died; shared tablet verified in class')"
                        className="w-full px-2.5 py-1.5 border border-gray-300 rounded text-xs"
                        maxLength={500}
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={submittingId === ev.log_id}
                          onClick={() => handleResolve(ev.log_id, 'LEGITIMATE_SHARED_DEVICE')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 text-white rounded font-semibold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve Shared Device (PRESENT)
                        </button>
                        <button
                          type="button"
                          disabled={submittingId === ev.log_id}
                          onClick={() => handleResolve(ev.log_id, 'CONFIRMED_PROXY')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-600 text-white rounded font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Confirm Proxy (ABSENT)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveLogId(null);
                            setReviewNotes('');
                          }}
                          className="px-2.5 py-1 bg-gray-100 text-gray-700 rounded font-semibold hover:bg-gray-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLogId(ev.log_id);
                        setReviewNotes('');
                      }}
                      className="px-3 py-1 bg-amber-600 text-white rounded font-semibold hover:bg-amber-700 cursor-pointer"
                    >
                      Review Collision
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
