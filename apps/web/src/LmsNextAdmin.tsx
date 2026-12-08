import { useEffect, useState } from 'react';
import { shop } from '@lms/shop';
import { LmsNextAdminEditor } from './LmsNextAdminEditor';
import { loadSelfAccount } from './account-security';
import { loadNextAdminRuntime, type NextAdminRuntime } from './next-admin-api';
import { MediaLibrary } from './MediaLibrary';
import { LmsNextAdminCourseView } from './LmsNextAdminCourseView';
import { LmsNextAdminStudentView } from './LmsNextAdminStudentView';
import { ShopBrand } from './ShopBrand';
import {
  navigationGeneration,
  readNavigationCache,
  writeNavigationCache,
} from './navigation-cache';

export function LmsNextAdmin() {
  const [runtime, setRuntime] = useState<NextAdminRuntime | null>(() =>
    readNavigationCache('admin-runtime'),
  );
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const ticket = navigationGeneration();
    const cached = readNavigationCache<NextAdminRuntime>('admin-runtime');
    void loadSelfAccount(controller.signal)
      .then(async (account) => {
        if (!['admin', 'super_admin'].includes(account.role))
          throw new Error('หน้านี้สำหรับผู้ดูแลระบบเท่านั้น');
        // Never replace an editor's draft/revision underneath an active edit.
        // A write invalidates the snapshot; expiry/next entry reloads it normally.
        const loaded = cached ?? (await loadNextAdminRuntime(controller.signal));
        if (!controller.signal.aborted && ticket === navigationGeneration()) {
          if (!cached) writeNavigationCache('admin-runtime', loaded, ticket);
          setRuntime(loaded);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRuntime(null);
          setError(cause instanceof Error ? cause.message : 'โหลดหน้าจัดการไม่สำเร็จ');
        }
      });
    return () => controller.abort();
  }, [retry]);
  if (runtime && new URLSearchParams(window.location.search).get('view') === 'media')
    return <MediaLibrary onBack={() => window.location.assign('/admin/next')} />;
  if (runtime && new URLSearchParams(window.location.search).get('view') === 'student')
    return <LmsNextAdminStudentView state={runtime.initial} />;
  if (runtime && new URLSearchParams(window.location.search).get('view') === 'course-preview')
    return (
      <LmsNextAdminCourseView
        state={runtime.initial}
        courseId={new URLSearchParams(window.location.search).get('course') ?? ''}
        backHref={
          new URLSearchParams(window.location.search).get('from') === 'student'
            ? '/admin/next?view=student'
            : undefined
        }
      />
    );
  if (runtime) return <LmsNextAdminEditor runtime={runtime} />;
  return (
    <main className="account-entry login-page">
      <section className="account-card login-card login-status-card" aria-live="polite">
        <ShopBrand className="login-brand-lockup" />
        <p className="eyebrow">{shop.shopName}</p>
        <h1>{error ? 'เชื่อมต่อระบบไม่ได้' : 'กำลังเตรียมห้องเรียน'}</h1>
        {error ? (
          <div role="alert">
            <p className="login-intro">
              {error === 'SIGN_IN_REQUIRED'
                ? 'กรุณาเข้าสู่ระบบด้วยบัญชีผู้ดูแลก่อนเปิดหน้าจัดการ'
                : error}
            </p>
            <div className="login-status-actions">
              <button
                className="secondary-button"
                onClick={() => {
                  setError('');
                  setRetry((n) => n + 1);
                }}
              >
                ลองอีกครั้ง
              </button>
              <a className="primary-button" href="/login">
                เข้าสู่ระบบ
              </a>
            </div>
          </div>
        ) : (
          <>
            <p className="login-intro" role="status">
              กำลังโหลดข้อมูลคอร์สและตรวจสิทธิ์ผู้ดูแล รอสักครู่นะครับ
            </p>
            <span className="login-status-indicator" aria-hidden="true" />
          </>
        )}
      </section>
    </main>
  );
}
