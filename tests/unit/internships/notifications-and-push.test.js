import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockInsertValues = vi.fn().mockResolvedValue([{ insertId: 1 }]);
const mockSelectWhere = vi.fn();
const mockDeleteWhere = vi.fn().mockResolvedValue({});

vi.mock('@/db', () => ({
  db: {
    insert: () => ({ values: mockInsertValues }),
    select: () => ({ from: () => ({ where: mockSelectWhere }) }),
    delete: () => ({ where: mockDeleteWhere }),
    query: {},
  },
}));

const mockSendNotification = vi.fn();
const mockSetVapidDetails = vi.fn();
vi.mock('web-push', () => ({
  default: {
    setVapidDetails: (...args) => mockSetVapidDetails(...args),
    sendNotification: (...args) => mockSendNotification(...args),
  },
}));

vi.mock('@/services/identity/CoordinatorAssignmentService', () => ({
  CoordinatorAssignmentService: {
    getActiveInternshipCoordinator: vi.fn().mockResolvedValue({ staff_id: 5 }),
  },
}));

import { PushNotificationService } from '@/services/security/PushNotificationService';
import { InternshipNotificationService } from '@/services/internships/InternshipNotificationService';

describe('Internship Notifications & Cross-Role Web Push Isolation', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.VAPID_PUBLIC_KEY = 'test-pub';
    process.env.VAPID_PRIVATE_KEY = 'test-priv';
    process.env.VAPID_CONTACT_EMAIL = 'mailto:test@kucet.ac.in';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('delivers push only to matching user_type when student.id === staff.id', async () => {
    mockSelectWhere.mockResolvedValue([
      { id: 101, user_id: '5', user_type: 'student', endpoint: 'https://push.example/student', p256dh: 'a', auth_secret: 'b' },
      { id: 102, user_id: '5', user_type: 'staff', endpoint: 'https://push.example/staff', p256dh: 'c', auth_secret: 'd' },
      { id: 103, user_id: '5', user_type: 'faculty', endpoint: 'https://push.example/faculty', p256dh: 'e', auth_secret: 'f' },
    ]);
    mockSendNotification.mockResolvedValue({});

    const res = await PushNotificationService.sendToRecipients(
      [{ userId: '5', userType: 'student' }],
      { title: 'Approved', message: 'Your internship was approved' }
    );

    expect(res.sentCount).toBe(1);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    expect(mockSendNotification).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://push.example/student' }),
      expect.any(String)
    );
  });

  it('keeps backward compatibility for plain untyped recipient IDs', async () => {
    mockSelectWhere.mockResolvedValue([
      { id: 101, user_id: '5', user_type: 'student', endpoint: 'https://push.example/student', p256dh: 'a', auth_secret: 'b' },
    ]);
    mockSendNotification.mockResolvedValue({});

    const res = await PushNotificationService.sendToRecipients(['5'], { title: 'Test', message: 'Hello' });
    expect(res.sentCount).toBe(1);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
  });

  it('purges expired 410 push subscriptions', async () => {
    mockSelectWhere.mockResolvedValue([
      { id: 201, user_id: '5', user_type: 'student', endpoint: 'https://push.example/gone', p256dh: 'a', auth_secret: 'b' },
    ]);
    const goneErr = new Error('Gone');
    goneErr.statusCode = 410;
    mockSendNotification.mockRejectedValue(goneErr);

    const res = await PushNotificationService.sendToRecipients(
      [{ userId: '5', userType: 'student' }],
      { title: 'Test', message: 'Hello' }
    );

    expect(res.staleCount).toBe(1);
    expect(mockDeleteWhere).toHaveBeenCalledTimes(1);
  });

  it('persists in-app notification even when Web Push throws an error', async () => {
    mockSelectWhere.mockRejectedValue(new Error('Push DB error'));

    await InternshipNotificationService.notifyStudent({
      studentId: 5,
      title: 'Application Approved',
      message: 'Your application has been approved.',
    });

    expect(mockInsertValues).toHaveBeenCalledTimes(1);
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        user_type: 'STUDENT',
        user_id: 5,
        title: 'Application Approved',
      })
    );
  });

  it('skips Web Push cleanly when VAPID keys are missing while keeping in-app notification', async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;

    await InternshipNotificationService.notifyCoordinator({
      title: 'New Application',
      message: 'A student submitted an application.',
    });

    expect(mockInsertValues).toHaveBeenCalledTimes(1);
    expect(mockSendNotification).not.toHaveBeenCalled();
  });
});
