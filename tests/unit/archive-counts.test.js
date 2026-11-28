import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ArchiveService } from '@/services/archive/ArchiveService';
import { db } from '@/db';

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
    execute: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

describe('BUG-02: Archive Statistics Deduplication Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('correctly executes SQL UNION for deduplicated archived students and attendance', async () => {
    // Mock db.select
    db.select.mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue(Promise.resolve([{ count: 120 }])),
        orderBy: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([]),
        }),
        limit: vi.fn().mockResolvedValue([]),
        then: (resolve) => resolve([{ count: 50, totalJobs: 5, totalSize: 1000, totalAffectedRecords: 200, totalAffectedMedia: 10 }]),
      }),
    });

    // Mock db.execute for UNION queries
    db.execute.mockImplementation((sqlQuery) => {
      const sqlString = sqlQuery?.queryChunks ? JSON.stringify(sqlQuery.queryChunks) : '';
      if (sqlString.includes('union_archived_students') || sqlString.includes('archive_students')) {
        return Promise.resolve([[{ count: 85 }]]); // 85 distinct students across both
      }
      if (sqlString.includes('union_archived_attendance') || sqlString.includes('archive_student_attendance')) {
        return Promise.resolve([[{ count: 420 }]]); // 420 deduplicated attendance records
      }
      return Promise.resolve([[{ count: 0 }]]);
    });

    const overview = await ArchiveService.getArchiveOverview();
    expect(overview).toBeDefined();
    expect(overview.metrics.archivedStudents).toBe(85);
    expect(overview.metrics.archivedAttendance).toBe(420);

    // Verify db.execute was called twice for UNION queries
    expect(db.execute).toHaveBeenCalledTimes(2);
  });
});
