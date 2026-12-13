'use client';

import React, { Component } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';

const TabLoadingFallback = () => (
  <div className="flex flex-col items-center justify-center py-20 bg-white border border-slate-200 rounded-sm">
    <div className="w-10 h-10 border-4 border-slate-100 border-t-blue-600 rounded-full animate-spin"></div>
    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-4">
      Loading infrastructure module...
    </span>
  </div>
);

const BackupManager = dynamic(() => import('@/components/admin/infrastructure/BackupManager'), {
  loading: TabLoadingFallback,
});
const StorageExplorer = dynamic(() => import('@/components/admin/infrastructure/StorageExplorer'), {
  loading: TabLoadingFallback,
});
const ConfigManager = dynamic(() => import('@/components/admin/infrastructure/ConfigManager'), {
  loading: TabLoadingFallback,
});

class TabErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, errorMessage: error?.message || 'Unexpected rendering error.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-rose-50 border border-rose-200 rounded-sm p-6 text-rose-900 space-y-3">
          <h3 className="text-sm font-black uppercase tracking-wider">Infrastructure Module Error</h3>
          <p className="text-xs font-medium">{this.state.errorMessage}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: null })}
            className="px-4 py-2 bg-rose-600 text-white text-[11px] font-black uppercase tracking-widest rounded-xs hover:bg-rose-700"
          >
            Retry Module
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function InfrastructureClient() {
  const searchParams = useSearchParams();
  const activeTab = searchParams?.get('tab') || 'config';

  return (
    <div className="min-h-screen bg-[#f8fbff] pb-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-4 sm:mt-10">
        {/* Header Section */}
        <div className="mb-6 sm:mb-10">
          <h1 className="text-2xl sm:text-3xl font-black text-slate-800 uppercase tracking-tight break-words leading-tight">
            System Infrastructure
          </h1>
          <p className="text-sm text-slate-500 mt-1 sm:mt-2 font-medium leading-snug">
            Critical system maintenance, data sovereignty, and storage management.
          </p>
        </div>

        {/* Tab Content */}
        <div className="animate-fadeIn mt-6">
          <TabErrorBoundary key={activeTab}>
            {activeTab === 'config' && <ConfigManager />}
            {activeTab === 'backups' && <BackupManager />}
            {activeTab === 'storage' && <StorageExplorer />}
          </TabErrorBoundary>
        </div>
      </div>
    </div>
  );
}
