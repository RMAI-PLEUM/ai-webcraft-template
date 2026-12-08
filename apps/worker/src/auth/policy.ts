import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@lms/contracts';

export const ROLES = ['student', 'admin', 'super_admin'] as const;
export type Role = (typeof ROLES)[number];

export const ACCOUNT_STATES = [
  'PENDING_ACTIVATION',
  'ACTIVE',
  'DISABLED',
  'CLOSED',
  'SECURITY_BLOCKED',
] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

export type Permission =
  | 'account:provision'
  | 'account:read-self'
  | 'access:block'
  | 'access:manage'
  | 'access:read-self'
  | 'access:summary'
  | 'course:manage'
  | 'course:preview'
  | 'course:read-published'
  | 'media:manage'
  | 'media:read-library'
  | 'learning:read-admin'
  | 'learning:write-self'
  | 'provisioning:read-admin'
  | 'profile:update-self'
  | 'security:manage-self'
  | 'security:manage-users'
  | 'security:super-admin';

const grants: Record<Role, ReadonlySet<Permission>> = {
  student: new Set([
    'account:read-self',
    'access:read-self',
    'course:read-published',
    'learning:write-self',
    'profile:update-self',
    'security:manage-self',
  ]),
  admin: new Set([
    'account:provision',
    'account:read-self',
    'access:block',
    'access:manage',
    'access:read-self',
    'access:summary',
    'course:manage',
    'course:preview',
    'course:read-published',
    'media:manage',
    'media:read-library',
    'provisioning:read-admin',
    'profile:update-self',
    'security:manage-self',
    'security:manage-users',
  ]),
  super_admin: new Set([
    'account:provision',
    'account:read-self',
    'access:block',
    'access:manage',
    'access:read-self',
    'access:summary',
    'course:manage',
    'course:preview',
    'course:read-published',
    'media:manage',
    'media:read-library',
    'learning:read-admin',
    'provisioning:read-admin',
    'profile:update-self',
    'security:manage-self',
    'security:manage-users',
    'security:super-admin',
  ]),
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && ROLES.includes(value as Role);
}

export function can(role: Role, permission: Permission): boolean {
  return grants[role].has(permission);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validatePassword(password: string): 'valid' | 'too_long' | 'too_short' {
  if (password.length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (password.length > PASSWORD_MAX_LENGTH) return 'too_long';
  return 'valid';
}

export function recentAuthWindowSeconds(role: Role): number {
  return role === 'student' ? 10 * 60 : 5 * 60;
}

export function isRecentAuthentication(
  verifiedAt: string | null,
  role: Role,
  now = Date.now(),
): boolean {
  if (!verifiedAt) return false;
  const age = now - Date.parse(verifiedAt);
  return age >= 0 && age <= recentAuthWindowSeconds(role) * 1_000;
}

export function accountCanSignIn(state: AccountState): boolean {
  return state === 'ACTIVE';
}
