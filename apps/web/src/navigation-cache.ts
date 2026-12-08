// Short-lived presentation snapshots only. Never persist account data or use
// these snapshots to authorize a lesson, media request or administrative write.
type Identity = { id: string; role: 'student' | 'admin' | 'super_admin' };
let identity: Identity | null = null;
let verifiedAt = 0;
let generation = 0;
const entries = new Map<string, { value: unknown; expires: number }>();
const listeners = new Set<() => void>();
export const navigationGeneration = () => generation;
export const subscribeNavigationReset = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function clearNavigationCache() {
  const hadIdentity = identity !== null;
  identity = null;
  verifiedAt = 0;
  entries.clear();
  generation++;
  if (hadIdentity) listeners.forEach((listener) => listener());
}
export function rememberNavigationIdentity(next: Identity) {
  if (identity && (identity.id !== next.id || identity.role !== next.role)) clearNavigationCache();
  identity = { id: next.id, role: next.role };
  verifiedAt = Date.now();
}
export function navigationIdentity(): Identity | null {
  return identity && Date.now() - verifiedAt < 30_000 ? identity : null;
}
export function readNavigationCache<T>(key: string): T | null {
  if (!navigationIdentity()) return null;
  const entry = entries.get(key);
  if (!entry || entry.expires <= Date.now()) {
    entries.delete(key);
    return null;
  }
  return entry.value as T;
}
export function writeNavigationCache(key: string, value: unknown, ticket: number) {
  if (!identity || ticket !== generation) return;
  // Only a small fixed set of presentation snapshots is retained in this tab.
  if (entries.size >= 12 && !entries.has(key)) entries.delete(entries.keys().next().value!);
  entries.set(key, { value, expires: Date.now() + 60_000 });
}
export function invalidateNavigationData() {
  entries.clear();
}

// Only a non-sensitive reset signal crosses tabs; no cached data is transmitted.
export function broadcastNavigationReset() {
  clearNavigationCache();
  try {
    localStorage.setItem('lms-navigation-reset', crypto.randomUUID());
  } catch {
    /* optional */
  }
}
