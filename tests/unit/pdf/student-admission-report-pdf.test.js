import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ success: true }),
  getTieredKey: vi.fn().mockReturnValue('test-key'),
}));

import { POST } from '@/app/api/public/admission/report/pdf/route';

describe('POST /api/public/admission/report/pdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('generates a strictly 1-page PDF admission report with profile photo and signature', async () => {
    const webpPhotoBuf = await sharp({
      create: { width: 80, height: 100, channels: 3, background: { r: 50, g: 100, b: 180 } },
    })
      .webp()
      .toBuffer();

    const pngSigBuf = await sharp({
      create: { width: 120, height: 40, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } },
    })
      .png()
      .toBuffer();

    const payload = {
      admission_year: '2026-27',
      entrance_exam: 'TG EAPCET',
      branch: 'CSE',
      name: 'RAHUL SHARMA',
      father_name: 'VIJAY SHARMA',
      mother_name: 'SUNITHA SHARMA',
      dob: '2005-08-15',
      gender: 'MALE',
      nationality: 'Indian',
      religion: 'Hindu',
      category: 'BC-B',
      sub_caste: 'Goud',
      mother_tongue: 'Telugu',
      place_of_birth: 'Warangal',
      blood_group: 'O+',
      father_occupation: 'Agriculture',
      annual_income: '150000',
      aadhaar_no: '987654321098',
      student_mobile: '9876543210',
      guardian_mobile: '9876543211',
      email: 'rahul.sharma@example.com',
      identification_mark_1: 'A mole on the right side of neck',
      identification_mark_2: 'A scar on the left forehead',
      seat_allotted_category: 'BC-B-GEN',
      exam_rank: '4521',
      area_status: 'Local',
      fee_reimbursement: 'YES',
      contact_address: 'H.No. 1-2-345, Naimnagar, Hanamkonda, Telangana, 506001, India',
      permanent_address: 'H.No. 1-2-345, Naimnagar, Hanamkonda, Telangana, 506001, India',
      pfp: `data:image/webp;base64,${webpPhotoBuf.toString('base64')}`,
      signature: `data:image/png;base64,${pngSigBuf.toString('base64')}`,
    };

    const req = new Request('http://localhost:3000/api/public/admission/report/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toContain('KUCET_Admission_Report_RAHUL_SHARMA.pdf');

    const arrayBuf = await res.arrayBuffer();
    const pdfBuf = Buffer.from(arrayBuf);
    expect(pdfBuf.length).toBeGreaterThan(1000);

    const pdfStr = pdfBuf.toString('binary');
    expect(pdfStr.startsWith('%PDF-')).toBe(true);

    const pageMatches = pdfStr.match(/\/Type\s*\/Page\b/g);
    expect(pageMatches).not.toBeNull();
    expect(pageMatches.length).toBe(1);
  });
});
