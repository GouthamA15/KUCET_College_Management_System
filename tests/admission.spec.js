// @ts-check
import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';

test.describe('Student Admission Flow', () => {
  const mockImagePath = path.join(__dirname, 'mock-image.png');

  test.beforeAll(async () => {
    // Create a mock image file for testing uploads (200x200 PNG to satisfy dimension constraints)
    const validPng200x200 = 'iVBORw0KGgoAAAANSUhEUgAAAMgAAADICAYAAACtWK6eAAAB20lEQVR4Ae3BAQEAIAACIPP/5zqQD4BzkxvgqwGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYGqAqQGmBpgaYHpjUwOOHV5ikQAAAABJRU5ErkJggg==';
    const buffer = Buffer.from(validPng200x200, 'base64');
    fs.writeFileSync(mockImagePath, buffer);
  });

  test.afterAll(async () => {
    if (fs.existsSync(mockImagePath)) {
      fs.unlinkSync(mockImagePath);
    }
  });

  test('should submit a student admission draft successfully', async ({ page }) => {
    // Mock image 404s to avoid noise and potential interruptions
    await page.route('**/*.{png,jpg,jpeg,svg}', route => route.fulfill({ status: 200, body: '' }));

    // Mock Send OTP
    await page.route('**/api/public/admission/email/send-otp*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, message: 'OTP sent successfully', maskedEmail: 't***t@example.com' }),
      });
    });

    // Mock Verify OTP
    await page.route('**/api/public/admission/email/verify-otp*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, verificationToken: 'mock-valid-admission-jwt' }),
      });
    });

    // Mock the admission submission API
    let submissionCalls = 0;
    await page.route('**/api/public/admission', async (route) => {
      submissionCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, message: 'Success', draftId: 101 }),
      });
    });

    // Mock the admission report PDF endpoint with a valid minimal PDF buffer
    const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    await page.route('**/api/public/admission/report/pdf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': 'attachment; filename="KUCET_Admission_Report_TEST_STUDENT.pdf"',
        },
        body: minimalPdf,
      });
    });

    await page.goto('/admission');
    page.on('console', msg => console.info('PAGE LOG:', msg.text()));
    await expect(page.getByRole('heading', { name: /B.TECH/ })).toBeVisible();

    // Fill personal information
    await page.getByLabel('1. Name of the Student (as per memo)').fill('TEST STUDENT');
    await page.getByLabel("2. Father's Name (as per memo)").fill('TEST FATHER');
    await page.getByLabel("3. Mother's Name (as per memo)").fill('TEST MOTHER');
    
    // Selection
    await page.getByLabel('4. Entrance Exam & Branch').first().selectOption('TG EAPCET');
    await page.getByLabel('Branch', { exact: true }).selectOption({ label: 'CSE' });
    
    await page.getByLabel('7. Category').selectOption('OC');
    await page.getByLabel('11. Gender').selectOption('Male');
    
    await page.getByLabel('5. TG ECET / TG EAPCET Rank Details').fill('1234');
    await page.getByLabel('8. Sub Caste').fill('TEST CASTE');
    await page.getByLabel('9. Seat Allotted Category').fill('OC_GEN_UR');
    
    // Date of Birth
    await page.locator('#dob').fill('01-01-2005');
    
    await page.getByLabel('13. Religion').selectOption('HINDU');
    await page.getByLabel('14. Mother Tongue').fill('TELUGU');
    await page.getByLabel('16. SSC / 10th Marks').fill('950');
    await page.getByLabel('17. Intermediate (for TG EAPCET) / Diploma (for TG ECET) Marks').fill('900');
    
    // Nationality
    await page.getByLabel('12. Nationality').fill('INDIAN');
    
    // Annual Income (Now back to input with formatting)
    await page.getByLabel('20. Annual Income').selectOption('Less than 1,00,000');

    await page.getByLabel('21. Student Aadhaar Number').fill('1234 5678 9012');
    await page.locator('#apaar_id').fill('9876 5432 1098');
    
    // Mobile numbers
    await page.getByLabel('22. Student Mobile Number').fill('9876543210');
    await page.getByLabel('23. Father / Guardian Mobile Number').fill('9876543211');
    
    await page.getByLabel('24. Mail ID of the Student').fill(`teststudent_${Date.now()}@example.com`);
    await page.getByRole('button', { name: 'Verify Email' }).click();
    await expect(page.locator('#admission-otp')).toBeVisible();
    await page.locator('#admission-otp').fill('123456');
    await page.getByRole('button', { name: 'Submit Code' }).click();
    await expect(page.getByText('Verified', { exact: true })).toBeVisible();
    
    // Current Address
    await page.locator('#curr_house_no').fill('123');
    await page.locator('#curr_street').fill('Test Street');
    await page.locator('#curr_city').fill('City');
    await page.locator('#curr_state').fill('Telangana');
    await page.locator('#curr_pincode').fill('506001');
    await page.locator('#curr_country').fill('India');
    
    // Mark as permanent
    await page.getByLabel('Mark as permanent address').check();

    // Upload files
    const fileInputs = await page.locator('input[type="file"]');
    await fileInputs.first().setInputFiles(mockImagePath); // PFP
    await fileInputs.last().setInputFiles(mockImagePath); // Signature

    // Wait for internal state update (FileReader) to finish compressing images
    await page.waitForTimeout(1000);

    // Accept legal consent
    await page.locator('#legal_consent').check();

    // Proceed to Review
    await page.getByRole('button', { name: 'Proceed to Review' }).click();
    await expect(page.getByRole('heading', { name: 'Application Review & Confirmation' })).toBeVisible();
    await expect(page.getByText('TEST STUDENT')).toBeVisible();

    // Confirm & Submit Application must be disabled before PDF download
    const confirmBtn = page.getByRole('button', { name: 'Confirm & Submit Application' });
    await expect(confirmBtn).toBeDisabled();

    // Download the mandatory Admission Report PDF and verify actual browser download
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Report' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('KUCET_Admission_Report_');
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    const downloadedBytes = fs.readFileSync(downloadedPath);
    expect(downloadedBytes.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Confirm & Submit Application is now enabled after successful PDF download
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    // Wait for success message and persisted Application Reference ID
    await expect(page.getByRole('heading', { name: 'Success!' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Your admission request has been submitted')).toBeVisible();
    await expect(page.getByText('APP-101')).toBeVisible();
    expect(submissionCalls).toBe(2);
  });

  test('keeps Confirm & Submit Application disabled if PDF download fails', async ({ page }) => {
    await page.route('**/*.{png,jpg,jpeg,svg}', route => route.fulfill({ status: 200, body: '' }));
    await page.route('**/api/public/admission/email/send-otp*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, maskedEmail: 't***t@example.com' }) })
    );
    await page.route('**/api/public/admission/email/verify-otp*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, verificationToken: 'mock-valid-admission-jwt' }) })
    );
    await page.route('**/api/public/admission', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, draftId: 102 }) })
    );
    await page.route('**/api/public/admission/report/pdf', route =>
      route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'PDF service error' }) })
    );

    await page.goto('/admission');
    await page.getByLabel('1. Name of the Student (as per memo)').fill('TEST STUDENT');
    await page.getByLabel("2. Father's Name (as per memo)").fill('TEST FATHER');
    await page.getByLabel("3. Mother's Name (as per memo)").fill('TEST MOTHER');
    await page.getByLabel('4. Entrance Exam & Branch').first().selectOption('TG EAPCET');
    await page.getByLabel('Branch', { exact: true }).selectOption({ label: 'CSE' });
    await page.getByLabel('7. Category').selectOption('OC');
    await page.getByLabel('11. Gender').selectOption('Male');
    await page.getByLabel('5. TG ECET / TG EAPCET Rank Details').fill('1234');
    await page.getByLabel('8. Sub Caste').fill('TEST CASTE');
    await page.getByLabel('9. Seat Allotted Category').fill('OC_GEN_UR');
    await page.locator('#dob').fill('01-01-2005');
    await page.getByLabel('13. Religion').selectOption('HINDU');
    await page.getByLabel('14. Mother Tongue').fill('TELUGU');
    await page.getByLabel('16. SSC / 10th Marks').fill('950');
    await page.getByLabel('17. Intermediate (for TG EAPCET) / Diploma (for TG ECET) Marks').fill('900');
    await page.getByLabel('12. Nationality').fill('INDIAN');
    await page.getByLabel('20. Annual Income').selectOption('Less than 1,00,000');
    await page.getByLabel('21. Student Aadhaar Number').fill('1234 5678 9012');
    await page.locator('#apaar_id').fill('9876 5432 1098');
    await page.getByLabel('22. Student Mobile Number').fill('9876543210');
    await page.getByLabel('23. Father / Guardian Mobile Number').fill('9876543211');
    await page.getByLabel('24. Mail ID of the Student').fill(`testfail_${Date.now()}@example.com`);
    await page.getByRole('button', { name: 'Verify Email' }).click();
    await page.locator('#admission-otp').fill('123456');
    await page.getByRole('button', { name: 'Submit Code' }).click();
    await expect(page.getByText('Verified', { exact: true })).toBeVisible();
    await page.locator('#curr_house_no').fill('123');
    await page.locator('#curr_street').fill('Test Street');
    await page.locator('#curr_city').fill('City');
    await page.locator('#curr_state').fill('Telangana');
    await page.locator('#curr_pincode').fill('506001');
    await page.locator('#curr_country').fill('India');
    await page.getByLabel('Mark as permanent address').check();
    const fileInputs = await page.locator('input[type="file"]');
    await fileInputs.first().setInputFiles(mockImagePath);
    await fileInputs.last().setInputFiles(mockImagePath);
    await page.waitForTimeout(1000);
    await page.locator('#legal_consent').check();
    await page.getByRole('button', { name: 'Proceed to Review' }).click();

    await page.getByRole('button', { name: 'Download Report' }).click();
    await expect(page.getByText('PDF service error')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm & Submit Application' })).toBeDisabled();
  });
});
