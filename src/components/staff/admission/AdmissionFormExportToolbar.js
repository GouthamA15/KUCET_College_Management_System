'use client';

import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Download, FileArchive, ListChecks, X } from 'lucide-react';

function extractFilenameFromDisposition(header, fallback) {
  if (!header) return fallback;
  const match = /filename="([^"]+)"/i.exec(header);
  return match ? match[1] : fallback;
}

function parseSummaryHeader(header) {
  if (!header) return null;
  try {
    return JSON.parse(atob(header));
  } catch {
    return null;
  }
}

function saveBlobAsFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Triggers a single student's admission form PDF download from the protected staff endpoint.
 */
export async function downloadIndividualAdmissionForm({ draftId, workflow, onStart, onDone }) {
  if (!draftId) return;
  onStart?.(draftId);
  const toastId = toast.loading('Generating admission form PDF...');
  try {
    const res = await fetch(
      `/api/staff/admission/forms/${encodeURIComponent(draftId)}/download?workflow=${encodeURIComponent(workflow)}`,
      { method: 'GET' }
    );
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to download admission form.');
    }
    const blob = await res.blob();
    const filename = extractFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `APP-${draftId}_Admission_Form.pdf`
    );
    saveBlobAsFile(blob, filename);
    toast.success('Admission form downloaded.', { id: toastId });
  } catch (err) {
    toast.error(err.message || 'Download failed.', { id: toastId });
  } finally {
    onDone?.(draftId);
  }
}

