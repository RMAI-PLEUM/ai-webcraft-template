import { useEffect, useState, type ReactNode } from 'react';

import { loadSelfAccount } from './account-security';
import { safeLearnerDestination } from './learner-navigation';
import { clearNavigationCache } from './navigation-cache';

/*
 * Local template previews (dev builds with `?theme=`) and the public demo build (every page).
 * A visitor who is not signed in browses as the seeded sample student: the worker's
 * `/api/auth/shop/demo-session` creates that session without a password on a local worker and
 * on the demo, and answers 404 on staging and production. Production builds drop this module;
 * the real sign-in flow is unchanged.
 */

let pending: Promise<boolean> | null = null;

/** Signs this browser in as the sample student; false when the worker refuses. */
export function startDemoSession(fetcher: typeof fetch = fetch): Promise<boolean> {
  pending ??= fetcher('/api/auth/shop/demo-session', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
    .then((response) => response.ok)
    .catch(() => false)
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Account pages a preview never needs: send them on to where they were going. */
const SIGN_IN_PAGES = new Set([
  '/login',
  '/activate',
  '/activation/request',
  '/forgot-password',
  '/reset-password',
  '/join',
]);

export function demoRedirect(pathname: string, search: string): string | null {
  if (!SIGN_IN_PAGES.has(pathname)) return null;
  const next = new URLSearchParams(search).get('next');
  const community = next && /^\/community(\/[a-zA-Z0-9_-]+)*\/?$/.test(next) ? next : null;
  return safeLearnerDestination(next) ?? community ?? '/';
}

/** Writes the demo refuses quietly: opening a lesson's progress is not the visitor's action. */
const QUIET_WRITES = /\/progress\/(start|checkpoint)$/;
let noticeInstalled = false;

/** The demo's refusal ("เว็บตัวอย่าง ปิดการบันทึก") from the worker, or null. */
export async function readOnlyNotice(response: Response, url: string): Promise<string | null> {
  if (response.status !== 403 || QUIET_WRITES.test(new URL(url, 'http://demo.invalid').pathname))
    return null;
  try {
    const body = (await response.clone().json()) as { error?: { code?: string; message?: string } };
    return body.error?.code === 'DEMO_READ_ONLY' ? (body.error.message ?? null) : null;
  } catch {
    return null;
  }
}

function showNotice(message: string) {
  document.querySelector('.demo-read-only-notice')?.remove();
  const note = document.createElement('div');
  note.className = 'demo-read-only-notice';
  note.setAttribute('role', 'status');
  note.textContent = message;
  Object.assign(note.style, {
    position: 'fixed',
    left: '50%',
    bottom: '24px',
    transform: 'translateX(-50%)',
    zIndex: '2147483647',
    padding: '10px 18px',
    borderRadius: '999px',
    background: 'rgba(20, 20, 20, 0.92)',
    color: '#fff',
    font: '600 15px/1.4 system-ui, sans-serif',
    boxShadow: '0 6px 24px rgba(0, 0, 0, 0.25)',
  });
  document.body.append(note);
  window.setTimeout(() => note.remove(), 3200);
}

/** Demo build: a refused write shows a short note instead of failing without a word. */
function installReadOnlyNotice() {
  if (noticeInstalled) return;
  noticeInstalled = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    void readOnlyNotice(response, url).then((message) => message && showNotice(message));
    return response;
  };
}

/** Makes sure the preview is signed in before any page decides what to show. */
export function DemoSessionGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (__LMS_DEMO__) installReadOnlyNotice();
    let live = true;
    void loadSelfAccount()
      .then(() => undefined)
      .catch(async (cause: unknown) => {
        if (!(cause instanceof Error) || cause.message !== 'SIGN_IN_REQUIRED') return;
        // Without the seeded sample (or off a local worker) the page stays signed out.
        if (await startDemoSession()) clearNavigationCache();
      })
      .finally(() => {
        if (!live) return;
        const redirect = demoRedirect(window.location.pathname, window.location.search);
        if (redirect) window.location.replace(redirect);
        else setReady(true);
      });
    return () => {
      live = false;
    };
  }, []);
  return ready ? children : null;
}
