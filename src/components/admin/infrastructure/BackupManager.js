'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import { formatDate } from '@/lib/date';

const FETCH_TIMEOUT_MS = 15000;
const DEFAULT_META = {
  schedule: '0 2 * * *',
  scheduleLabel: '02:00 AM IST',
  timezone: 'Asia/Kolkata',
  retentionDays: 14,
  totalCount: 0,
  verifiedCount: 0,
  unreadableCount: 0,
  mismatchCount: 0,
  isOverdue: false,
  offsiteStatus: null,
};

async function parseJsonSafe(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: `Unexpected server response (HTTP ${res.status})` };
  }
}

function extractApiError(data, fallback) {
  return data?.error || data?.message || fallback;
}

export default function BackupManager() {
  const [backups, setBackups] = useState([]);
  const [meta, setMeta] = useState(DEFAULT_META);
  const [viewState, setViewState] = useState('loading'); // 'loading' | 'ready' | 'error'
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [triggering, setTriggering] = useState(false);
  const [restoreModal, setRestoreModal] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [confirmString, setConfirmString] = useState('');
  const [restoreTarget, setRestoreTarget] = useState('staging');
  const [confirmTargetDatabase, setConfirmTargetDatabase] = useState('');
  const abortControllerRef = useRef(null);

  const applyBackupsResponse = useCallback((res, data) => {
    if (res.ok) {
      setBackups(Array.isArray(data.backups) ? data.backups : []);
      if (data.meta) {
        setMeta((prev) => ({ ...prev, ...data.meta }));
      }
      setViewState('ready');
    } else {
      const msg =
        res.status === 401
          ? 'Administrator authentication required or session expired. Please sign in again.'
          : res.status === 403
            ? 'Permission denied: Super Admin access is required.'
            : extractApiError(data, `Failed to load backup registry (HTTP ${res.status}).`);
      setErrorMessage(msg);
      setViewState('error');
      toast.error(msg);
    }
  }, []);

  const applyBackupsError = useCallback((err) => {
    if (err?.name === 'AbortError') {
      const timeoutMsg = 'Backup registry request timed out after 15 seconds.';
      setErrorMessage(timeoutMsg);
      setViewState('error');
      toast.error(timeoutMsg);
    } else {
      const connMsg = 'Connection error while fetching backup registry.';
      setErrorMessage(connMsg);
      setViewState('error');
      toast.error(connMsg);
    }
  }, []);

  const fetchBackups = useCallback(async ({ isRefresh = false } = {}) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    if (isRefresh) {
      setRefreshing(true);
    } else {
      setViewState('loading');
    }
    setErrorMessage(null);

    try {
      const res = await fetch('/api/admin/infrastructure/backups', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
      });
      const data = await parseJsonSafe(res);
      applyBackupsResponse(res, data);
    } catch (err) {
      applyBackupsError(err);
    } finally {
      clearTimeout(timeoutId);
      setRefreshing(false);
    }
  }, [applyBackupsResponse, applyBackupsError]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    fetch('/api/admin/infrastructure/backups', {
      method: 'GET',
      cache: 'no-store',
      credentials: 'include',
      signal: controller.signal,
    })
      .then(async (res) => ({ res, data: await parseJsonSafe(res) }))
      .then(({ res, data }) => {
        if (!active) return;
        applyBackupsResponse(res, data);
      })
      .catch((err) => {
        if (!active) return;
        applyBackupsError(err);
      })
      .finally(() => {
        clearTimeout(timeoutId);
      });

    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [applyBackupsResponse, applyBackupsError]);

  const handleManualBackup = async () => {
    if (!confirm(`This will generate a full database snapshot, verify its integrity, compress it, and enforce the ${meta.retentionDays}-day retention policy. Proceed?`)) return;

    setTriggering(true);
    const toastId = toast.loading('Generating consistent database snapshot...');
    try {
      const res = await fetch('/api/admin/infrastructure/backups', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await parseJsonSafe(res);
      if (res.ok) {
        toast.success(data.message || 'Manual backup successfully created.', { id: toastId });
        await fetchBackups({ isRefresh: true });
      } else {
        toast.error(`Backup failed: ${extractApiError(data, 'Unknown error')}`, { id: toastId });
      }
    } catch (_error) {
      toast.error('Failed to trigger backup execution.', { id: toastId });
    } finally {
      setTriggering(false);
    }
  };

  const handleRestore = async () => {
    if (!restoreModal) return;
    const filename = restoreModal.filename || restoreModal.name;

    setRestoring(true);
    const toastId = toast.loading(`Initiating safety snapshot and restoring from ${filename}...`);
    try {
      const res = await fetch('/api/admin/infrastructure/backups/restore', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename,
          confirmPhrase: confirmString,
          target: restoreTarget,
          confirmTargetDatabase: confirmTargetDatabase.trim(),
        }),
      });
      const data = await parseJsonSafe(res);
      if (res.ok) {
        toast.success(
          `Database restored successfully! Verified ${data.verifiedTables || 'all'} tables. Emergency backup: ${data.emergencyBackupFilename || 'Created'}.`,
          { id: toastId, duration: 6000 }
        );
        setRestoreModal(null);
        setConfirmString('');
        setConfirmTargetDatabase('');
        await fetchBackups({ isRefresh: true });
      } else {
        toast.error(`Restoration failed: ${extractApiError(data, 'Unknown error')}`, { id: toastId });
      }
    } catch (_error) {
      toast.error('Critical error during restoration pipeline.', { id: toastId });
    } finally {
      setRestoring(false);
    }
  };

  const formatBytes = (bytes) => {
    if (!bytes || bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const getTypeBadge = (backup) => {
    if (backup.isEmergency || backup.backup_type === 'EMERGENCY_PRE_RESTORE') {
      return (
        <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-amber-100 text-amber-800 rounded-xs border border-amber-200">
          Emergency Snapshot
        </span>
      );
    }
    if (backup.backup_type === 'MANUAL') {
      return (
        <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-blue-100 text-blue-800 rounded-xs border border-blue-200">
          Manual Dump
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-emerald-100 text-emerald-800 rounded-xs border border-emerald-200">
        Scheduled Daily
      </span>
    );
  };

  const getIntegrityBadge = (backup) => {
    if (backup.readable === false || backup.checksum_status === 'UNREADABLE') {
      return (
        <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-rose-100 text-rose-800 rounded-xs border border-rose-200">
          Unreadable (Permissions)
        </span>
      );
    }
    if (backup.checksum_status === 'MISMATCH') {
      return (
        <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-rose-100 text-rose-800 rounded-xs border border-rose-200">
          Checksum Mismatch
        </span>
      );
    }
    if (backup.checksum_status === 'VERIFIED') {
      return (
        <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-emerald-50 text-emerald-700 rounded-xs border border-emerald-200">
          SHA-256 Verified
        </span>
      );
    }
    if (backup.checksum_status === 'MISSING') {
      return (
        <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-amber-50 text-amber-700 rounded-xs border border-amber-200">
          No Sidecar
        </span>
      );
    }
    return null;
  };

  const isLoading = viewState === 'loading';
  const offsiteStatusValue = meta?.offsiteStatus?.status || 'not_configured';
  const offsiteHealthy = offsiteStatusValue === 'ok' || offsiteStatusValue === 'SUCCESS';

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Action Bar */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center bg-white p-4 sm:p-6 border border-slate-200 shadow-sm rounded-sm gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-black text-slate-800 uppercase tracking-widest">
              Database Backup & Recovery Engine
            </h3>
            <span className="px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-slate-100 text-slate-600 rounded-xs border border-slate-200">
              {meta.retentionDays}-Day Retention
            </span>
          </div>
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">
            Automated Daily at {meta.scheduleLabel} • SHA-256 Verified • Guarded Pre-Restore Snapshots
          </p>
        </div>
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => fetchBackups({ isRefresh: viewState === 'ready' })}
            disabled={isLoading || refreshing}
            className="px-4 h-11 border border-slate-200 text-slate-600 text-[11px] font-black uppercase tracking-widest rounded-sm hover:bg-slate-50 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            title="Refresh Backups List"
          >
            <svg className={`w-3.5 h-3.5 ${isLoading || refreshing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={handleManualBackup}
            disabled={triggering || isLoading}
            className="flex-1 sm:flex-none px-6 h-11 bg-slate-800 text-white text-[11px] font-black uppercase tracking-[0.2em] rounded-sm hover:bg-slate-900 transition-all shadow-md disabled:bg-slate-300 disabled:cursor-not-allowed flex items-center justify-center gap-3"
          >
            {triggering ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                <span>Exporting...</span>
              </>
            ) : (
              <span>Create Backup Now</span>
            )}
          </button>
        </div>
      </div>

      {/* Operational Health Banners */}
      {viewState === 'ready' && (meta.unreadableCount > 0 || meta.mismatchCount > 0 || !offsiteHealthy || meta.isOverdue) && (
        <div className="bg-amber-50 border border-amber-200 rounded-sm p-4 text-amber-900 text-xs space-y-1">
          <div className="font-black uppercase tracking-wider text-[11px]">Backup Protection Warnings</div>
          {meta.unreadableCount > 0 && (
            <p>• {meta.unreadableCount} backup file(s) on disk are unreadable by the application service account (check file permissions/group).</p>
          )}
          {meta.mismatchCount > 0 && (
            <p>• {meta.mismatchCount} backup file(s) failed SHA-256 checksum verification.</p>
          )}
          {meta.isOverdue && (
            <p>• No verified readable backup within the last 25 hours.</p>
          )}
          {!offsiteHealthy && (
            <p>• Offsite backup sync status: <strong className="uppercase">{offsiteStatusValue}</strong> (local backups only).</p>
          )}
        </div>
      )}

      {/* Explicit Error Banner */}
      {viewState === 'error' && (
        <div role="alert" className="bg-rose-50 border border-rose-200 rounded-sm p-5 text-rose-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-black uppercase tracking-wider">Backup Registry Unavailable</div>
            <p className="text-xs font-medium text-rose-700">{errorMessage}</p>
          </div>
          <button
            type="button"
            onClick={() => fetchBackups()}
            className="px-4 py-2 bg-rose-600 text-white text-[11px] font-black uppercase tracking-widest rounded-xs hover:bg-rose-700 shrink-0"
          >
            Retry Scan
          </button>
        </div>
      )}

      {/* Backups List */}
      <div className="bg-white border border-slate-200 shadow-sm rounded-sm overflow-hidden">
        <div className="bg-slate-50 px-4 sm:px-6 md:px-8 py-4 border-b border-slate-200 flex justify-between items-center">
          <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
            Persistent VPS Storage Backups ({backups.length} Available{meta.verifiedCount ? `, ${meta.verifiedCount} Verified` : ''})
          </span>
          <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest hidden sm:inline">
            Auto-Pruned &gt; {meta.retentionDays} Days
          </span>
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-white">
                <th className="px-4 sm:px-8 py-4 text-left text-[9px] font-black text-slate-400 uppercase tracking-widest">Filename / Checksum</th>
                <th className="px-4 sm:px-8 py-4 text-left text-[9px] font-black text-slate-400 uppercase tracking-widest">Type &amp; Integrity</th>
                <th className="px-4 sm:px-8 py-4 text-left text-[9px] font-black text-slate-400 uppercase tracking-widest">Timestamp</th>
                <th className="px-4 sm:px-8 py-4 text-left text-[9px] font-black text-slate-400 uppercase tracking-widest">Size</th>
                <th className="px-4 sm:px-8 py-4 text-right text-[9px] font-black text-slate-400 uppercase tracking-widest">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {isLoading ? (
                <tr>
                  <td colSpan="5" className="px-4 sm:px-8 py-20 text-center">
                    <div className="flex flex-col items-center gap-4">
                      <div className="w-10 h-10 border-4 border-slate-100 border-t-blue-600 rounded-full animate-spin"></div>
                      <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                        Scanning backup registry...
                      </span>
                    </div>
                  </td>
                </tr>
              ) : viewState === 'error' ? (
                <tr>
                  <td colSpan="5" className="px-4 sm:px-8 py-16 text-center text-rose-600 text-xs font-bold uppercase tracking-widest">
                    Unable to load backup registry. See error alert above.
                  </td>
                </tr>
              ) : backups.length === 0 ? (
                <tr>
                  <td colSpan="5" className="px-4 sm:px-8 py-20 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">
                    No previous backups detected on disk.
                  </td>
                </tr>
              ) : (
                backups.map((b) => {
                  const filename = b.filename || b.name;
                  const canAccess = b.readable !== false && b.checksum_status !== 'MISMATCH';
                  return (
                    <tr key={filename} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 sm:px-8 py-5">
                        <div className="flex flex-col">
                          <span className="text-xs font-black text-slate-700 font-mono">{filename}</span>
                          {b.checksum_sha256 && (
                            <span className="text-[9px] font-mono text-slate-400 mt-1 uppercase truncate max-w-md">
                              SHA256: {b.checksum_sha256}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 sm:px-8 py-5">
                        <div className="flex flex-wrap gap-1.5">
                          {getTypeBadge(b)}
                          {getIntegrityBadge(b)}
                        </div>
                      </td>
                      <td className="px-4 sm:px-8 py-5">
                        <span className="text-xs font-bold text-slate-600">{formatDate(b.created_at)}</span>
                      </td>
                      <td className="px-4 sm:px-8 py-5">
                        <span className="text-xs font-bold text-slate-600 font-mono">{formatBytes(b.size)}</span>
                      </td>
                      <td className="px-4 sm:px-8 py-5 text-right">
                        <div className="flex items-center justify-end gap-2.5">
                          {canAccess ? (
                            <a
                              href={`/api/admin/infrastructure/backups/download/${encodeURIComponent(filename)}`}
                              download={filename}
                              className="px-3.5 py-1.5 border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-700 hover:bg-slate-100 transition-all rounded-xs shadow-2xs"
                            >
                              Download
                            </a>
                          ) : (
                            <span
                              title="Backup file cannot be accessed due to permissions or checksum failure"
                              className="px-3.5 py-1.5 border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-300 cursor-not-allowed rounded-xs"
                            >
                              Download
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={!canAccess}
                            onClick={() => {
                              setRestoreModal(b);
                              setConfirmString('');
                              setRestoreTarget('staging');
                              setConfirmTargetDatabase('');
                            }}
                            className="px-3.5 py-1.5 bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-black uppercase tracking-widest hover:bg-rose-600 hover:text-white transition-all rounded-xs disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            Restore
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Card List */}
        <div className="md:hidden flex flex-col gap-4 p-4 bg-slate-50">
          {isLoading ? (
            <div className="py-10 text-center flex flex-col items-center gap-4">
              <div className="w-8 h-8 border-4 border-slate-100 border-t-blue-600 rounded-full animate-spin"></div>
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Scanning backup storage...</span>
            </div>
          ) : viewState === 'error' ? (
            <div className="py-10 text-center text-rose-600 text-xs font-bold uppercase tracking-widest">
              Unable to load backup registry.
            </div>
          ) : backups.length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">
              No previous backups detected on disk.
            </div>
          ) : (
            backups.map((b) => {
              const filename = b.filename || b.name;
              const canAccess = b.readable !== false && b.checksum_status !== 'MISMATCH';
              return (
                <div key={filename} className="bg-white border border-slate-200 rounded-sm p-4 shadow-xs flex flex-col gap-3">
                  <div className="flex flex-col border-b border-slate-100 pb-2 gap-1.5">
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-xs font-black text-slate-700 break-all font-mono">{filename}</span>
                      {getTypeBadge(b)}
                    </div>
                    <div>{getIntegrityBadge(b)}</div>
                    {b.checksum_sha256 && (
                      <span className="text-[8px] font-mono text-slate-400 mt-1 uppercase break-all">
                        SHA256: {b.checksum_sha256}
                      </span>
                    )}
                  </div>

                  <div className="flex justify-between items-center text-xs text-slate-600">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Timestamp</span>
                      <span>{formatDate(b.created_at)}</span>
                    </div>
                    <div className="flex flex-col gap-0.5 items-end">
                      <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Size</span>
                      <span className="font-bold text-slate-700 font-mono">{formatBytes(b.size)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2 border-t border-slate-100 mt-1">
                    {canAccess ? (
                      <a
                        href={`/api/admin/infrastructure/backups/download/${encodeURIComponent(filename)}`}
                        download={filename}
                        className="flex-1 text-center py-2 border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-700 hover:bg-slate-50 transition-all rounded-xs"
                      >
                        Download
                      </a>
                    ) : (
                      <span className="flex-1 text-center py-2 border border-slate-200 text-[10px] font-black uppercase tracking-widest text-slate-300 rounded-xs">
                        Download
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={!canAccess}
                      onClick={() => {
                        setRestoreModal(b);
                        setConfirmString('');
                        setRestoreTarget('staging');
                        setConfirmTargetDatabase('');
                      }}
                      className="flex-1 py-2 bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-black uppercase tracking-widest hover:bg-rose-100 transition-all rounded-xs disabled:opacity-40"
                    >
                      Restore
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Restore Confirmation Modal */}
      {restoreModal && (
        <div className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fadeIn overflow-y-auto">
          <div className="bg-white max-w-lg w-full shadow-2xl rounded-sm overflow-hidden border border-rose-300 animate-slideUp my-auto">
            <div className="p-4 sm:p-6 md:p-8 space-y-5">
              <div className="flex items-center gap-4 text-rose-600">
                <div className="w-12 h-12 bg-rose-100 rounded-full flex items-center justify-center shrink-0">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg sm:text-xl font-black uppercase tracking-tight text-slate-900">Guarded Database Restoration</h3>
                  <p className="text-[10px] font-black text-rose-600 uppercase tracking-wider">High Risk Critical Operation</p>
                </div>
              </div>

              <div className="space-y-4">
                <div className="bg-slate-50 p-4 border border-slate-200 rounded-xs font-mono">
                  <div className="text-xs font-black text-slate-800 break-all">{restoreModal.filename || restoreModal.name}</div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Snapshot Date: {formatDate(restoreModal.created_at)}</div>
                </div>

                <div className="bg-amber-50 border border-amber-200 rounded-xs p-3.5 space-y-1.5 text-amber-900">
                  <div className="text-[11px] font-black uppercase tracking-wider">Automated Safety Guarantee:</div>
                  <p className="text-[11px] leading-relaxed">
                    The system verifies SHA-256 &amp; archive integrity, creates an <strong>Emergency Pre-Restore Backup</strong>, and restores via native MySQL client.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-black text-slate-700 uppercase tracking-widest">Restore Target</label>
                    <select
                      value={restoreTarget}
                      onChange={(e) => setRestoreTarget(e.target.value)}
                      className="w-full h-10 border border-slate-300 rounded-xs px-3 text-xs font-bold bg-white"
                    >
                      <option value="staging">staging</option>
                      <option value="development">development</option>
                      <option value="local">local</option>
                      <option value="production-vps">production-vps</option>
                      <option value="production-tidb">production-tidb</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-black text-slate-700 uppercase tracking-widest">Confirm Target DB Name</label>
                    <input
                      type="text"
                      value={confirmTargetDatabase}
                      onChange={(e) => setConfirmTargetDatabase(e.target.value)}
                      placeholder="e.g. kucet_cms_staging"
                      className="w-full h-10 border border-slate-300 rounded-xs px-3 text-xs font-bold font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-slate-700 uppercase tracking-widest">
                    Type <span className="text-rose-600 underline">RESTORE</span> to confirm:
                  </label>
                  <input
                    type="text"
                    value={confirmString}
                    onChange={(e) => setConfirmString(e.target.value.trim().toUpperCase())}
                    className="w-full h-11 border-2 border-rose-200 rounded-xs px-4 text-sm font-bold outline-none focus:border-rose-500 transition-all uppercase font-mono"
                    placeholder="TYPE RESTORE"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => {
                    setRestoreModal(null);
                    setConfirmString('');
                    setConfirmTargetDatabase('');
                  }}
                  className="w-full sm:flex-1 h-11 border border-slate-200 text-slate-600 text-[11px] font-black uppercase tracking-widest rounded-xs hover:bg-slate-50 transition-all disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={restoring || confirmString !== 'RESTORE' || !confirmTargetDatabase.trim()}
                  onClick={handleRestore}
                  className="w-full sm:flex-2 h-11 bg-rose-600 text-white text-[11px] font-black uppercase tracking-[0.2em] rounded-xs hover:bg-rose-700 transition-all shadow-md flex items-center justify-center gap-3 disabled:bg-rose-300 disabled:shadow-none cursor-pointer disabled:cursor-not-allowed"
                >
                  {restoring ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                      <span>Restoring Database...</span>
                    </>
                  ) : (
                    <span>Confirm &amp; Execute Restore</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
