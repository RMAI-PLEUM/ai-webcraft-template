import { useEffect, useState, type ReactNode } from 'react';

import { AccountEntry } from './AccountEntry';
import { safeLearnerDestination, type LearnerReturnDestination } from './learner-navigation';
import { PublicDiscovery } from './PublicDiscovery';
import { PublicCourseDetail } from './PublicCourseDetail';
import { ShopBrand } from './ShopBrand';
import { loadSelfAccount } from './account-security';
import { shop } from '@lms/shop';
import { readNextOverviewLocation } from './lms-next';
import { navigationIdentity } from './navigation-cache';

type EntryState = 'checking' | 'error' | 'signed-in' | 'signed-out';

export function learnerReturnTo(pathname: string): LearnerReturnDestination {
  return safeLearnerDestination(pathname) ?? '/';
}

export function signedOutPublicCourseSlug(pathname: string): string | null {
  const url = new URL(pathname, 'https://lms-next.invalid');
  if (url.origin !== 'https://lms-next.invalid') return null;
  return readNextOverviewLocation(url);
}

export function LearnerEntryGate({
  children,
  pathname,
}: {
  children: ReactNode;
  pathname: string;
}) {
  const [entryState, setEntryState] = useState<EntryState>(() =>
    navigationIdentity() ? 'signed-in' : 'checking',
  );
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void loadSelfAccount(controller.signal)
      .then(() => {
        if (!controller.signal.aborted) setEntryState('signed-in');
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setEntryState(
          cause instanceof Error && cause.message === 'SIGN_IN_REQUIRED' ? 'signed-out' : 'error',
        );
      });
    return () => controller.abort();
  }, [retry]);

  if (entryState === 'signed-in') return children;
  if (entryState === 'signed-out') {
    if (pathname === '/' || pathname === '/courses') {
      return <PublicDiscovery />;
    }
    const courseSlug = signedOutPublicCourseSlug(pathname);
    if (courseSlug) return <PublicCourseDetail slug={courseSlug} />;
    return (
      <AccountEntry mode="login" returnTo={learnerReturnTo(pathname + window.location.search)} />
    );
  }

  return (
    <main className="account-entry login-page">
      <section className="account-card login-card login-status-card" aria-live="polite">
        <ShopBrand className="login-brand-lockup" />
        <p className="eyebrow">{shop.shopName}</p>
        <h1>{entryState === 'checking' ? 'กำลังเตรียมห้องเรียน' : 'เชื่อมต่อระบบไม่ได้'}</h1>
        <p className="login-intro">
          {entryState === 'checking'
            ? 'กำลังตรวจสอบการเข้าสู่ระบบของคุณ รอสักครู่นะครับ'
            : 'ยังตรวจสอบการเข้าสู่ระบบไม่ได้ กรุณาลองเชื่อมต่ออีกครั้ง'}
        </p>
        {entryState === 'checking' ? (
          <span className="login-status-indicator" aria-hidden="true" />
        ) : (
          <button
            className="primary-button enrollment-wide-action"
            onClick={() => {
              setEntryState('checking');
              setRetry((v) => v + 1);
            }}
          >
            ลองอีกครั้ง
          </button>
        )}
      </section>
    </main>
  );
}