export default function AdmissionFormExportToolbar({
  workflow,
  workspace,
  eligibleCount = 0,
  selectedIds = [],
  onClearSelection,
  disabled = false,
}) {
  const [exporting, setExporting] = useState(false);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  const selectedCount = selectedIds.length;
  const branchLabel =
    !workspace?.targetBranch || workspace.targetBranch === 'ALL' || workspace.targetBranch === 'ALL BRANCHES'
      ? 'All Branches'
      : workspace.targetBranch;

  const runBulkExport = async (payload, label) => {
    setExporting(true);
    const toastId = toast.loading(label || 'Preparing ZIP archive...');
    try {
      const res = await fetch('/api/staff/admission/forms/bulk-download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workflow,
          ...payload,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Bulk export failed.');
      }

      const blob = await res.blob();
      const summary = parseSummaryHeader(res.headers.get('X-Export-Summary'));
      const filename = extractFilenameFromDisposition(
        res.headers.get('Content-Disposition'),
        `${workflow}_Admission_Forms.zip`
      );
      saveBlobAsFile(blob, filename);

      if (summary) {
        const skipped =
          (summary.notFoundCount || 0) +
          (summary.wrongWorkflowCount || 0) +
          (summary.wrongBranchCount || 0) +
          (summary.failedCount || 0);
        if (skipped > 0) {
          toast.success(
            `Downloaded ${summary.generated} PDF(s). ${skipped} skipped/failed — see EXPORT_SUMMARY.txt inside ZIP.`,
            { id: toastId, duration: 6000 }
          );
        } else if ((summary.duplicateCount || 0) > 0) {
          toast.success(
            `Downloaded ${summary.generated} PDF(s) (${summary.duplicateCount} duplicate(s) ignored).`,
            { id: toastId, duration: 5000 }
          );
        } else {
          toast.success(`Downloaded ${summary.generated} admission form(s) as ZIP.`, { id: toastId });
        }
      } else {
        toast.success('Admission forms ZIP downloaded.', { id: toastId });
      }
      return true;
    } catch (err) {
      toast.error(err.message || 'Failed to export admission forms.', { id: toastId });
      return false;
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadBranch = () => {
    runBulkExport(
      {
        mode: 'branch',
        branch: workspace?.targetBranch || 'ALL',
        entranceExam: workspace?.intakeExam || null,
        entryYear: workspace?.entryYear || null,
      },
      `Generating ZIP for ${branchLabel}...`
    );
  };

  const handleDownloadSelected = () => {
    if (selectedCount === 0) return;
    runBulkExport(
      {
        mode: 'selected',
        branch: workspace?.targetBranch || 'ALL',
        ids: selectedIds,
      },
      `Generating ZIP for ${selectedCount} selected form(s)...`
    );
  };

  const handleValidateCustomList = async () => {
    if (!customInput.trim()) {
      toast.error('Please paste one or more application IDs or roll numbers.');
      return;
    }
    setValidating(true);
    try {
      const res = await fetch('/api/staff/admission/forms/validate-identifiers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workflow,
          identifiers: customInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Validation failed.');
      setValidationResult(data);
    } catch (err) {
      toast.error(err.message || 'Failed to validate identifiers.');
    } finally {
      setValidating(false);
    }
  };

  const handleDownloadCustom = async () => {
    if (!customInput.trim()) {
      toast.error('Please paste one or more application IDs or roll numbers.');
      return;
    }
    const ok = await runBulkExport(
      {
        mode: 'custom',
        branch: workspace?.targetBranch || 'ALL',
        identifiers: customInput,
      },
      'Validating list and generating ZIP...'
    );
    if (ok) {
      setShowCustomModal(false);
    }
  };

  const isBusy = disabled || exporting;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <FileArchive className="w-4 h-4 text-[#0b3578]" />
          <span className="font-semibold text-slate-700">Admission Form Exports:</span>
          <span className="text-slate-500">
            {branchLabel} ({eligibleCount} eligible)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedCount > 0 && (
            <>
              <button
                type="button"
                onClick={handleDownloadSelected}
                disabled={isBusy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0b3578] hover:bg-blue-900 text-white text-xs font-semibold rounded-md shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Selected Forms ({selectedCount})</span>
              </button>
              <button
                type="button"
                onClick={onClearSelection}
                disabled={isBusy}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-600 text-xs font-medium rounded-md transition-colors disabled:opacity-50 cursor-pointer"
              >
                Clear
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleDownloadBranch}
            disabled={isBusy || eligibleCount === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#0b3578]/30 text-[#0b3578] hover:bg-blue-50 text-xs font-semibold rounded-md shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
            title={`Download all eligible ${workflow} forms for ${branchLabel} as ZIP`}
          >
            <FileArchive className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Download Branch Forms'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setValidationResult(null);
              setShowCustomModal(true);
            }}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-semibold rounded-md shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>Custom List ZIP</span>
          </button>
        </div>
      </div>

      {showCustomModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => !exporting && setShowCustomModal(false)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-[#0b3578] text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-sm">Custom Student List Export</h3>
                <p className="text-[11px] text-blue-100 mt-0.5">
                  Workflow: {workflow === 'finalize' ? 'Admission Finalize (Verified)' : 'Admission Draft'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => !exporting && setShowCustomModal(false)}
                className="p-1 text-white/80 hover:text-white rounded-md hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Application IDs or Roll Numbers
                </label>
                <textarea
                  rows={5}
                  value={customInput}
                  onChange={(e) => {
                    setCustomInput(e.target.value);
                    setValidationResult(null);
                  }}
                  placeholder={'One per line or comma-separated\ne.g.\nAPP-101\n102\n26567T0901'}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0b3578]/20 focus:border-[#0b3578]"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Whitespace is trimmed, blank lines ignored, and duplicates detected automatically.
                </p>
              </div>

              {validationResult && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <div><span className="text-slate-500">Provided:</span> <strong>{validationResult.totalProvided}</strong></div>
                    <div className="text-emerald-700"><span>Valid:</span> <strong>{validationResult.validCount}</strong></div>
                    <div className="text-amber-700"><span>Duplicates:</span> <strong>{validationResult.duplicates?.length || 0}</strong></div>
                    <div className="text-rose-700"><span>Not Found:</span> <strong>{validationResult.notFound?.length || 0}</strong></div>
                    <div className="text-orange-700"><span>Not Eligible:</span> <strong>{validationResult.wrongWorkflow?.length || 0}</strong></div>
                  </div>
                  {validationResult.notFound?.length > 0 && (
                    <p className="text-[11px] text-rose-700 break-words">
                      <strong>Not found:</strong> {validationResult.notFound.join(', ')}
                    </p>
                  )}
                  {validationResult.wrongWorkflow?.length > 0 && (
                    <p className="text-[11px] text-orange-700 break-words">
                      <strong>Wrong workflow:</strong> {validationResult.wrongWorkflow.join(', ')}
                    </p>
                  )}
                  {validationResult.duplicates?.length > 0 && (
                    <p className="text-[11px] text-amber-700 break-words">
                      <strong>Duplicates:</strong> {validationResult.duplicates.join(', ')}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleValidateCustomList}
                disabled={validating || exporting || !customInput.trim()}
                className="px-3.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-md disabled:opacity-50 cursor-pointer"
              >
                {validating ? 'Validating...' : 'Validate List'}
              </button>
              <button
                type="button"
                onClick={handleDownloadCustom}
                disabled={exporting || !customInput.trim() || (validationResult && validationResult.validCount === 0)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#0b3578] hover:bg-blue-900 text-white text-xs font-semibold rounded-md disabled:opacity-50 cursor-pointer"
              >
                <FileArchive className="w-3.5 h-3.5" />
                <span>{exporting ? 'Generating ZIP...' : 'Download ZIP'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
