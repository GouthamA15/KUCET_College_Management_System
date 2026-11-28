import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getAuthUser } from '@/lib/api-utils';
import { SignJWT } from 'jose';

async function createTestJwt(payload, secret) {
  const secretKey = new TextEncoder().encode(secret);
  return await new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secretKey);
}

// Mock DB
vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
    query: {
      facultyHodAssignments: {
        findMany: vi.fn(),
      },
    },
  },
}));

vi.mock('@/services/identity/CoordinatorAssignmentService', () => ({
  CoordinatorAssignmentService: {
    getActiveCoordinatorForStaff: vi.fn(),
  },
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));

describe('SEC-04: Fail-Closed Stale JWT Role Resolution Suite', () => {
  const JWT_SECRET = 'test_jwt_secret_must_be_at_least_32_characters_long'; // gitleaks:allow

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = JWT_SECRET;
  });

  it('rejects HOD role when JWT claims is_hod=true but DB has no active HOD assignment', async () => {
    const { cookies, headers } = await import('next/headers');
    const { db } = await import('@/db');

    // Create a stale JWT claiming is_hod = true
    const stalePayload = {
      id: 42,
      email: 'ex_hod@kucet.ac.in',
      role: 'faculty',
      branch: 'CSE',
      is_hod: true,
      hod_branches: ['CSE'],
    };
    const token = await createTestJwt(stalePayload, JWT_SECRET);

    cookies.mockResolvedValue({
      get: (name) => (name === 'staff_auth' ? { value: token } : null),
    });
    headers.mockResolvedValue(new Headers());

    // DB returns no active HOD role and no active HOD assignment
    db.select.mockReturnValue({
      from: vi.fn().mockReturnValue({
        innerJoin: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]), // No HOD role in staffAccountRoles
        }),
      }),
    });
    db.query.facultyHodAssignments.findMany.mockResolvedValue([]); // No active assignment

    const user = await getAuthUser('hod');

    // Must fail closed and return null because user was demoted in DB
    expect(user).toBeNull();
  });

  it('rejects first_year_coordinator when DB check throws or coordinator service returns null', async () => {
    const { cookies, headers } = await import('next/headers');
    const { CoordinatorAssignmentService } = await import('@/services/identity/CoordinatorAssignmentService');

    // Token claims is_first_year_coordinator = true
    const stalePayload = {
      id: 55,
      email: 'ex_coord@kucet.ac.in',
      role: 'faculty',
      is_first_year_coordinator: true,
    };
    const token = await createTestJwt(stalePayload, JWT_SECRET);

    cookies.mockResolvedValue({
      get: (name) => (name === 'staff_auth' ? { value: token } : null),
    });
    headers.mockResolvedValue(new Headers());

    CoordinatorAssignmentService.getActiveCoordinatorForStaff.mockResolvedValue(null);

    const user = await getAuthUser('first_year_coordinator');
    expect(user).toBeNull();
  });
});
