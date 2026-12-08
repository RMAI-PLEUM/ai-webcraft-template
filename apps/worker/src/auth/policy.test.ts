import { describe, expect, it } from 'vitest';

import {
  accountCanSignIn,
  can,
  isRecentAuthentication,
  normalizeEmail,
  recentAuthWindowSeconds,
  validatePassword,
} from './policy';

describe('authentication policy', () => {
  it('normalizes email identity without changing password strings', () => {
    expect(normalizeEmail('  Person@Example.COM ')).toBe('person@example.com');
    expect(validatePassword('  twelve chars  ')).toBe('valid');
  });

  it('enforces password length 6 through 128 without composition rules', () => {
    expect(validatePassword('')).toBe('too_short');
    expect(validatePassword('12345')).toBe('too_short');
    expect(validatePassword('123456')).toBe('valid');
    expect(validatePassword('abcdef')).toBe('valid');
    expect(validatePassword('ab12!?')).toBe('valid');
    expect(validatePassword('  ab  ')).toBe('valid');
    expect(validatePassword('correct horse battery staple')).toBe('valid');
    expect(validatePassword('a'.repeat(128))).toBe('valid');
    expect(validatePassword('a'.repeat(129))).toBe('too_long');
  });

  it('keeps role permissions centralized and least-privileged', () => {
    expect(can('student', 'security:manage-users')).toBe(false);
    expect(can('student', 'course:manage')).toBe(false);
    expect(can('student', 'media:manage')).toBe(false);
    expect(can('student', 'media:read-library')).toBe(false);
    expect(can('student', 'course:read-published')).toBe(true);
    expect(can('student', 'learning:write-self')).toBe(true);
    expect(can('student', 'learning:read-admin')).toBe(false);
    expect(can('admin', 'course:manage')).toBe(true);
    expect(can('admin', 'media:manage')).toBe(true);
    expect(can('admin', 'media:read-library')).toBe(true);
    expect(can('admin', 'learning:read-admin')).toBe(false);
    expect(can('super_admin', 'learning:read-admin')).toBe(true);
    expect(can('admin', 'security:manage-users')).toBe(true);
    expect(can('admin', 'security:super-admin')).toBe(false);
    expect(can('super_admin', 'security:super-admin')).toBe(true);
  });

  it('separates student access reads from administrative access mutations', () => {
    expect(can('student', 'access:read-self')).toBe(true);
    expect(can('student', 'access:manage')).toBe(false);
    expect(can('student', 'access:block')).toBe(false);
    expect(can('admin', 'access:summary')).toBe(true);
    expect(can('admin', 'access:manage')).toBe(true);
    expect(can('super_admin', 'access:block')).toBe(true);
  });

  it('uses a five-minute admin and ten-minute student recent-auth window', () => {
    expect(recentAuthWindowSeconds('admin')).toBe(300);
    expect(recentAuthWindowSeconds('super_admin')).toBe(300);
    expect(recentAuthWindowSeconds('student')).toBe(600);
    const now = Date.parse('2026-09-18T12:00:00.000Z');
    expect(isRecentAuthentication('2026-09-18T11:55:01.000Z', 'admin', now)).toBe(true);
    expect(isRecentAuthentication('2026-09-18T11:54:59.000Z', 'admin', now)).toBe(false);
    expect(isRecentAuthentication('2026-09-18T11:50:01.000Z', 'student', now)).toBe(true);
    expect(isRecentAuthentication(null, 'student', now)).toBe(false);
  });

  it('allows sign-in only for active business accounts', () => {
    expect(accountCanSignIn('ACTIVE')).toBe(true);
    expect(accountCanSignIn('PENDING_ACTIVATION')).toBe(false);
    expect(accountCanSignIn('DISABLED')).toBe(false);
    expect(accountCanSignIn('CLOSED')).toBe(false);
    expect(accountCanSignIn('SECURITY_BLOCKED')).toBe(false);
  });
});
