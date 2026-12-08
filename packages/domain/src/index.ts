/**
 * Stable context names from the Phase 0 Domain Map.
 * This package deliberately defines no business entities or behavior in Phase 1.
 */
export const DOMAIN_CONTEXTS = [
  'identity-auth',
  'profiles',
  'catalog',
  'commerce',
  'payments',
  'provisioning',
  'entitlements',
  'access-policy',
  'learning',
  'progress',
  'media',
  'communications',
  'attribution',
  'consent-privacy',
  'migration',
  'audit-operations',
] as const;

export type DomainContext = (typeof DOMAIN_CONTEXTS)[number];
