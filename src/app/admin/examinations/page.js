import { Suspense } from 'react';
import AdminExaminationsClient from './AdminExaminationsClient';

export const metadata = {
  title: 'Examinations & Regulations | KUCET Admin Console',
};

export default function AdminExaminationsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading Examination Console...</div>}>
      <AdminExaminationsClient />
    </Suspense>
  );
}
