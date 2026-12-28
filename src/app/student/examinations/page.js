import { Suspense } from 'react';
import StudentExaminationsClient from './StudentExaminationsClient';

export const metadata = {
  title: 'Examinations & Results | KUCET Student Portal',
  description: 'Exam registration, hall tickets, SGPA/CGPA results, and backlog tracking.',
};

export default function StudentExaminationsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading Examinations...</div>}>
      <StudentExaminationsClient />
    </Suspense>
  );
}
