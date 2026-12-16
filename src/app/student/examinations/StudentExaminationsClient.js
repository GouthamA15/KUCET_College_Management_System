'use client';

import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { useStudent } from '@/context/StudentContext';
import { validateRollNo } from '@/lib/rollNumber';

export default function StudentExaminationsClient() {
  const { studentData } = useStudent();
  const student = studentData?.student;
  const rollInfo = validateRollNo(student?.roll_no || '');

  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [hallTickets, setHallTickets] = useState([]);
  const [academicSummary, setAcademicSummary] = useState(null);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [eligibility, setEligibility] = useState(null);
  const [selectedSubjects, setSelectedSubjects] = useState([]);
  const [paymentRef, setPaymentRef] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fetchOverview = useCallback(async (sessionId = '') => {
    setLoading(true);
    try {
      const qs = sessionId ? `?examSessionId=${encodeURIComponent(sessionId)}` : '';
      const res = await fetch(`/api/student/examinations${qs}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || 'Failed to load examination data');
        return;
      }
      setSessions(data.sessions || []);
      setRegistrations(data.registrations || []);
      setHallTickets(data.hallTickets || []);
      setAcademicSummary(data.academicSummary || null);
      if (data.eligibility) {
        setEligibility(data.eligibility);
        const autoCodes = [
          ...(data.eligibility.regularSubjects || []).map((s) => s.subject_code),
        ];
        setSelectedSubjects(autoCodes);
      }
    } catch (_err) {
      toast.error('Unable to reach examinations service');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      fetchOverview();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchOverview]);

  const handleSelectSession = (id) => {
    setSelectedSessionId(id);
    setEligibility(null);
    setSelectedSubjects([]);
    if (id) fetchOverview(id);
  };

  const toggleSubject = (code) => {
    setSelectedSubjects((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const handleSubmitRegistration = async (e) => {
    e.preventDefault();
    if (!selectedSessionId || selectedSubjects.length === 0) {
      toast.error('Select an exam session and at least one eligible subject.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/student/examinations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examSessionId: Number(selectedSessionId),
          subjectCodes: selectedSubjects,
          paymentRef: paymentRef || null,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success('Examination registration submitted successfully.');
        setPaymentRef('');
        await fetchOverview(selectedSessionId);
      } else {
        toast.error(data.error || 'Failed to submit registration');
      }
    } catch (_err) {
      toast.error('Network error submitting registration');
    } finally {
      setSubmitting(false);
    }
  };

  const latestResult = academicSummary?.semesterResults?.slice(-1)?.[0] || null;
  const pendingBacklogs = academicSummary?.pendingBacklogs || [];

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-12">
      <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b3578]">Examinations, Hall Tickets &amp; Results</h1>
          <p className="text-xs text-gray-600 mt-1">
            Roll No: <span className="font-semibold">{student?.roll_no || '—'}</span> &bull; Pathway:{' '}
            <span className="font-semibold">
              {rollInfo.admissionType === 'Lateral' ? 'Lateral Entry (TG ECET — II Year / Sem III Entry)' : 'Regular Entry (I Year / Sem I)'}
            </span>
          </p>
        </div>
        <div className="flex gap-3 text-center">
          <div className="px-4 py-2 bg-blue-50 rounded-lg border border-blue-100">
            <div className="text-[10px] font-bold text-gray-500 uppercase">Latest SGPA</div>
            <div className="text-lg font-bold text-[#0b3578]">{latestResult?.sgpa ?? '—'}</div>
          </div>
          <div className="px-4 py-2 bg-emerald-50 rounded-lg border border-emerald-100">
            <div className="text-[10px] font-bold text-gray-500 uppercase">Cumulative CGPA</div>
            <div className="text-lg font-bold text-emerald-700">{latestResult?.cgpa ?? '—'}</div>
          </div>
          <div className="px-4 py-2 bg-amber-50 rounded-lg border border-amber-100">
            <div className="text-[10px] font-bold text-gray-500 uppercase">Pending Backlogs</div>
            <div className="text-lg font-bold text-amber-700">{pendingBacklogs.length}</div>
          </div>
        </div>
      </div>

      {/* Exam Registration Section */}
      <section className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-4">
        <h2 className="text-base font-bold text-gray-900">1. External Examination Registration</h2>
        <div className="max-w-md">
          <label className="block text-xs font-semibold text-gray-700 mb-1">Open Exam Session</label>
          <select
            value={selectedSessionId}
            onChange={(e) => handleSelectSession(e.target.value)}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
          >
            <option value="">-- Select an open examination session --</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} ({s.academic_year} • Sem {s.semester})
              </option>
            ))}
          </select>
        </div>

        {eligibility && (
          <form onSubmit={handleSubmitRegistration} className="space-y-4 border-t border-gray-100 pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 bg-gray-50 rounded-lg border">
                <span className="font-semibold">Attendance:</span>{' '}
                {eligibility.attendance?.percent !== null ? `${eligibility.attendance.percent}%` : 'N/A'} (
                {eligibility.attendance?.eligible ? 'Eligible' : 'Below Threshold'})
              </div>
              <div className="p-3 bg-gray-50 rounded-lg border">
                <span className="font-semibold">Fee Clearance:</span>{' '}
                {eligibility.feeClearance?.satisfied ? 'Cleared / Not Required' : `Pending ₹${eligibility.feeClearance?.pendingTuitionBalance}`}
              </div>
              <div className="p-3 bg-gray-50 rounded-lg border">
                <span className="font-semibold">Regular / Backlog Fee:</span> ₹{eligibility.session?.exam_fee_regular} / ₹{eligibility.session?.exam_fee_supplementary_per_subject} per backlog
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold uppercase text-gray-500">Eligible Subjects</div>
              {[...(eligibility.regularSubjects || []), ...(eligibility.backlogSubjects || [])].length === 0 ? (
                <p className="text-xs text-gray-500">No eligible regular or backlog subjects found for this session.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {[...(eligibility.regularSubjects || []), ...(eligibility.backlogSubjects || [])].map((sub) => (
                    <label key={sub.subject_code} className="flex items-center gap-2 p-2.5 border rounded-lg text-xs cursor-pointer hover:bg-gray-50">
                      <input
                        type="checkbox"
                        checked={selectedSubjects.includes(sub.subject_code)}
                        onChange={() => toggleSubject(sub.subject_code)}
                      />
                      <span className="font-semibold">{sub.subject_code}</span>
                      <span className="text-gray-600 truncate">{sub.subject_name}</span>
                      <span className={`ml-auto px-2 py-0.5 rounded text-[10px] font-bold ${sub.attempt_type === 'BACKLOG' ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-800'}`}>
                        {sub.attempt_type} (Sem {sub.subject_semester})
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-3 items-end">
              <div className="flex-1 max-w-sm">
                <label className="block text-xs font-semibold text-gray-700 mb-1">Exam Fee Payment Reference (if applicable)</label>
                <input
                  type="text"
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder="UTR / Challan Reference"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={submitting || selectedSubjects.length === 0}
                className="px-5 py-2 bg-[#0b3578] text-white rounded-lg text-sm font-semibold hover:bg-[#0a2d66] disabled:opacity-50"
              >
                {submitting ? 'Submitting...' : 'Submit Exam Registration'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Hall Tickets */}
      <section className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-gray-900">2. Hall Tickets</h2>
        {hallTickets.length === 0 ? (
          <p className="text-xs text-gray-500">{loading ? 'Loading...' : 'No hall tickets issued yet.'}</p>
        ) : (
          <div className="space-y-2">
            {hallTickets.map((ht) => (
              <div key={ht.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 border rounded-lg text-xs">
                <div>
                  <div className="font-bold text-[#0b3578]">{ht.hall_ticket_number}</div>
                  <div className="text-gray-600">
                    {ht.academic_year} &bull; Sem {ht.semester} &bull; Centre: {ht.exam_centre} &bull; Status: <span className="font-semibold">{ht.status}</span>
                  </div>
                </div>
                {ht.status === 'ISSUED' && (
                  <a
                    href={`/api/student/examinations/hall-tickets/${ht.id}/pdf`}
                    className="px-3 py-1.5 bg-[#0b3578] text-white rounded-md font-semibold text-center hover:bg-[#0a2d66]"
                  >
                    Download PDF
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Registrations, Semester Results & Pending Backlogs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-3">
          <h2 className="text-base font-bold text-gray-900">3. My Exam Registrations</h2>
          {registrations.length === 0 ? (
            <p className="text-xs text-gray-500">No registrations submitted.</p>
          ) : (
            <div className="space-y-2">
              {registrations.map((r) => (
                <div key={r.id} className="p-3 border rounded-lg text-xs space-y-1">
                  <div className="flex justify-between font-semibold">
                    <span>Sem {r.semester} ({r.registration_type})</span>
                    <span className="text-[#0b3578]">{r.status}</span>
                  </div>
                  <div className="text-gray-600">
                    Subjects: {(r.subjects || []).map((s) => s.subject_code).join(', ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm space-y-3">
          <h2 className="text-base font-bold text-gray-900">4. Published Semester Results &amp; Progression</h2>
          {(academicSummary?.semesterResults || []).length === 0 ? (
            <p className="text-xs text-gray-500">No published semester results yet.</p>
          ) : (
            <div className="space-y-2">
              {academicSummary.semesterResults.map((sr) => (
                <div key={sr.id} className="p-3 border rounded-lg text-xs flex justify-between items-center">
                  <div>
                    <div className="font-semibold">Sem {sr.semester} ({sr.academic_year})</div>
                    <div className="text-gray-600">Credits: {sr.earned_credits} / {sr.registered_credits}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-[#0b3578]">SGPA: {sr.sgpa}</div>
                    <div className="text-gray-600">CGPA: {sr.cgpa}</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {pendingBacklogs.length > 0 && (
            <div className="pt-2 border-t">
              <div className="text-xs font-bold text-amber-700 mb-1">Pending Backlogs</div>
              <div className="flex flex-wrap gap-1.5">
                {pendingBacklogs.map((b) => (
                  <span key={b.id} className="px-2 py-0.5 bg-amber-50 border border-amber-200 text-amber-800 rounded text-[11px] font-medium">
                    {b.subject_code} (Sem {b.subject_semester})
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
