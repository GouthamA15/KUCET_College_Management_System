'use client';

import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';

export default function HodAcademicProgressionClient() {
  const [entryType, setEntryType] = useState('ALL');
  const [students, setStudents] = useState([]);
  const [branch, setBranch] = useState('');
  const [loading, setLoading] = useState(true);

  const loadCohort = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/staff/hod/academic-progression?entryType=${encodeURIComponent(entryType)}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || 'Failed to load progression cohort');
        return;
      }
      setBranch(data.branch || '');
      setStudents(data.students || []);
    } catch (_e) {
      toast.error('Unable to connect to academic progression service');
    } finally {
      setLoading(false);
    }
  }, [entryType]);

  useEffect(() => {
    const t = setTimeout(() => {
      loadCohort();
    }, 0);
    return () => clearTimeout(t);
  }, [loadCohort]);

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 space-y-5">
      <div className="bg-white border rounded-xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#0b3578]">Department Academic Progression &amp; Lateral-Entry Cohort</h1>
          <p className="text-xs text-gray-600 mt-1">Department: <span className="font-semibold">{branch || 'Assigned'}</span></p>
        </div>
        <select
          value={entryType}
          onChange={(e) => setEntryType(e.target.value)}
          className="border rounded-lg px-3 py-2 text-sm"
        >
          <option value="ALL">All Students (Regular + Lateral)</option>
          <option value="LATERAL">Lateral Entry Only (TG ECET)</option>
          <option value="REGULAR">Regular Entry Only (TG EAPCET)</option>
        </select>
      </div>

      <div className="bg-white border rounded-xl p-5 shadow-sm overflow-x-auto">
        {loading ? (
          <p className="text-xs text-gray-500">Loading cohort...</p>
        ) : students.length === 0 ? (
          <p className="text-xs text-gray-500">No students matched the selected filter.</p>
        ) : (
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-gray-50 border-b text-left">
                <th className="p-2">Roll No</th>
                <th className="p-2">Name</th>
                <th className="p-2">Pathway</th>
                <th className="p-2">Entry Year</th>
                <th className="p-2">Latest CGPA</th>
                <th className="p-2">Pending Backlogs</th>
                <th className="p-2">Latest Promotion</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="border-b">
                  <td className="p-2 font-semibold">{s.roll_no}</td>
                  <td className="p-2">{s.name}</td>
                  <td className="p-2">
                    <span className={`px-2 py-0.5 rounded font-bold text-[10px] ${s.entryType === 'LATERAL' ? 'bg-indigo-100 text-indigo-800' : 'bg-gray-100 text-gray-700'}`}>
                      {s.entryType}
                    </span>
                  </td>
                  <td className="p-2">{s.entryYear}</td>
                  <td className="p-2">{s.latestCgpa ?? '—'}</td>
                  <td className="p-2">{s.pendingBacklogCount}</td>
                  <td className="p-2">{s.latestPromotion?.decision || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
