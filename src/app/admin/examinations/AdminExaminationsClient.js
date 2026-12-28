'use client';

import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';

export default function AdminExaminationsClient() {
  const [regulations, setRegulations] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [registrations, setRegistrations] = useState([]);
  const [loading, setLoading] = useState(true);

  const [sessionForm, setSessionForm] = useState({
    session_code: '',
    title: '',
    academic_year: '2025-26',
    semester: 3,
    regulation_id: '',
    exam_fee_regular: 0,
    exam_fee_supplementary_per_subject: 0,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [regRes, sesRes] = await Promise.all([
        fetch('/api/admin/examinations/regulations', { cache: 'no-store' }),
        fetch('/api/admin/examinations/sessions', { cache: 'no-store' }),
      ]);
      const regData = await regRes.json();
      const sesData = await sesRes.json();
      setRegulations(regData.regulations || []);
      setSessions(sesData.sessions || []);
    } catch (_e) {
      toast.error('Failed to load examination administration data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      loadData();
    }, 0);
    return () => clearTimeout(t);
  }, [loadData]);

  const loadRegistrations = async (sessionId) => {
    setSelectedSessionId(sessionId);
    if (!sessionId) {
      setRegistrations([]);
      return;
    }
    const res = await fetch(`/api/admin/examinations/registrations?examSessionId=${encodeURIComponent(sessionId)}`);
    const data = await res.json();
    if (res.ok) setRegistrations(data.registrations || []);
  };

  const handleCreateSession = async (e) => {
    e.preventDefault();
    const res = await fetch('/api/admin/examinations/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...sessionForm,
        semester: Number(sessionForm.semester),
        regulation_id: Number(sessionForm.regulation_id),
        exam_fee_regular: Number(sessionForm.exam_fee_regular),
        exam_fee_supplementary_per_subject: Number(sessionForm.exam_fee_supplementary_per_subject),
        status: 'OPEN',
      }),
    });
    const data = await res.json();
    if (res.ok) {
      toast.success('Exam session created');
      loadData();
    } else {
      toast.error(data.error || 'Failed to create exam session');
    }
  };

  const handleRegistrationAction = async (registrationId, action, hallTicketId = null) => {
    const res = await fetch('/api/admin/examinations/registrations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, registrationId, hallTicketId }),
    });
    const data = await res.json();
    if (res.ok) {
      toast.success(`Action ${action} completed`);
      loadRegistrations(selectedSessionId);
    } else {
      toast.error(data.error || `Action ${action} failed`);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 space-y-6">
      <div className="bg-white border rounded-xl p-5 shadow-sm">
        <h1 className="text-xl font-bold text-[#0b3578]">Examination, Hall-Ticket &amp; Regulation Console</h1>
        <p className="text-xs text-gray-600 mt-1">
          Only verified Kakatiya University / KUCET regulations (`is_verified = true`) may be used for examination sessions, hall tickets, SGPA/CGPA, and promotions.
        </p>
      </div>

      {/* Regulations Status */}
      <section className="bg-white border rounded-xl p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-gray-900">1. Academic Regulations</h2>
        {regulations.length === 0 ? (
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 p-3 rounded-lg">
            {loading ? 'Loading...' : 'No academic regulations configured yet. Configure and verify a Kakatiya University / KUCET regulation before opening exam sessions.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {regulations.map((r) => (
              <div key={r.id} className="p-3 border rounded-lg text-xs flex justify-between items-center">
                <div>
                  <div className="font-bold text-[#0b3578]">{r.regulation_code} — {r.name}</div>
                  <div className="text-gray-600">Effective: {r.effective_from_year} &bull; Attendance Min: {r.min_attendance_percent}%</div>
                </div>
                <span className={`px-2 py-0.5 rounded font-bold ${r.is_verified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                  {r.is_verified ? 'VERIFIED' : 'UNVERIFIED'}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Create Session */}
      <section className="bg-white border rounded-xl p-5 shadow-sm space-y-4">
        <h2 className="text-base font-bold text-gray-900">2. Examination Sessions</h2>
        <form onSubmit={handleCreateSession} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <input
            type="text"
            placeholder="Session Code (e.g. NOV25-SEM3)"
            value={sessionForm.session_code}
            onChange={(e) => setSessionForm((p) => ({ ...p, session_code: e.target.value }))}
            className="border rounded-lg px-3 py-2"
            required
          />
          <input
            type="text"
            placeholder="Title"
            value={sessionForm.title}
            onChange={(e) => setSessionForm((p) => ({ ...p, title: e.target.value }))}
            className="border rounded-lg px-3 py-2"
            required
          />
          <input
            type="text"
            placeholder="Academic Year (e.g. 2025-26)"
            value={sessionForm.academic_year}
            onChange={(e) => setSessionForm((p) => ({ ...p, academic_year: e.target.value }))}
            className="border rounded-lg px-3 py-2"
            required
          />
          <input
            type="number"
            min={1}
            max={8}
            value={sessionForm.semester}
            onChange={(e) => setSessionForm((p) => ({ ...p, semester: e.target.value }))}
            className="border rounded-lg px-3 py-2"
            required
          />
          <select
            value={sessionForm.regulation_id}
            onChange={(e) => setSessionForm((p) => ({ ...p, regulation_id: e.target.value }))}
            className="border rounded-lg px-3 py-2"
            required
          >
            <option value="">-- Verified Regulation --</option>
            {regulations.filter((r) => r.is_verified).map((r) => (
              <option key={r.id} value={r.id}>{r.regulation_code}</option>
            ))}
          </select>
          <button type="submit" className="bg-[#0b3578] text-white rounded-lg px-4 py-2 font-semibold hover:bg-[#0a2d66]">
            Create &amp; Open Session
          </button>
        </form>

        <div className="pt-2">
          <label className="block text-xs font-semibold text-gray-700 mb-1">Inspect Registrations by Session</label>
          <select
            value={selectedSessionId}
            onChange={(e) => loadRegistrations(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm w-full max-w-md"
          >
            <option value="">-- Select Session --</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.session_code} — {s.title} ({s.status})
              </option>
            ))}
          </select>
        </div>

        {registrations.length > 0 && (
          <div className="overflow-x-auto pt-2">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-gray-50 border-b text-left">
                  <th className="p-2">Roll No</th>
                  <th className="p-2">Student</th>
                  <th className="p-2">Type</th>
                  <th className="p-2">Attendance</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Hall Ticket</th>
                  <th className="p-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {registrations.map((reg) => (
                  <tr key={reg.id} className="border-b">
                    <td className="p-2 font-semibold">{reg.roll_no}</td>
                    <td className="p-2">{reg.student_name}</td>
                    <td className="p-2">{reg.registration_type}</td>
                    <td className="p-2">{reg.attendance_percent_snapshot ?? '—'}% ({reg.attendance_eligible ? 'OK' : 'Low'})</td>
                    <td className="p-2 font-semibold">{reg.status}</td>
                    <td className="p-2">{reg.hall_ticket?.hall_ticket_number || 'Not Issued'}</td>
                    <td className="p-2 flex flex-wrap gap-1.5">
                      <button onClick={() => handleRegistrationAction(reg.id, 'APPROVE')} className="px-2 py-1 bg-blue-600 text-white rounded">Approve</button>
                      <button onClick={() => handleRegistrationAction(reg.id, 'ISSUE_HALL_TICKET')} className="px-2 py-1 bg-emerald-600 text-white rounded">Issue HT</button>
                      {reg.hall_ticket?.status === 'ISSUED' && (
                        <button onClick={() => handleRegistrationAction(reg.id, 'REVOKE_HALL_TICKET', reg.hall_ticket.id)} className="px-2 py-1 bg-red-600 text-white rounded">Revoke HT</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
