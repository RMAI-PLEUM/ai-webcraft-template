import { describe, expect, it } from 'vitest';

import {
  resolveEffectiveAccess,
  type AccessResolverInput,
  type EntitlementEvidence,
} from './model';

const now = new Date('2026-09-18T12:00:00.000Z');

function grant(change: Partial<EntitlementEvidence> = {}): EntitlementEvidence {
  return {
    expiresAt: null,
    id: 'grant-1',
    resourceId: 'course-1',
    resourceType: 'COURSE',
    sourceId: 'manual-1',
    sourceType: 'MANUAL',
    startsAt: '2026-09-18T00:00:00.000Z',
    status: 'ACTIVE',
    userId: 'user-1',
    ...change,
  };
}

function input(change: Partial<AccessResolverInput> = {}): AccessResolverInput {
  return {
    accountActive: true,
    blocks: [],
    entitlements: [grant()],
    resourceAvailable: true,
    resourceId: 'course-1',
    resourceType: 'COURSE',
    userId: 'user-1',
    ...change,
  };
}

describe('effective access resolver', () => {
  it('denies when no grant exists', () => {
    expect(resolveEffectiveAccess(input({ entitlements: [] }), now).reason).toBe(
      'NO_VALID_ENTITLEMENT',
    );
  });

  it('allows an active lifetime grant', () => {
    expect(resolveEffectiveAccess(input(), now)).toMatchObject({
      allowed: true,
      nextChangeAt: null,
      reason: 'ALLOWED',
      validEntitlementIds: ['grant-1'],
    });
  });

  it.each([
    ['SUSPENDED', 'NO_VALID_ENTITLEMENT'],
    ['REVOKED', 'NO_VALID_ENTITLEMENT'],
  ] as const)('denies a %s grant', (status, reason) => {
    expect(resolveEffectiveAccess(input({ entitlements: [grant({ status })] }), now).reason).toBe(
      reason,
    );
  });

  it('distinguishes future and expired grants at exact UTC boundaries', () => {
    expect(
      resolveEffectiveAccess(
        input({ entitlements: [grant({ startsAt: '2026-09-18T12:00:01.000Z' })] }),
        now,
      ),
    ).toMatchObject({
      reason: 'ENTITLEMENT_NOT_STARTED',
      nextChangeAt: '2026-09-18T12:00:01.000Z',
    });
    expect(
      resolveEffectiveAccess(
        input({ entitlements: [grant({ expiresAt: '2026-09-18T12:00:00.000Z' })] }),
        now,
      ).reason,
    ).toBe('ENTITLEMENT_EXPIRED');
  });

  it('allows when any independent grant is valid and uses the longest valid window', () => {
    const decision = resolveEffectiveAccess(
      input({
        entitlements: [
          grant({ id: 'revoked', status: 'REVOKED' }),
          grant({ expiresAt: '2026-09-19T00:00:00.000Z', id: 'short' }),
          grant({ expiresAt: '2026-10-01T00:00:00.000Z', id: 'long' }),
        ],
      }),
      now,
    );
    expect(decision).toMatchObject({
      allowed: true,
      nextChangeAt: '2026-10-01T00:00:00.000Z',
      validEntitlementIds: ['long', 'short'],
    });
  });

  it('keeps purchase, manual, and migration source grants independent', () => {
    expect(
      resolveEffectiveAccess(
        input({
          entitlements: [
            grant({ id: 'purchase', sourceType: 'PURCHASE', status: 'REVOKED' }),
            grant({ id: 'manual', sourceId: 'manual-2', sourceType: 'MANUAL' }),
          ],
        }),
        now,
      ).allowed,
    ).toBe(true);
    expect(
      resolveEffectiveAccess(
        input({
          entitlements: [
            grant({ id: 'suspended', status: 'SUSPENDED' }),
            grant({ id: 'migration', sourceId: 'legacy-1', sourceType: 'MIGRATION' }),
          ],
        }),
        now,
      ).validEntitlementIds,
    ).toEqual(['migration']);
  });

  it('lets an active user or targeted resource block override every grant', () => {
    const base = {
      expiresAt: null,
      id: 'block-1',
      startsAt: '2026-09-18T00:00:00.000Z',
      status: 'ACTIVE' as const,
      userId: 'user-1',
    };
    expect(
      resolveEffectiveAccess(
        input({ blocks: [{ ...base, resourceId: null, resourceType: null, scopeType: 'USER' }] }),
        now,
      ).reason,
    ).toBe('USER_BLOCKED');
    expect(
      resolveEffectiveAccess(
        input({
          blocks: [
            {
              ...base,
              resourceId: 'course-1',
              resourceType: 'COURSE',
              scopeType: 'RESOURCE',
            },
          ],
        }),
        now,
      ).reason,
    ).toBe('RESOURCE_BLOCKED');
  });

  it('ignores lifted, expired, future, and unrelated resource blocks', () => {
    const blocks = [
      {
        expiresAt: null,
        id: 'lifted',
        resourceId: null,
        resourceType: null,
        scopeType: 'USER' as const,
        startsAt: '2026-09-18T00:00:00.000Z',
        status: 'LIFTED' as const,
        userId: 'user-1',
      },
      {
        expiresAt: '2026-09-18T12:00:00.000Z',
        id: 'expired',
        resourceId: null,
        resourceType: null,
        scopeType: 'USER' as const,
        startsAt: '2026-09-17T00:00:00.000Z',
        status: 'ACTIVE' as const,
        userId: 'user-1',
      },
      {
        expiresAt: null,
        id: 'future',
        resourceId: null,
        resourceType: null,
        scopeType: 'USER' as const,
        startsAt: '2026-09-19T00:00:00.000Z',
        status: 'ACTIVE' as const,
        userId: 'user-1',
      },
      {
        expiresAt: null,
        id: 'other-course',
        resourceId: 'course-2',
        resourceType: 'COURSE',
        scopeType: 'RESOURCE' as const,
        startsAt: '2026-09-18T00:00:00.000Z',
        status: 'ACTIVE' as const,
        userId: 'user-1',
      },
    ];
    expect(resolveEffectiveAccess(input({ blocks }), now).allowed).toBe(true);
  });

  it('ignores evidence belonging to another user', () => {
    expect(
      resolveEffectiveAccess(input({ entitlements: [grant({ userId: 'user-2' })] }), now).reason,
    ).toBe('NO_VALID_ENTITLEMENT');
  });

  it('checks account and resource availability before grants', () => {
    expect(resolveEffectiveAccess(input({ accountActive: false }), now).reason).toBe(
      'ACCOUNT_BLOCKED',
    );
    expect(resolveEffectiveAccess(input({ resourceAvailable: false }), now).reason).toBe(
      'RESOURCE_UNAVAILABLE',
    );
  });
});
