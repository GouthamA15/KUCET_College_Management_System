"use client";
import React, { useState, useEffect, useCallback, useMemo, useRef, Suspense } from "react";
import toast from "react-hot-toast";
import { useRouter, useSearchParams } from 'next/navigation';
import { validateRollNo } from "@/lib/rollNumber";
import LoadingSpinner from '@/components/ui/LoadingSpinner';
import { AdmissionModal } from "@/components/ui/edit-modals/AdmissionModal";
import AdmissionWorkspaceFilter from "@/components/staff/requests/AdmissionWorkspaceFilter";
import RealtimeListener from "@/components/RealtimeListener";
import FinalizeAllPreviewModal from "@/components/staff/admission/FinalizeAllPreviewModal";
import AdmissionFormExportToolbar, { downloadIndividualAdmissionForm } from "@/components/staff/admission/AdmissionFormExportToolbar";
import { Download } from "lucide-react";
import { 
    getDefaultAdmissionWorkspace, 
    normalizeAdmissionWorkspace, 
    matchesAdmissionWorkspace 
} from "@/lib/admission-workspace";

function FinalizeAdmissionContent() {
    const router = useRouter();
    const searchParams = useSearchParams();

    const urlExam = searchParams.get('exam') || searchParams.get('entrance_exam') || searchParams.get('intakeExam');
    const urlBranch = searchParams.get('branch') || searchParams.get('targetBranch');
    const urlYear = searchParams.get('year') || searchParams.get('entryYear') || searchParams.get('admission_year');

    const activeWorkspace = useMemo(() => {
        const normalized = normalizeAdmissionWorkspace({
            intakeExam: urlExam,
            targetBranch: urlBranch,
            entryYear: urlYear
        });
        const ws = normalized || getDefaultAdmissionWorkspace();
        if (ws.targetBranch === 'ALL' || ws.targetBranch === 'ALL BRANCHES') {
            ws.targetBranch = 'CSE'; // Force a specific branch, disallow ALL in Finalize
        }
        return ws;
    }, [urlExam, urlBranch, urlYear]);

    const [workspace, setWorkspace] = useState(activeWorkspace);
    const [drafts, setDrafts] = useState([]);
    const [loading, setLoading] = useState(false);
    const [rollNumbers, setRollNumbers] = useState({});
    const [finalizingId, setFinalizingId] = useState(null);
    const [generating, setGenerating] = useState(false);
    const [showFinalizeAllPreview, setShowFinalizeAllPreview] = useState(false);
    const [finalizingAll, setFinalizingAll] = useState(false);
    const [finalizeAllResults, setFinalizeAllResults] = useState(null);
    const [selectedIds, setSelectedIds] = useState([]);
    const [downloadingId, setDownloadingId] = useState(null);

    const visibleDraftIds = useMemo(() => drafts.map(d => d.id), [drafts]);
    const allVisibleSelected = visibleDraftIds.length > 0 && visibleDraftIds.every(id => selectedIds.includes(id));

    const toggleSelectAllVisible = () => {
        if (allVisibleSelected) {
            setSelectedIds([]);
        } else {
            setSelectedIds(visibleDraftIds);
        }
    };

    const toggleSelectOne = (id) => {
        setSelectedIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
    };

    const allRollNumbersFilled = useMemo(() => {
        if (!drafts || drafts.length === 0) return false;
        return drafts.every(d => {
            const roll = rollNumbers[d.id];
            return typeof roll === 'string' && roll.trim().length > 0;
        });
    }, [drafts, rollNumbers]);

    // Modal & Editing state
    const [selectedDraftId, setSelectedDraftId] = useState(null);
    const [detail, setDetail] = useState(null);
    const [fetchingDetail, setFetchingDetail] = useState(false);
    const [processing, setProcessing] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [editForm, setEditData] = useState({});
    const [rejectionMode, setRejectionMode] = useState(false);
    const [rejectionReason, setRejectionReason] = useState('');

    // Sync workspace when URL params change externally (browser back/forward, manual URL edit)
    // Uses prev refs to avoid setState cascades that would re-trigger on every re-render
    const prevUrlExam = useRef(urlExam);
    const prevUrlBranch = useRef(urlBranch);
    const prevUrlYear = useRef(urlYear);
    useEffect(() => {
        if (
            prevUrlExam.current !== urlExam ||
            prevUrlBranch.current !== urlBranch ||
            prevUrlYear.current !== urlYear
        ) {
            prevUrlExam.current = urlExam;
            prevUrlBranch.current = urlBranch;
            prevUrlYear.current = urlYear;
            setWorkspace(activeWorkspace);
        }
    }, [urlExam, urlBranch, urlYear, activeWorkspace]);

    const workspaceRef = useRef(workspace);
    // Ref updated inside effect to avoid illegal render-phase mutation
    useEffect(() => {
        workspaceRef.current = workspace;
    }, [workspace]);

    const fetchVerifiedDrafts = useCallback(async (currentWs = workspaceRef.current) => {
        if (!currentWs?.targetBranch || !currentWs?.intakeExam) return;
        setLoading(true);
        try {
            const queryParams = new URLSearchParams({
                branch: currentWs.targetBranch,
                entrance_exam: currentWs.intakeExam,
                status: 'PROCESSED',
                t: String(Date.now())
            });
            if (currentWs.entryYear) {
                queryParams.set('entry_year', String(currentWs.entryYear));
            }
            const res = await fetch(`/api/staff/admission/drafts?${queryParams.toString()}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to fetch drafts.');
            const sortedData = (data.data || []).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
            setDrafts(sortedData);
        } catch (error) {
            toast.error(error.message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchVerifiedDrafts(workspace);
    }, [workspace, fetchVerifiedDrafts]);

    const handleWorkspaceChange = (newWs) => {
        const validated = normalizeAdmissionWorkspace(newWs);
        if (!validated) return;
        setWorkspace(validated);
        setSelectedIds([]);
        const params = new URLSearchParams(searchParams.toString());
        params.set('exam', validated.intakeExam);
        params.set('branch', validated.targetBranch);
        params.set('year', String(validated.entryYear));
        router.replace(`/staff/admission/finalize?${params.toString()}`);
    };

    const fetchDetail = useCallback(async (id) => {
        setFetchingDetail(true);
        setIsEditing(false);
        setRejectionMode(false);
        setRejectionReason('');
        try {
            const res = await fetch(`/api/staff/admission/drafts/${id}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to fetch detail.');
            setDetail(data.data);
            setEditData(data.data);
            setSelectedDraftId(id);
        } catch (error) {
            toast.error(error.message);
        } finally {
            setFetchingDetail(false);
        }
    }, []);

    const handleSaveEdit = async () => {
        setProcessing(true);
        try {
            const res = await fetch(`/api/staff/admission/drafts/${detail.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(editForm),
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.error || 'Failed to update application.');
            }
            toast.success('Changes Saved Successfully');
            setDetail({ ...editForm });
            setIsEditing(false);
            fetchVerifiedDrafts();
        } catch (err) {
            toast.error(err.message);
        } finally {
            setProcessing(false);
        }
    };

    const handleReject = async () => {
        if (!detail) return;
        if (!rejectionReason.trim()) {
            toast.error('Please provide a reason for rejection.');
            return;
        }

        setProcessing(true);
        const toastId = toast.loading('Rejecting application...');
        try {
            const res = await fetch(`/api/staff/admission/drafts/${detail.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    status: 'REJECTED', 
                    rejection_reason: rejectionReason 
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Rejection failed.');

            toast.success('Application Rejected Successfully', { id: toastId });
            setDetail(null);
            setSelectedDraftId(null);
            setRejectionMode(false);
            setRejectionReason('');
            fetchVerifiedDrafts();
        } catch (error) {
            toast.error(error.message, { id: toastId });
        } finally {
            setProcessing(false);
        }
    };

    const handleFieldChange = useCallback((name, value) => {
        let val = value;
        if (name === 'inter_diploma_marks' && val !== '' && val !== '.') {
            const num = parseFloat(val);
            if (!isNaN(num)) {
                if (num > 1000) {
                    val = '1000';
                } else if (num < 0) {
                    val = '0';
                }
            }
        }
        setEditData(prev => ({ ...prev, [name]: val }));
    }, []);

    const handleRollNumberChange = (draftId, value) => {
        setRollNumbers(prev => ({ ...prev, [draftId]: value.toUpperCase() }));
    };

    const handleFinalize = async (draftId) => {
        const rollNo = rollNumbers[draftId];
        if (!rollNo) return;
        
        setFinalizingId(draftId);
        const toastId = toast.loading('Finalizing admission...');
        try {
            const res = await fetch(`/api/staff/admission/drafts/${draftId}/finalize`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ roll_no: rollNo }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Finalization failed.');
            
            toast.success('Student Admitted Successfully!', { id: toastId });
            fetchVerifiedDrafts();
        } catch (error) {
            toast.error(error.message, { id: toastId });
        } finally {
            setFinalizingId(null);
        }
    };

    const handleGenerateRollNumbers = async () => {
        if (drafts.length === 0) return;
        
        const targetYear = parseInt(workspace.entryYear, 10);
        if (!Number.isInteger(targetYear) || targetYear < 2000 || targetYear > 2100) {
          toast.error('Please specify a valid joining year (e.g. 2026)');
          return;
        }
        
        setGenerating(true);
        const toastId = toast.loading('Generating roll numbers...');
        try {
            if (workspace.targetBranch && workspace.targetBranch !== 'ALL') {
                const res = await fetch('/api/admissions/generate-roll-number', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        branch: workspace.targetBranch,
                        examType: workspace.intakeExam,
                        joiningYear: targetYear,
                        count: drafts.length,
                    }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Failed to generate roll numbers.');
                const list = data.rollNumbers || (data.rollNumber ? [data.rollNumber] : []);
                if (list.length !== drafts.length) throw new Error('Roll generation returned unexpected count');
                const nextMap = {};
                drafts.forEach((d, idx) => { nextMap[d.id] = String(list[idx]).toUpperCase(); });
                setRollNumbers(nextMap);
            } else {
                // Group drafts by branch for multi-branch generation
                const branchGroups = {};
                drafts.forEach(d => {
                    const b = d.branch || 'CSE';
                    if (!branchGroups[b]) branchGroups[b] = [];
                    branchGroups[b].push(d);
                });
                const nextMap = {};
                for (const [branchKey, groupDrafts] of Object.entries(branchGroups)) {
                    const res = await fetch('/api/admissions/generate-roll-number', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            branch: branchKey,
                            examType: workspace.intakeExam,
                            joiningYear: targetYear,
                            count: groupDrafts.length,
                        }),
                    });
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.error || `Failed to generate roll numbers for branch ${branchKey}.`);
                    const list = data.rollNumbers || (data.rollNumber ? [data.rollNumber] : []);
                    if (list.length !== groupDrafts.length) throw new Error(`Roll generation returned unexpected count for branch ${branchKey}`);
                    groupDrafts.forEach((d, idx) => { nextMap[d.id] = String(list[idx]).toUpperCase(); });
                }
                setRollNumbers(nextMap);
            }
            toast.success('Roll numbers generated.', { id: toastId });
        } catch (error) {
            toast.error(error.message, { id: toastId });
        } finally {
            setGenerating(false);
        }
    };

    const getRollValidation = (rollNo, draft) => {
        if (!rollNo) return { isValid: false, error: 'Roll number required' };
        const result = validateRollNo(rollNo);
        if (!result.isValid) return { isValid: false, error: 'Invalid Format' };
        if (result.branch !== draft.branch) return { isValid: false, error: `Branch Mismatch (Got ${result.branch})` };
        const expectedType = draft.entrance_exam === 'TG ECET' ? 'Lateral' : 'Regular';
        if (result.admissionType !== expectedType) return { isValid: false, error: `${draft.entrance_exam} must be ${expectedType}` };
        return { isValid: true };
    };

    const handleConfirmFinalizeAll = async () => {
        if (drafts.length === 0) return;

        const invalidItems = drafts.filter(d => !getRollValidation(rollNumbers[d.id], d).isValid);
        if (invalidItems.length > 0) {
            toast.error(`Cannot finalize: ${invalidItems.length} student(s) have missing or invalid roll numbers.`);
            return;
        }

        setFinalizingAll(true);
        const toastId = toast.loading('Finalizing all student admissions...');

        try {
            const items = drafts.map(d => ({
                draftId: d.id,
                roll_no: rollNumbers[d.id]
            }));

            const res = await fetch('/api/staff/admission/drafts/bulk-finalize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ items }),
            });

            const data = await res.json();
            if (!res.ok && !data.results) {
                throw new Error(data.error || 'Failed to bulk finalize admissions.');
            }

            setFinalizeAllResults(data);

            if (data.successful > 0 && data.failed === 0) {
                toast.success(`Successfully admitted all ${data.successful} students! Welcome emails sent.`, { id: toastId });
            } else if (data.successful > 0 && data.failed > 0) {
                toast.error(`Finalized ${data.successful} student(s), but ${data.failed} failed.`, { id: toastId });
            } else {
                toast.error(data.error || 'Bulk finalization failed.', { id: toastId });
            }

            // Refresh draft queue
            fetchVerifiedDrafts();
        } catch (error) {
            toast.error(error.message, { id: toastId });
        } finally {
            setFinalizingAll(false);
        }
    };

    // Realtime integration: Workspace-aware event dispatcher
    const handleRealtimeUpdate = useCallback((data) => {
        if (!data?.type) return;
        const { type, payload } = data;

        if ([
            'ADMISSION_DRAFT_CREATED', 'ADMISSION_DRAFT_UPDATED', 'ADMISSION_DRAFT_FINALIZED', 'ADMISSION_DRAFT_DELETED',
            'admission:created', 'admission:updated', 'admission:finalized', 'admission:deleted',
            'admission:draft:created', 'admission:draft:updated', 'admission:draft:finalized', 'admission:draft:deleted'
        ].includes(type)) {
            if (!payload || matchesAdmissionWorkspace(payload, workspaceRef.current)) {
                fetchVerifiedDrafts(workspaceRef.current);
            }
        }
    }, [fetchVerifiedDrafts]);

    return (
        <div className="w-full max-w-6xl mx-auto space-y-6 text-sm">
            <RealtimeListener onUpdate={handleRealtimeUpdate} />

            <header className="mb-4 flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold text-gray-800">Finalize Admissions</h1>
                    <p className="text-sm text-gray-600 mt-1">Generate roll numbers and confirm final admissions</p>
                </div>
                <div>
                    <button
                        type="button"
                        onClick={() => router.push('/staff/admission/dashboard')}
                        className="inline-flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 transition-colors"
                    >
                        <span>&larr;</span> <span>Return to Dashboard</span>
                    </button>
                </div>
            </header>

            {/* Canonical Shared Workspace Filter */}
            <AdmissionWorkspaceFilter
                workspace={workspace}
                onChange={handleWorkspaceChange}
                isLoading={loading}
                allowAllBranches={false}
                actions={
                    <button
                        type="button"
                        onClick={handleGenerateRollNumbers}
                        disabled={loading || generating || drafts.length === 0}
                        className="w-full px-6 py-2 border-2 border-gray-200 text-gray-600 text-sm font-medium rounded-md hover:bg-gray-50 transition-all shadow-sm disabled:opacity-50 cursor-pointer"
                    >
                        {generating ? 'Generating...' : 'Generate Roll Numbers'}
                    </button>
                }
            />

            <AdmissionFormExportToolbar
                workflow="finalize"
                workspace={workspace}
                eligibleCount={drafts.length}
                selectedIds={selectedIds}
                onClearSelection={() => setSelectedIds([])}
                disabled={loading || finalizingAll}
            />

            <div className="bg-white border border-gray-200 shadow-sm rounded-md overflow-hidden min-h-[400px]">
                {loading ? (
                    <div className="flex flex-col items-center justify-center py-24 text-gray-400">
                        <div className="animate-spin h-6 w-6 border-2 border-[#0b3578] border-t-transparent rounded-full mb-4"></div>
                        <p className="text-[10px] font-bold">Accessing {workspace.intakeExam} Queue...</p>
                    </div>
                ) : drafts.length === 0 ? (
                    <div className="text-center py-24 text-gray-400">
                      <span className="text-5xl block mb-6 opacity-20">📂</span>
                      <h3 className="text-[10px] font-bold text-gray-800">
                        No {workspace.intakeExam} verified drafts found for {workspace.targetBranch === 'ALL' ? 'All Branches' : workspace.targetBranch} ({workspace.entryYear})
                      </h3>
                      <p className="text-[10px] font-medium text-gray-500 mt-2 max-w-xs mx-auto">
                        Verify new applications in the Requests Center to populate this registry.
                      </p>
                    </div>
                ) : (
                    <>
                        <div className="hidden md:block overflow-x-auto">
                            <table className="min-w-full text-left border-collapse text-[11px]">
                                <thead className="bg-gray-50 text-gray-500 font-medium border-b border-gray-200">
                                    <tr>
                                        <th className="px-4 py-5 w-10 border-r border-gray-200 text-center">
                                            <input
                                                type="checkbox"
                                                checked={allVisibleSelected}
                                                onChange={toggleSelectAllVisible}
                                                aria-label="Select all visible verified records"
                                                title="Select all visible records"
                                                className="w-4 h-4 rounded border-slate-300 text-[#0b3578] focus:ring-[#0b3578] cursor-pointer"
                                            />
                                        </th>
                                        <th className="px-6 py-5 w-16 border-r border-gray-200">ID</th>
                                        <th className="px-6 py-5 border-r border-gray-200 w-full">Applicant Identity</th>
                                        <th className="px-6 py-5 w-[18ch] border-r border-gray-200">Institutional Roll Number</th>
                                        <th className="px-6 py-3.5 text-right">
                                            <div className="flex items-center justify-end">
                                                <button
                                                    type="button"
                                                    id="finalize-all-btn"
                                                    onClick={() => {
                                                        setFinalizeAllResults(null);
                                                        setShowFinalizeAllPreview(true);
                                                    }}
                                                    disabled={drafts.length === 0 || loading || finalizingAll || !allRollNumbersFilled}
                                                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0b3578] text-white rounded-md text-xs font-semibold hover:bg-blue-900 shadow-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap active:scale-95"
                                                    title={!allRollNumbersFilled ? "Please fill roll numbers for all students first" : "Preview roll number mapping and finalize all students"}
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                                                    </svg>
                                                    <span>Finalize All</span>
                                                </button>
                                            </div>
                                        </th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 text-sm">
                                    {drafts.map((draft, index) => {
                                        const validation = getRollValidation(rollNumbers[draft.id], draft);
                                        const hasValue = !!rollNumbers[draft.id];

                                        return (
                                            <tr key={draft.id} className="hover:bg-gray-50 transition-colors group">
                                                <td className="px-4 py-4 border-r border-gray-100 text-center">
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedIds.includes(draft.id)}
                                                        onChange={() => toggleSelectOne(draft.id)}
                                                        aria-label={`Select ${draft.name}`}
                                                        className="w-4 h-4 rounded border-slate-300 text-[#0b3578] focus:ring-[#0b3578] cursor-pointer"
                                                    />
                                                </td>
                                                <td className="px-6 py-4 text-gray-400 font-bold border-r border-gray-100">{index + 1}</td>
                                                <td className="px-6 py-4 font-medium text-gray-800 border-r border-gray-100">
                                                    <div className="flex flex-col">
                                                        <span>{draft.name}</span>
                                                        <span className="text-[9px] text-gray-400 font-medium lowercase mt-0.5">
                                                            {draft.email} • <span className="font-semibold text-[#0b3578] uppercase">{draft.branch}</span>
                                                        </span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 border-r border-gray-100">
                                                    <div className="space-y-1.5 flex flex-col items-center">
                                                        <input 
                                                            type="text"
                                                            maxLength={12}
                                                            placeholder={draft.entrance_exam === 'TG ECET' ? "e.g. 235670901L" : "e.g. 23567T0901"}
                                                            value={rollNumbers[draft.id] || ''}
                                                            onChange={e => handleRollNumberChange(draft.id, e.target.value)}
                                                            className={`block w-[16ch] text-center px-2 py-2 border-2 text-sm font-medium focus:outline-none transition-all rounded-md tracking-widest ${
                                                                !hasValue ? 'border-gray-100 bg-gray-50' :
                                                                validation.isValid ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
                                                            }`}
                                                        />
                                                        {hasValue && !validation.isValid && (
                                                            <div className="text-[9px] text-rose-600 font-medium px-1 flex items-center gap-1 w-[16ch] leading-tight text-center">
                                                                ⚠️ {validation.error}
                                                            </div>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 text-right">
                                                    <div className="flex items-center justify-end gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => downloadIndividualAdmissionForm({
                                                                draftId: draft.id,
                                                                workflow: 'finalize',
                                                                onStart: (id) => setDownloadingId(id),
                                                                onDone: () => setDownloadingId(null),
                                                            })}
                                                            disabled={downloadingId === draft.id}
                                                            title="Download Admission Form PDF"
                                                            aria-label={`Download admission form for ${draft.name}`}
                                                            className="inline-flex items-center justify-center px-2.5 py-2 border border-[#0b3578]/30 text-[#0b3578] bg-white hover:bg-blue-50 rounded-md transition-all disabled:opacity-50 cursor-pointer"
                                                        >
                                                            <Download className="w-4 h-4" />
                                                        </button>
                                                        <button 
                                                            onClick={() => fetchDetail(draft.id)}
                                                            disabled={fetchingDetail}
                                                            className="px-3 py-2 border-2 border-gray-800 text-gray-800 text-sm font-medium hover:bg-gray-50 rounded-md transition-all cursor-pointer"
                                                        >
                                                            {selectedDraftId === draft.id && fetchingDetail ? '...' : 'View/Edit'}
                                                        </button>
                                                        <button 
                                                            onClick={() => handleFinalize(draft.id)} 
                                                            disabled={!validation.isValid || finalizingId === draft.id} 
                                                            className="px-6 py-2 bg-[#0b3578] text-white rounded-md font-medium text-[10px] hover:bg-blue-900 shadow-lg shadow-blue-100 disabled:opacity-50 transition-all active:scale-95 cursor-pointer"
                                                        >
                                                            {finalizingId === draft.id ? 'Finalizing...' : 'Finalize'}
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        
                        <div className="md:hidden flex flex-col gap-4 p-4 bg-slate-50/50">
                            <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                                <span className="text-xs font-bold text-gray-700 uppercase tracking-wider">Queue ({drafts.length})</span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setFinalizeAllResults(null);
                                        setShowFinalizeAllPreview(true);
                                    }}
                                    disabled={drafts.length === 0 || loading || finalizingAll || !allRollNumbersFilled}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0b3578] text-white rounded-md text-xs font-bold hover:bg-blue-900 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                    title={!allRollNumbersFilled ? "Please fill roll numbers for all students first" : "Preview roll number mapping and finalize all students"}
                                >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                                    </svg>
                                    <span>Finalize All</span>
                                </button>
                            </div>
                            {drafts.map((draft, _index) => {
                                const validation = getRollValidation(rollNumbers[draft.id], draft);
                                const hasValue = !!rollNumbers[draft.id];
                                return (
                                    <div key={draft.id} className="bg-white border border-slate-200 rounded-lg p-4 shadow-sm flex flex-col gap-3">
                                        <div className="flex justify-between items-start border-b border-slate-100 pb-2 gap-2">
                                            <div className="flex items-start gap-2.5 min-w-0">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedIds.includes(draft.id)}
                                                    onChange={() => toggleSelectOne(draft.id)}
                                                    aria-label={`Select ${draft.name}`}
                                                    className="w-4 h-4 mt-0.5 shrink-0 rounded border-slate-300 text-[#0b3578] focus:ring-[#0b3578] cursor-pointer"
                                                />
                                                <div className="flex flex-col min-w-0">
                                                    <span className="font-bold text-gray-800 text-sm">{draft.name}</span>
                                                    <span className="text-[10px] text-gray-400 font-medium lowercase mt-0.5">
                                                        {draft.email} • <span className="font-semibold text-[#0b3578] uppercase">{draft.branch}</span>
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        
                                        <div className="flex flex-col gap-2">
                                            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Institutional Roll Number</label>
                                            <div className="space-y-1.5">
                                                <input 
                                                    type="text"
                                                    maxLength={12}
                                                    placeholder={draft.entrance_exam === 'TG ECET' ? "e.g. 235670901L" : "e.g. 23567T0901"}
                                                    value={rollNumbers[draft.id] || ''}
                                                    onChange={e => handleRollNumberChange(draft.id, e.target.value)}
                                                    className={`block w-[16ch] text-center px-2 py-2 border-2 text-sm font-medium focus:outline-none transition-all rounded-md tracking-widest ${
                                                        !hasValue ? 'border-gray-100 bg-gray-50' :
                                                        validation.isValid ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
                                                    }`}
                                                />
                                                {hasValue && !validation.isValid && (
                                                    <div className="text-[9px] text-rose-600 font-medium px-1 flex items-center gap-1 w-[16ch] leading-tight text-center">
                                                        ⚠️ {validation.error}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        
                                        <div className="flex gap-2 pt-2 border-t border-slate-100 mt-1">
                                            <button
                                                type="button"
                                                onClick={() => downloadIndividualAdmissionForm({
                                                    draftId: draft.id,
                                                    workflow: 'finalize',
                                                    onStart: (id) => setDownloadingId(id),
                                                    onDone: () => setDownloadingId(null),
                                                })}
                                                disabled={downloadingId === draft.id}
                                                title="Download Admission Form PDF"
                                                aria-label={`Download admission form for ${draft.name}`}
                                                className="px-3 py-2 border border-[#0b3578]/30 text-[#0b3578] bg-white hover:bg-blue-50 rounded-md transition-all disabled:opacity-50 cursor-pointer flex items-center justify-center"
                                            >
                                                <Download className="w-4 h-4" />
                                            </button>
                                            <button 
                                                onClick={() => fetchDetail(draft.id)}
                                                disabled={fetchingDetail}
                                                className="flex-1 py-2 border-2 border-gray-800 text-gray-800 text-xs font-bold hover:bg-gray-50 rounded-md transition-all uppercase cursor-pointer"
                                            >
                                                {selectedDraftId === draft.id && fetchingDetail ? '...' : 'View/Edit'}
                                            </button>
                                            <button 
                                                onClick={() => handleFinalize(draft.id)} 
                                                disabled={!validation.isValid || finalizingId === draft.id} 
                                                className="flex-1 py-2 bg-[#0b3578] text-white rounded-md font-bold text-xs uppercase hover:bg-blue-900 shadow-lg shadow-blue-100 disabled:opacity-50 transition-all active:scale-95 cursor-pointer"
                                            >
                                                {finalizingId === draft.id ? 'Finalizing...' : 'Finalize'}
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
            </div>

            {/* Audit Modal */}
            {detail && (
                <AdmissionModal
                    detail={{ ...detail, ...editForm }}
                    editForm={editForm}
                    isEditing={isEditing}
                    onFieldChange={handleFieldChange}
                    onToggleEditing={() => {
                        setIsEditing(prev => {
                            const next = !prev;
                            if (!prev && detail) setEditData(detail);
                            return next;
                        });
                    }}
                    onClose={() => setDetail(null)}
                    onSave={handleSaveEdit}
                    onReject={handleReject}
                    processing={processing}
                    rejectionMode={rejectionMode}
                    setRejectionMode={setRejectionMode}
                    rejectionReason={rejectionReason}
                    setRejectionReason={setRejectionReason}
                />
            )}

            {/* Bulk Finalize Preview Modal */}
            <FinalizeAllPreviewModal
                isOpen={showFinalizeAllPreview}
                onClose={() => {
                    if (!finalizingAll) {
                        setShowFinalizeAllPreview(false);
                        setFinalizeAllResults(null);
                    }
                }}
                drafts={drafts}
                rollNumbers={rollNumbers}
                getRollValidation={getRollValidation}
                workspace={workspace}
                onConfirmFinalizeAll={handleConfirmFinalizeAll}
                isFinalizing={finalizingAll}
                finalizationResults={finalizeAllResults}
            />
        </div>
    );
}

export default function FinalizeAdmissionPage() {
    return (
        <Suspense fallback={<LoadingSpinner label="Initializing Finalization Registry..." />}>
            <FinalizeAdmissionContent />
        </Suspense>
    );
}
