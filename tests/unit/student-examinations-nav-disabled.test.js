import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NAV_MENU_CONFIG } from '@/lib/menu-config';

describe('Student EXAMINATIONS navigation temporary disable', () => {
  it('marks only student EXAMINATIONS as disabled with COMING SOON badge', () => {
    const studentMenu = NAV_MENU_CONFIG.student;
    const examItem = studentMenu.find((item) => item.label === 'EXAMINATIONS');
    expect(examItem).toBeDefined();
    expect(examItem.route).toBe('/student/examinations');
    expect(examItem.disabled).toBe(true);
    expect(examItem.badge).toBe('COMING SOON');

    // Other student menu items remain enabled
    for (const item of studentMenu) {
      if (item.label !== 'EXAMINATIONS') {
        expect(item.disabled).toBeFalsy();
      }
    }
  });

  it('leaves superAdmin EXAMINATIONS navigation enabled', () => {
    const adminMenu = NAV_MENU_CONFIG.superAdmin;
    const examItem = adminMenu.find((item) => item.label === 'EXAMINATIONS');
    expect(examItem).toBeDefined();
    expect(examItem.route).toBe('/admin/examinations');
    expect(examItem.disabled).toBeFalsy();
  });

  it('preserves existing student examination page implementation files', () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, 'src/app/student/examinations/page.js'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'src/app/student/examinations/StudentExaminationsClient.js'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'src/app/api/student/examinations/route.js'))).toBe(true);
  });
});
