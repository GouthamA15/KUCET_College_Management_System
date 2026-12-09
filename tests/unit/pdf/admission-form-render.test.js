import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import AdmissionFormPDF from '@/pdf/templates/AdmissionFormPDF';
import { generateAdmissionFormDocx } from '@/lib/admission-form-docx';
import { getInstitutionalLogoBuffer, getInstitutionalLogoDataUrl } from '@/lib/institutional-logo';
import { getAdmissionFormUrl, generateAdmissionQrDataUrl } from '@/lib/admission-qr';
import PizZip from 'pizzip';
import { Jimp } from 'jimp';
import QrCodeReader from 'qrcode-reader';

async function decodeQrPngBuffer(pngBuffer) {
  const image = await Jimp.read(pngBuffer);
  return new Promise((resolve, reject) => {
    const qr = new QrCodeReader();
    qr.callback = (err, value) => {
      if (err) return reject(err);
      resolve(value?.result || '');
    };
    qr.decode(image.bitmap);
  });
}

describe('Admission Form Digitalization Suite', () => {
  const originalBaseUrl = process.env.NEXT_PUBLIC_BASE_URL;
  const originalAppUrl = process.env.APP_URL;

  afterEach(() => {
    if (originalBaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_BASE_URL = originalBaseUrl;
    }

    if (originalAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = originalAppUrl;
    }
  });

  it('resolves the dynamic admission form URL from environment domain without double slashes', () => {
    process.env.NEXT_PUBLIC_BASE_URL = 'https://cms.kucet.ac.in/';
    expect(getAdmissionFormUrl()).toBe('https://cms.kucet.ac.in/admission');

    process.env.NEXT_PUBLIC_BASE_URL = 'https://localhost:3000/';
    expect(getAdmissionFormUrl()).toBe('http://localhost:3000/admission');

    delete process.env.NEXT_PUBLIC_BASE_URL;
    process.env.APP_URL = 'https://admission.kucet.in';
    expect(getAdmissionFormUrl()).toBe('https://admission.kucet.in/admission');
  });

  it('renders blank official admission form PDF to a valid 1-page buffer with fallback vector QR', async () => {
    process.env.NEXT_PUBLIC_BASE_URL = 'https://kucet.ac.in';
    const element = React.createElement(AdmissionFormPDF, { data: {} });
    const buffer = await renderToBuffer(element);

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(1000);

    // Verify PDF header
    const pdfStr = buffer.toString('binary');
    expect(pdfStr.startsWith('%PDF-')).toBe(true);

    // Verify single-page invariant: exactly one /Type /Page
    const pageMatches = pdfStr.match(/\/Type\s*\/Page\b/g);
    expect(pageMatches).not.toBeNull();
    expect(pageMatches.length).toBe(1);
  });

  it('renders pre-filled admission form PDF with dynamic QR image on strictly 1 page', async () => {
    process.env.NEXT_PUBLIC_BASE_URL = 'https://cms.kucet.ac.in';
    const { url: admissionUrl, dataUrl: qrCodeUrl } = await generateAdmissionQrDataUrl();
    expect(admissionUrl).toBe('https://cms.kucet.ac.in/admission');
    expect(qrCodeUrl.startsWith('data:image/png;base64,')).toBe(true);

    const logoUrl = getInstitutionalLogoDataUrl();
    const mockStudent = {
      admission_no: 'ADM-2026-901',
      academic_year: '2026 - 2027',
      branch: 'Computer Science & Engineering',
      qualifying_exam: 'TS EAPCET',
      name: 'RAHUL SHARMA',
      father_name: 'VIJAY SHARMA',
      mother_name: 'SUNITHA SHARMA',
      guardian_name: 'N/A',
      date_of_birth: '15-08-2005',
      gender: 'MALE',
      nationality: 'Indian',
      religion: 'Hindu',
      category: 'BC-B',
      sub_caste: 'Goud',
      mother_tongue: 'Telugu',
      place_of_birth: 'Warangal',
      blood_group: 'O+',
      father_occupation: 'Agriculture',
      annual_income: '1,50,000',
      aadhaar_no: '9876-5432-1098',
      student_mobile: '9876543210',
      guardian_mobile: '9876543211',
      email: 'rahul.sharma@example.com',
      identification_mark_1: 'A mole on the right side of the neck',
      identification_mark_2: 'A scar on the left forehead',
      seat_allotted_category: 'BC-B-GEN',
      exam_rank: 4521,
      area_status: 'Local',
      fee_reimbursement: 'YES',
      present_address: 'H.No. 1-2-345, Naimnagar, Hanamkonda, Warangal, Telangana - 506001',
      permanent_address: 'H.No. 1-2-345, Naimnagar, Hanamkonda, Warangal, Telangana - 506001',
      date: '06-12-2026',
    };

    const element = React.createElement(AdmissionFormPDF, {
      data: mockStudent,
      logoUrl,
      qrCodeUrl,
      admissionUrl,
    });
    const buffer = await renderToBuffer(element);

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(1000);

    const pdfStr = buffer.toString('binary');
    const pageMatches = pdfStr.match(/\/Type\s*\/Page\b/g);
    expect(pageMatches).not.toBeNull();
    expect(pageMatches.length).toBe(1);
  });

  it('renders long realistic admission record strictly on 1 A4 page without spilling', async () => {
    const { url: admissionUrl, dataUrl: qrCodeUrl } = await generateAdmissionQrDataUrl('https://kucet.ac.in');
    const longStudent = {
      admission_no: 'APP-2026-88421',
      academic_year: '2026 - 2027',
      branch: 'Computer Science & Engineering (Data Science)',
      qualifying_exam: 'TG EAPCET',
      name: 'VENKATA NARASIMHA SUBRAMANYAM CHOWDARY',
      father_name: 'SURYANARAYANA MURTHY PRASADA RAO',
      mother_name: 'LAKSHMI PADMAVATHI DEVI PRASAD',
      guardian_name: 'RAMESH BABU CHOWDARY',
      date_of_birth: '29-02-2008',
      gender: 'MALE',
      nationality: 'Indian',
      religion: 'Hindu',
      category: 'BC-D',
      sub_caste: 'Yadava / Golla',
      mother_tongue: 'Telugu',
      place_of_birth: 'Hanamkonda, Warangal Urban',
      blood_group: 'AB+',
      father_occupation: 'Senior Agricultural Extension Officer',
      annual_income: '4,50,000',
      aadhaar_no: '9876 5432 1098',
      student_mobile: '9876543210',
      guardian_mobile: '9876543211',
      email: 'venkata.subramanyam.chowdary2026@example.com',
      identification_mark_1: 'A prominent mole on the right side of the neck above the collarbone',
      identification_mark_2: 'A small healed surgical scar on the left forearm near wrist',
      seat_allotted_category: 'BC-D-GEN-OU',
      exam_rank: '12458',
      area_status: 'Local (OU Region)',
      fee_reimbursement: 'YES',
      convener_upit: 'UTR429018472910',
      convener_date: '05-12-2026',
      convener_amount: '35,000',
      convener_bank: 'State Bank of India, KU Campus, SBIN0020263',
      present_address: 'H.No. 11-24-108/A, Sri Sai Residency, Naimnagar, Hanamkonda, Warangal, Telangana - 506001',
      permanent_address: 'H.No. 4-5-92, Main Road, Parkal Mandal, Warangal Rural District, Telangana - 506164',
      date: '09-12-2026',
    };

    const element = React.createElement(AdmissionFormPDF, {
      data: longStudent,
      qrCodeUrl,
      admissionUrl,
    });
    const buffer = await renderToBuffer(element);
    const pdfStr = buffer.toString('binary');
    const pageMatches = pdfStr.match(/\/Type\s*\/Page\b/g);
    expect(pageMatches).not.toBeNull();
    expect(pageMatches.length).toBe(1);
  });

  it('generates a valid OpenXML Word document (.docx) with dynamic scannable QR and exact flush grid', async () => {
    process.env.NEXT_PUBLIC_BASE_URL = 'https://prod.kucet.ac.in';

    const mockData = {
      name: 'KAVITHA REDDY',
      admission_no: '22567T0902',
      branch: 'Electrical & Electronics Engineering',
      category: 'OC',
    };

    const docxBuf = await generateAdmissionFormDocx(mockData);
    expect(Buffer.isBuffer(docxBuf)).toBe(true);
    expect(docxBuf.length).toBeGreaterThan(1000);

    // Open with PizZip to verify internal structure
    const zip = new PizZip(docxBuf);
    expect(zip.file('[Content_Types].xml')).toBeDefined();
    expect(zip.file('_rels/.rels')).toBeDefined();
    expect(zip.file('word/document.xml')).toBeDefined();
    expect(zip.file('word/styles.xml')).toBeDefined();
    expect(zip.file('word/settings.xml')).toBeDefined();
    expect(zip.file('word/media/image1.png')).toBeDefined();
    expect(zip.file('word/media/image2.png')).toBeDefined();

    // Verify Word modern compatibility settings to prevent legacy spacing overflow across Word versions
    const settingsXml = zip.file('word/settings.xml').asText();
    expect(settingsXml).toContain('dontUseHTMLParagraphAutoSpacing');
    expect(settingsXml).toContain('w:val="15"');

    // Decode the embedded QR image inside the DOCX archive and verify it points to env /admission URL
    const embeddedQrBuffer = zip.file('word/media/image2.png').asNodeBuffer();
    const decodedQrUrl = await decodeQrPngBuffer(embeddedQrBuffer);
    expect(decodedQrUrl).toBe('https://prod.kucet.ac.in/admission');

    const relsXml = zip.file('word/_rels/document.xml.rels').asText();
    expect(relsXml).toContain('Id="rIdSettings"');
    expect(relsXml).toContain('Id="rIdLogo"');
    expect(relsXml).toContain('Id="rIdQr"');
    expect(relsXml).toContain('Target="media/image2.png"');

    const docXml = zip.file('word/document.xml').asText();
    expect(docXml).toContain('KU COLLEGE OF ENGINEERING &amp; TECHNOLOGY');
    expect(docXml).toContain('Admission Form');
    expect(docXml).toContain('KAVITHA REDDY');
    expect(docXml).toContain('22567T0902');
    expect(docXml).toContain('Electrical &amp; Electronics Engineering');
    expect(docXml).toContain('Contact Details (Postal)');
    expect(docXml).toContain('Scan for Online Admission');
    expect(docXml).toContain('<wp:docPr id="1" name="College Logo"/>');
    expect(docXml).toContain('<wp:docPr id="2" name="Online Admission QR"/>');
    expect(docXml).toContain('<wp:extent cx="736600" cy="736600"/>');

    // Verify full-page flush geometry & cross-version Word fixed layout invariants
    expect(docXml).toContain('w:tblLayout w:type="fixed"');
    expect(docXml).toContain('w:tblW w:w="10800"');
    expect(docXml).toContain('w:pgMar w:top="480" w:right="553" w:bottom="360" w:left="553"');
    expect(docXml).toContain('w:cantSplit');
    expect(docXml).toContain('<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>');

    // Guard against runaway line-spacing values (every w:line must be <= 320 dxa)
    const lineMatches = [...docXml.matchAll(/w:line="(\d+)"/g)].map(m => parseInt(m[1], 10));
    expect(lineMatches.length).toBeGreaterThan(20);
    for (const lineVal of lineMatches) {
      expect(lineVal).toBeLessThanOrEqual(320);
    }

    // Verify enlarged legible typography (10pt = w:sz 20)
    expect(docXml).toContain('w:sz w:val="20"');
    const stylesXml = zip.file('word/styles.xml').asText();
    expect(stylesXml).toContain('w:sz w:val="20"');

    // Mathematical grid & height invariant verification across all rows in the Main Table:
    const mainTableMatch = docXml.match(/<!-- Unified Master Table[\s\S]*?<w:tbl>([\s\S]*?)<\/w:tbl>/);
    expect(mainTableMatch).not.toBeNull();
    const mainTableXml = mainTableMatch[1];

    const rows = mainTableXml.match(/<w:tr>[\s\S]*?<\/w:tr>/g) || [];
    expect(rows.length).toBe(37); // 26 field rows + row 27 + 4 fee rows + 1 contact header + 1 address header + 4 address lines

    let totalMainTableRowHeight = 0;
    rows.forEach((rowXml, idx) => {
      const trHeightMatch = rowXml.match(/<w:trHeight w:val="(\d+)"/);
      expect(trHeightMatch, `Row ${idx + 1} has trHeight`).not.toBeNull();
      totalMainTableRowHeight += parseInt(trHeightMatch[1], 10);

      const cells = rowXml.match(/<w:tc>[\s\S]*?<\/w:tc>/g) || [];
      let totalSpan = 0;
      let totalWidth = 0;

      for (const cell of cells) {
        const spanMatch = cell.match(/<w:gridSpan w:val="(\d+)"\/>/);
        const span = spanMatch ? parseInt(spanMatch[1], 10) : 1;
        totalSpan += span;

        const widthMatch = cell.match(/<w:tcW w:w="(\d+)"/);
        if (widthMatch) {
          totalWidth += parseInt(widthMatch[1], 10);
        }
      }

      expect(totalSpan, `Row ${idx + 1} gridSpan sum`).toBe(7);
      expect(totalWidth, `Row ${idx + 1} cell width sum (dxa)`).toBe(10800);
    });

    // Ensure total table height leaves comfortable room for header + footer + borders inside 15,998 dxa printable A4 height
    expect(totalMainTableRowHeight).toBeLessThanOrEqual(11200);
  });

  it('resolves the institutional logo buffer and data URL from allowlisted public/assets paths', () => {
    const buf = getInstitutionalLogoBuffer();
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(1000);

    const dataUrl = getInstitutionalLogoDataUrl();
    expect(typeof dataUrl).toBe('string');
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });
});
