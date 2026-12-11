import { useEffect, useState } from 'react';
import { shop } from '@lms/shop';
import type { LearningCourseCatalogResponse } from '@lms/contracts';
import { LearnerHeader } from './LearnerHeader';
import { loadSelfAccount, type SelfAccount } from './account-security';
import { memberRequest, type MemberSelf } from './member-api';
import { nextOverviewLocation } from './lms-next';

export function AccountOverview() {
  const [self, setSelf] = useState<MemberSelf | null>(null);
  const [account, setAccount] = useState<SelfAccount | null>(null);
  const [catalog, setCatalog] = useState<LearningCourseCatalogResponse | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      loadSelfAccount(controller.signal),
      memberRequest<MemberSelf>('/api/members/me', undefined, 'GET', controller.signal),
    ])
      .then(async ([identity, profile]) => {
        if (controller.signal.aborted) return;
        setAccount(identity);
        setSelf(profile);
        if (identity.role === 'student') {
          const courses = await memberRequest<LearningCourseCatalogResponse>(
            '/api/learning/courses',
            undefined,
            'GET',
            controller.signal,
          );
          if (!controller.signal.aborted) setCatalog(courses);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดบัญชีไม่ได้ กรุณาเข้าสู่ระบบหรือลองใหม่');
      });
    return () => controller.abort();
  }, [reload]);
  return (
    <main className="next-account-preview" id="main-content">
      <LearnerHeader showClassroomTabs />
      <div className="next-account-preview-inner">
        <div className="next-account-preview-heading">
          <p>{shop.shopName}</p>
          <h1>บัญชีของฉัน</h1>
        </div>
        {error && (
          <p role="alert">
            {error}{' '}
            <button
              className="secondary-button"
              onClick={() => {
                setError('');
                setReload((n) => n + 1);
              }}
            >
              ลองใหม่
            </button>{' '}
            <a href="/login">เข้าสู่ระบบ</a>
          </p>
        )}
        {!self && !error && <p role="status">กำลังโหลดบัญชี…</p>}
        {self && account && (
          <>
            <section className="next-account-preview-card">
              <div className="next-account-preview-avatar">
                {self.profile.avatar ? (
                  <img src={self.profile.avatar} alt="" />
                ) : (
                  self.profile.displayName.slice(0, 1)
                )}
              </div>
              <div>
                <h2>{self.profile.displayName}</h2>
                <p>{account.email}</p>
                <div className="next-account-preview-links">
                  <a className="secondary-button" href="/account/profile">
                    โปรไฟล์ของฉัน
                  </a>
                  <a className="secondary-button" href="/account/settings">
                    ตั้งค่าบัญชี
                  </a>
                </div>
              </div>
            </section>
            <div className="next-account-preview-grid">
              {catalog?.active.map((course) => (
                <section className="next-account-preview-panel" key={course.id}>
                  <h2>{course.title}</h2>
                  <p>
                    {course.progress?.completedRequiredLessons ?? 0} จาก{' '}
                    {course.progress?.requiredLessons ?? 0} บทเรียนหลัก
                  </p>
                  <a
                    className="next-account-preview-action"
                    href={nextOverviewLocation(course.slug)}
                  >
                    เรียนต่อ →
                  </a>
                </section>
              ))}
              {catalog && !catalog.active.length && (
                <section className="next-account-preview-panel">
                  <h2>ยังไม่มีคอร์สที่เปิดสิทธิ์</h2>
                  <a className="next-account-preview-action" href="/courses">
                    ดูคอร์สทั้งหมด →
                  </a>
                </section>
              )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
