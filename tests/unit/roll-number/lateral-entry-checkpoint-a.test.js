import { describe, it, expect } from 'vitest';
import {
  validateRollNo,
  canonicalizeRollNo,
  getEntryYearFromRoll,
  getBatchFromRoll,
  getEntranceExamQualified,
  extractRollNumberFromQR,
} from '@/lib/rollNumber';
import { calculateStudentYearAndSemester } from '@/lib/academic-utils';

describe('Checkpoint A — Authoritative 10-Char Lateral-Entry Roll & Cohort Tests', () => {
  describe('1. Roll-Number Parsing & Canonicalization (YY567BBSSL)', () => {
    it('validates official 10-char lateral-entry and regular formats', () => {
      expect(validateRollNo('255670901L')).toEqual({
        isValid: true,
        entryYear: '2025',
        branch: 'CSE',
        admissionType: 'Lateral',
      });
      expect(validateRollNo('255673002L')).toEqual({
        isValid: true,
        entryYear: '2025',
        branch: 'CSD',
        admissionType: 'Lateral',
      });
      expect(validateRollNo('24567T0901')).toEqual({
        isValid: true,
        entryYear: '2024',
        branch: 'CSE',
        admissionType: 'Regular',
      });
    });

    it('rejects 11-char lateral roll numbers containing T and malformed values', () => {
      expect(validateRollNo('25567T0901L').isValid).toBe(false);
      expect(validateRollNo('255679901L').isValid).toBe(false); // invalid branch
      expect(validateRollNo('255670901').isValid).toBe(false); // missing T and missing L
      expect(validateRollNo('').isValid).toBe(false);
    });

    it('preserves YY567BBSSL without inserting T during canonicalization', () => {
      expect(canonicalizeRollNo('255670901L')).toBe('255670901L');
      expect(canonicalizeRollNo(' 255673002l ')).toBe('255673002L');
      expect(canonicalizeRollNo(' 24567t0901 ')).toBe('24567T0901');
      // Does not silently rewrite invalid 9-char inputs
      expect(canonicalizeRollNo('255670901')).toBe('255670901');
    });

    it('computes entry year, batch, entrance exam, and QR extraction consistently', () => {
      expect(getEntryYearFromRoll('255670901L')).toBe('2025');
      expect(getBatchFromRoll('255670901L')).toBe('2024-2028');
      expect(getBatchFromRoll('24567T0901')).toBe('2024-2028');
      expect(getBatchFromRoll('INVALID')).toBeNull();

      expect(getEntranceExamQualified('255670901L')).toBe('TG ECET');
      expect(getEntranceExamQualified('24567T0901')).toBe('TG EAPCET');
      expect(getEntranceExamQualified('25567T0901L')).toBeNull();

      expect(extractRollNumberFromQR('ROLL:255670901L')).toBe('255670901L');
      expect(extractRollNumberFromQR('255670901LNAME')).toBe('255670901L');
    });
  });

  describe('2. Academic Placement (Regular vs Lateral Coexistence)', () => {
    it('places 2025 TG ECET student in Year 2 Sem 3 alongside 2024 Regular student', () => {
      const regular = calculateStudentYearAndSemester('24567T0901', '2025-26', 1, 0);
      const lateral = calculateStudentYearAndSemester('255670901L', '2025-26', 1, 0);

      expect(regular.yearOfStudy).toBe(2);
      expect(regular.semester).toBe(3);
      expect(lateral.yearOfStudy).toBe(2);
      expect(lateral.semester).toBe(3);

      // Progress to Sem 4 -> Year 3 Sem 5
      const latSem4 = calculateStudentYearAndSemester('255670901L', '2025-26', 2, 0);
      expect(latSem4.semester).toBe(4);
      const latSem5 = calculateStudentYearAndSemester('255670901L', '2026-27', 1, 0);
      expect(latSem5.yearOfStudy).toBe(3);
      expect(latSem5.semester).toBe(5);
    });
  });
});
