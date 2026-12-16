import { Suspense } from 'react';
import HodAcademicProgressionClient from './HodAcademicProgressionClient';

export const metadata = {
  title: 'Department Academic Progression & Lateral-Entry Cohorts | KUCET',
};

export default function HodAcademicProgressionPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading Academic Progression...</div>}>
      <HodAcademicProgressionClient />
    </Suspense>
  );
}
