import type { SelfAccount } from './account-security';

const PREFIX = 'lms:owner-video:v1:';
const MAX_AGE = 180 * 24 * 60 * 60 * 1000;
type BookmarkStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function bookmarkOwner(account: Pick<SelfAccount, 'id' | 'role'> | null): string | null {
  return account?.id && (account.role === 'admin' || account.role === 'super_admin')
    ? account.id
    : null;
}

/** Browser-local bookmarks only. No learner progress, completion, email, or media URLs. */
export function createOwnerVideoBookmark(
  storage: () => BookmarkStorage,
  scope: { ownerId: string; courseSlug: string; lessonId: string },
  now = Date.now,
) {
  const key = (version: string) =>
    PREFIX +
    [scope.ownerId, scope.courseSlug, scope.lessonId, version].map(encodeURIComponent).join(':');
  let pending: { version: string; position: number } | null = null;
  let lastWrite = -Infinity;
  function flush(): boolean {
    if (!pending) return true;
    try {
      storage().setItem(
        key(pending.version),
        JSON.stringify({ position: pending.position, at: now() }),
      );
      lastWrite = now();
      pending = null;
      return true;
    } catch {
      return false;
    }
  }
  return {
    read(version: string): number {
      try {
        const data = JSON.parse(storage().getItem(key(version)) ?? 'null');
        return data &&
          Number.isFinite(data.position) &&
          data.position >= 0 &&
          Number.isFinite(data.at) &&
          data.at <= now() &&
          now() - data.at <= MAX_AGE
          ? data.position
          : 0;
      } catch {
        return 0;
      }
    },
    record(version: string, position: number, force = false): boolean {
      if (!version || !Number.isFinite(position) || position < 0) return false;
      pending = { version, position };
      return force || now() - lastWrite >= 1000 ? flush() : true;
    },
    flush,
  };
}
