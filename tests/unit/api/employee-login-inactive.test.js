import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSelect = vi.fn();
const mockCompare = vi.fn();

vi.mock('@/db', () => ({
  db: {
    select: (...args) => mockSelect(...args),
  },
}));

vi.mock('bcrypt', () => ({
  default: { compare: (...args) => mockCompare(...args) },
  compare: (...args) => mockCompare(...args),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 5 }),
  getTieredKey: () => 'rl_emp',
}));

vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from '@/app/api/auth/employee-login/route';

describe('POST /api/auth/employee-login inactive account handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 403 WITHOUT calling bcrypt.compare for PENDING_ACTIVATION account with NULL password_hash', async () => {
    let callIdx = 0;
    mockSelect.mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) {
        // principal table lookup -> empty
        return { from: () => ({ where: () => ({ limit: async () => [] }) }) };
      }
      // staff_accounts lookup -> PENDING_ACTIVATION with NULL password_hash
      return {
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: 55,
                name: 'Pending Staff',
                email: 'pending@kucet.ac.in',
                employee_id: 'KU-PEND-0001',
                password_hash: null,
                staff_category: 'FACULTY',
                designation: 'Assistant Professor',
                pfp: null,
                account_status: 'PENDING_ACTIVATION',
              },
            ],
          }),
        }),
      };
    });

    const req = new Request('http://localhost:3000/api/auth/employee-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'pending@kucet.ac.in', password: 'SomePassword1!' }),
    });

    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(mockCompare).not.toHaveBeenCalled();
  });
});
