'use client';

import React from 'react';

export function InternshipErrorBanner({ message, onRetry, onDismiss }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-2"
    >
      <span>{message}</span>
      <div className="flex items-center gap-2 shrink-0">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="px-2.5 py-1 rounded bg-red-100 hover:bg-red-200 text-red-900 font-bold"
          >
            Retry
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="text-red-700 hover:text-red-900 font-bold px-1.5"
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}

export function InternshipTableState({ loading, error, isEmpty, colSpan, loadingText = 'Loading records...', emptyText = 'No records found.', onRetry }) {
  if (loading) {
    return (
      <tr>
        <td colSpan={colSpan} className="px-4 py-12 text-center text-slate-400">
          {loadingText}
        </td>
      </tr>
    );
  }
  if (error) {
    return (
      <tr>
        <td colSpan={colSpan} className="px-4 py-10 text-center">
          <div className="inline-flex flex-col items-center gap-2 text-red-700">
            <span className="font-bold">Failed to load data</span>
            <span className="text-xs text-red-600">{error}</span>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="mt-1 px-3 py-1 rounded bg-red-50 border border-red-200 text-red-800 text-xs font-bold hover:bg-red-100"
              >
                Retry Request
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  }
  if (isEmpty) {
    return (
      <tr>
        <td colSpan={colSpan} className="px-4 py-12 text-center text-slate-400">
          {emptyText}
        </td>
      </tr>
    );
  }
  return null;
}

export function formatZodValidationDetails(details) {
  if (!details || typeof details !== 'object') return [];
  const messages = [];
  for (const [key, value] of Object.entries(details)) {
    if (key === '_errors') {
      if (Array.isArray(value)) messages.push(...value);
      continue;
    }
    if (value && Array.isArray(value._errors) && value._errors.length > 0) {
      messages.push(`${key.replace(/_/g, ' ')}: ${value._errors.join(', ')}`);
    }
  }
  return messages;
}
