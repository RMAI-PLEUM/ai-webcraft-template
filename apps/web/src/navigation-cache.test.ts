import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LearnerEntryGate } from './LearnerEntryGate';
import { loadSelfAccount, signOutAccount } from './account-security';
import { nextAdminRequest } from './next-admin-api';
import {
  clearNavigationCache,
  navigationGeneration,
  navigationIdentity,
  readNavigationCache,
  rememberNavigationIdentity,
  writeNavigationCache,
} from './navigation-cache';
import { followTabLink, isTabDestination, beforeNavigateEvent } from './client-navigation';
import type { MouseEvent } from 'react';

afterEach(() => {
  clearNavigationCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const owner = { id: 'fixture-owner', role: 'super_admin' as const };
function seed() {
  rememberNavigationIdentity(owner);
  writeNavigationCache('catalog-feed', { courses: ['fixture'] }, navigationGeneration());
}
describe('account-scoped navigation snapshots', () => {
  it('shares concurrent self reads without one caller aborting the others', async () => {
    let complete!: (r: Response) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          complete = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const abort = new AbortController();
    const first = loadSelfAccount(abort.signal);
    const second = loadSelfAccount();
    abort.abort();
    complete(
      Response.json({
        account: { ...owner, email: 'fixture@example.test', twoFactorEnabled: false },
      }),
    );
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).resolves.toMatchObject(owner);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('does not cache private data without a verified account', () => {
    writeNavigationCache('x', 'private', navigationGeneration());
    expect(readNavigationCache('x')).toBeNull();
  });
  it('restores a warm presentation without a full-page account loader', () => {
    seed();
    expect(readNavigationCache('catalog-feed')).toEqual({ courses: ['fixture'] });
    expect(
      renderToStaticMarkup(
        createElement(LearnerEntryGate, { pathname: '/courses', children: 'warm-content' }),
      ),
    ).toBe('warm-content');
  });
  it('expires identity at 30 seconds and data at 60 seconds even if reverified', () => {
    vi.useFakeTimers();
    seed();
    vi.advanceTimersByTime(30_001);
    expect(navigationIdentity()).toBeNull();
    expect(readNavigationCache('catalog-feed')).toBeNull();
    rememberNavigationIdentity(owner);
    expect(readNavigationCache('catalog-feed')).not.toBeNull();
    vi.advanceTimersByTime(30_001);
    rememberNavigationIdentity(owner);
    expect(readNavigationCache('catalog-feed')).toBeNull();
  });
  it('clears snapshots on account or role changes', () => {
    seed();
    rememberNavigationIdentity({ id: 'another', role: 'student' });
    expect(readNavigationCache('catalog-feed')).toBeNull();
    seed();
    rememberNavigationIdentity({ ...owner, role: 'student' });
    expect(readNavigationCache('catalog-feed')).toBeNull();
  });
  it('rejects late responses from a previous login generation', () => {
    seed();
    const ticket = navigationGeneration();
    clearNavigationCache();
    rememberNavigationIdentity({ id: 'another', role: 'student' });
    writeNavigationCache('catalog-feed', 'old-private-data', ticket);
    expect(readNavigationCache('catalog-feed')).toBeNull();
  });
  it('does not allow an in-flight self response to repopulate after logout', async () => {
    seed();
    let complete!: (r: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      ),
    );
    const pending = loadSelfAccount();
    clearNavigationCache();
    complete(
      Response.json({
        account: { ...owner, email: 'fixture@example.test', twoFactorEnabled: false },
      }),
    );
    await pending;
    expect(navigationIdentity()).toBeNull();
  });
  it.each([401, 403])('removes snapshots when self returns %s', async (status) => {
    seed();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(loadSelfAccount()).rejects.toThrow();
    expect(navigationIdentity()).toBeNull();
    expect(readNavigationCache('catalog-feed')).toBeNull();
  });
  it('invalidates data before an editor mutation even if it fails', async () => {
    seed();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 409 })));
    await expect(nextAdminRequest('/api/admin/fixture', 'PUT', {})).rejects.toThrow();
    expect(readNavigationCache('catalog-feed')).toBeNull();
  });
  it('clears on confirmed logout and broadcasts only a reset signal', async () => {
    seed();
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(new Response(null, { status: 401 })),
    );
    await signOutAccount();
    expect(navigationIdentity()).toBeNull();
    expect(setItem).toHaveBeenCalled();
    expect(JSON.stringify(setItem.mock.calls)).not.toContain(owner.id);
  });
});

describe('bounded client-side tab navigation', () => {
  function setup(destination = '/courses', from = '/account') {
    const history = { pushState: vi.fn() };
    const dispatchEvent = vi.fn(() => true);
    vi.stubGlobal('window', {
      location: new URL(from, 'https://learn.example.test'),
      history,
      dispatchEvent,
      scrollY: 125,
    });
    const event = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: vi.fn(),
      currentTarget: {
        href: new URL(destination, 'https://learn.example.test').href,
        target: '',
        hasAttribute: () => false,
      },
    };
    return {
      history,
      dispatchEvent,
      event,
      follow: () => followTabLink(event as unknown as MouseEvent<HTMLAnchorElement>),
    };
  }
  it('pushes a tab URL without reloading the document', () => {
    const f = setup();
    f.follow();
    expect(f.event.preventDefault).toHaveBeenCalled();
    expect(f.history.pushState).toHaveBeenCalledWith(null, '', '/courses');
  });
  it('preserves modified clicks and clicking the active tab does not reload', () => {
    const modified = setup();
    modified.event.ctrlKey = true;
    modified.follow();
    expect(modified.event.preventDefault).not.toHaveBeenCalled();
    const same = setup('/courses', '/courses');
    same.follow();
    expect(same.history.pushState).not.toHaveBeenCalled();
  });
  it.each([
    '/login',
    '/checkout',
    '/learn/sample',
    '/courses?x=1',
    'https://other.example/courses',
  ])('leaves %s native', (path) => {
    const f = setup(path);
    f.follow();
    expect(f.event.preventDefault).not.toHaveBeenCalled();
  });
  it('honors an unsaved-draft cancellation before changing history', () => {
    const f = setup();
    f.dispatchEvent.mockImplementation((event?: Event) => event?.type !== beforeNavigateEvent);
    f.follow();
    expect(f.history.pushState).not.toHaveBeenCalled();
  });
  it('limits fast navigation to the catalog, excluding anchors and queries', () => {
    expect(isTabDestination(new URL('https://example.test/courses'))).toBe(true);
    expect(isTabDestination(new URL('https://example.test/courses#post'))).toBe(false);
  });
});
