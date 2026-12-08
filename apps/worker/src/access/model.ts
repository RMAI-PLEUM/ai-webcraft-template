export const ENTITLEMENT_SOURCE_TYPES = [
  'MANUAL',
  'MIGRATION',
  'PURCHASE',
  'BUNDLE',
  'PROMOTION',
  'GIFT',
] as const;
export type EntitlementSourceType = (typeof ENTITLEMENT_SOURCE_TYPES)[number];
export type EntitlementStatus = 'ACTIVE' | 'REVOKED' | 'SUSPENDED';

export type AccessReason =
  | 'ACCOUNT_BLOCKED'
  | 'ALLOWED'
  | 'ENTITLEMENT_EXPIRED'
  | 'ENTITLEMENT_NOT_STARTED'
  | 'NO_VALID_ENTITLEMENT'
  | 'RESOURCE_BLOCKED'
  | 'RESOURCE_UNAVAILABLE'
  | 'USER_BLOCKED';

export interface EntitlementEvidence {
  expiresAt: string | null;
  id: string;
  resourceId: string;
  resourceType: string;
  sourceId: string;
  sourceType: EntitlementSourceType;
  startsAt: string;
  status: EntitlementStatus;
  userId: string;
}

export interface AccessBlockEvidence {
  expiresAt: string | null;
  id: string;
  resourceId: string | null;
  resourceType: string | null;
  scopeType: 'RESOURCE' | 'USER';
  startsAt: string;
  status: 'ACTIVE' | 'LIFTED';
  userId: string;
}

export interface AccessDecision {
  allowed: boolean;
  evaluatedAt: string;
  nextChangeAt: string | null;
  reason: AccessReason;
  validEntitlementIds: string[];
}

export interface AccessResolverInput {
  accountActive: boolean;
  blocks: AccessBlockEvidence[];
  entitlements: EntitlementEvidence[];
  resourceAvailable: boolean;
  resourceId: string;
  resourceType: string;
  userId: string;
}

function epoch(value: string): number {
  return Date.parse(value);
}

function inWindow(startsAt: string, expiresAt: string | null, at: number): boolean {
  return epoch(startsAt) <= at && (expiresAt === null || epoch(expiresAt) > at);
}

function earliest(values: Array<string | null>): string | null {
  const present = values.filter((value): value is string => value !== null);
  if (!present.length) return null;
  return present.sort((a, b) => epoch(a) - epoch(b))[0] ?? null;
}

export function resolveEffectiveAccess(
  input: AccessResolverInput,
  now = new Date(),
): AccessDecision {
  const evaluatedAt = now.toISOString();
  const at = now.getTime();
  const denied = (reason: AccessReason, nextChangeAt: string | null = null): AccessDecision => ({
    allowed: false,
    evaluatedAt,
    nextChangeAt,
    reason,
    validEntitlementIds: [],
  });

  if (!input.accountActive) return denied('ACCOUNT_BLOCKED');
  if (!input.resourceAvailable) return denied('RESOURCE_UNAVAILABLE');

  const activeBlocks = input.blocks.filter(
    (block) =>
      block.status === 'ACTIVE' &&
      block.userId === input.userId &&
      inWindow(block.startsAt, block.expiresAt, at),
  );
  const userBlock = activeBlocks.find((block) => block.scopeType === 'USER');
  if (userBlock) return denied('USER_BLOCKED', userBlock.expiresAt);
  const resourceBlock = activeBlocks.find(
    (block) =>
      block.scopeType === 'RESOURCE' &&
      block.resourceType === input.resourceType &&
      block.resourceId === input.resourceId,
  );
  if (resourceBlock) return denied('RESOURCE_BLOCKED', resourceBlock.expiresAt);

  const relevant = input.entitlements.filter(
    (entitlement) =>
      entitlement.resourceType === input.resourceType &&
      entitlement.resourceId === input.resourceId &&
      entitlement.userId === input.userId,
  );
  const valid = relevant.filter(
    (entitlement) =>
      entitlement.status === 'ACTIVE' && inWindow(entitlement.startsAt, entitlement.expiresAt, at),
  );
  if (valid.length) {
    const hasLifetime = valid.some((entitlement) => entitlement.expiresAt === null);
    const expiries = valid
      .map((entitlement) => entitlement.expiresAt)
      .filter((value): value is string => value !== null)
      .sort((a, b) => epoch(b) - epoch(a));
    return {
      allowed: true,
      evaluatedAt,
      nextChangeAt: hasLifetime ? null : (expiries[0] ?? null),
      reason: 'ALLOWED',
      validEntitlementIds: valid.map((entitlement) => entitlement.id).sort(),
    };
  }

  const future = relevant.filter(
    (entitlement) => entitlement.status === 'ACTIVE' && epoch(entitlement.startsAt) > at,
  );
  if (future.length) {
    return denied(
      'ENTITLEMENT_NOT_STARTED',
      earliest(future.map((entitlement) => entitlement.startsAt)),
    );
  }
  const expired = relevant.filter(
    (entitlement) =>
      entitlement.status === 'ACTIVE' &&
      entitlement.expiresAt !== null &&
      epoch(entitlement.expiresAt) <= at,
  );
  if (expired.length) return denied('ENTITLEMENT_EXPIRED');
  return denied('NO_VALID_ENTITLEMENT');
}
