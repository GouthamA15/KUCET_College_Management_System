import { describe, it, expect } from 'vitest';
import React from 'react';
import { pdf } from '@react-pdf/renderer';
import FullAttendanceExportPDF, { getAdaptiveColumnWidths } from '@/pdf/templates/FullAttendanceExportPDF';

async function renderToBuffer(doc) {
  const stream = await pdf(doc).toBuffer();
  if (Buffer.isBuffer(stream)) return stream;
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

describe('FullAttendanceExportPDF Portrait Summary Layout', () => {
  it('uses portrait column widths without session columns', () => {
    const widths = getAdaptiveColumnWidths(12);
    expect(widths.sessionCol).toBe(0);
    const total =
      widths.colSNo +
      widths.colRoll +
      widths.colName +
      widths.colCond +
      widths.colPres +
      widths.colAbs +
      widths.colPct;
    expect(total).toBeCloseTo(551.28, 2);
  });

  it('renders A4 portrait PDF without horizontal session chunking', async () => {
    const sessions = Array.from({ length: 15 }, (_, i) => ({
      key: `2026-09-${String(i + 1).padStart(2, '0')}__1`,
      date: `2026-09-${String(i + 1).padStart(2, '0')}`,
      session: 1,
      displayDate: `${String(i + 1).padStart(2, '0')}-09-2026`,
    }));

    const students = [
      {
        student_id: 1,
        roll_no: '24567T0901',
        name: 'ADUPA KAVYA',
        totalPresent: 14,
        totalAbsent: 1,
        percentage: 93,
      },
      {
        student_id: 2,
        roll_no: '24567T0902',
        name: 'ALLURI SWETHA',
        totalPresent: 10,
        totalAbsent: 5,
        percentage: 67,
      },
    ];

    const doc = React.createElement(FullAttendanceExportPDF, {
      logoUrl: null,
      branch: 'CSE',
      semester: 5,
      subjectCode: 'CS501',
      subjectName: 'Operating Systems',
      academicYear: '2026-2027',
      facultyName: 'Dr. P. Sannith',
      generationTimestamp: '09-12-2026 • 02:50 PM',
      totalConducted: 15,
      overallPercentage: 80,
      distinctDatesCount: 15,
      subjectCategory: 'Theory',
      sessions,
      students,
    });

    const buf = await renderToBuffer(doc);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(1000);

    const pdfStr = buf.toString('binary');
    expect(pdfStr.startsWith('%PDF-')).toBe(true);
    // A4 portrait MediaBox [0 0 595.280029 841.890015]
    expect(pdfStr).toMatch(/595\.28\d*\s+841\.89\d*/);
    // Single page (no horizontal session chunking into multiple pages for 2 students & 15 sessions)
    const pageMatches = pdfStr.match(/\/Type\s*\/Page\b/g);
    expect(pageMatches).not.toBeNull();
    expect(pageMatches.length).toBe(1);
  });
});
