import { describe, expect, it, vi } from 'vitest';

import { createCourseNavigationRequest } from './course-navigation-request';

describe('course navigation requests', () => {
  it('blocks duplicate clicks only while the current request is pending', () => {
    const requests = createCourseNavigationRequest();
    const first = requests.begin()!;
    expect(requests.pending).toBe(true);
    expect(requests.begin()).toBeNull();
    first.finish();
    expect(requests.pending).toBe(false);
    expect(requests.begin()).not.toBeNull();
  });

  it('invalidates pending results when returning to the catalog or unmounting', () => {
    const requests = createCourseNavigationRequest();
    const first = requests.begin()!;
    requests.invalidate();
    expect(first.isCurrent()).toBe(false);
    expect(requests.pending).toBe(false);
  });

  it('allows back/forward to start a new request before the old one settles', () => {
    const requests = createCourseNavigationRequest();
    const old = requests.begin()!;
    requests.invalidate();
    const latest = requests.begin()!;
    old.finish();
    expect(latest.isCurrent()).toBe(true);
    expect(requests.pending).toBe(true);
    expect(requests.begin()).toBeNull();
  });

  it.each(['resolve', 'reject'] as const)(
    'does not apply a stale %s or release a newer request',
    async (outcome) => {
      const requests = createCourseNavigationRequest();
      const old = requests.begin()!;
      let resolve!: (value: string) => void;
      let reject!: (reason: Error) => void;
      const delayed = new Promise<string>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      const apply = vi.fn();
      const showError = vi.fn();
      const oldLoad = (async () => {
        try {
          const value = await delayed;
          if (old.isCurrent()) apply(value);
        } catch {
          if (old.isCurrent()) showError();
        } finally {
          old.finish();
        }
      })();
      requests.invalidate();
      const latest = requests.begin()!;
      if (outcome === 'resolve') resolve('obsolete course');
      else reject(new Error('obsolete failure'));
      await oldLoad;
      expect(apply).not.toHaveBeenCalled();
      expect(showError).not.toHaveBeenCalled();
      expect(latest.isCurrent()).toBe(true);
      latest.finish();
      expect(requests.pending).toBe(false);
    },
  );
});
