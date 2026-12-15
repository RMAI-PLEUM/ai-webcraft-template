import { shop, type CourseExtras } from '@lms/shop';
import { useEffect, useState, type ReactNode } from 'react';

import { LearnerHeader } from './LearnerHeader';
import { LmsNextCourseOverview, type OverviewCourse } from './LmsNextCourseOverview';
import { PublicSiteHeader } from './PublicSiteHeader';
import { nextOverviewLocation } from './lms-next';
import { emptyCoursePageContent, type CoursePageContent } from './course-page-content';
import { CourseEnroll } from './CourseEnroll';
import { loadLearningCourse } from './course-opening';
import {
  canBuy,
  paidInThisBrowser,
  publicCourseArtUrl,
  rememberPaidCourse,
  returnedFromPayment,
  type PublicStorefront,
} from './public-catalog';
import { CoursePrice } from './PublicDiscovery';
import { courseExtras, formatMinutes } from './course-art';
import { InstructorCard } from './InstructorCard';
import {
  OutlineDialog,
  outlineStats,
  type OutlineDialogState,
  type PublicOutline,
} from './PublicCourseOutline';

export type PublicCourseSummary = PublicStorefront & {
  slug: string;
  title: string;
  subtitle: string | null;
  description: string;
};

export function findPublicCourse(
  courses: PublicCourseSummary[],
  slug: string,
): PublicCourseSummary | null {
  return courses.find((course) => course.slug === slug) ?? null;
}

const emptyOutline: PublicOutline = {
  moduleCount: 0,
  lessonCount: 0,
  totalDurationSeconds: 0,
  modules: [],
};

/** Titles only: the outline never carries lesson content or media identifiers. */
export function overviewCourse(
  course: PublicCourseSummary,
  outline: PublicOutline,
): OverviewCourse {
  return {
    slug: course.slug,
    title: course.title,
    subtitle: course.subtitle,
    description: course.description,
    thumbnailMediaId: null,
    modules: outline.modules.map((module) => ({
      id: module.id,
      title: module.title,
      lessons: module.lessons.map((lesson) => ({ id: lesson.id, title: lesson.title })),
    })),
  };
}

function PublicHeader({ signedIn, loginHref }: { signedIn: boolean; loginHref: string }) {
  if (signedIn) return <LearnerHeader showClassroomTabs />;
  return <PublicSiteHeader active="courses" loginHref={loginHref} />;
}

/** What the owner wrote in the course editor; a part left empty uses shop.config.json. */
export function withCourseExtras(
  content: CoursePageContent,
  { outcomes = [], audience = [] }: CourseExtras,
): CoursePageContent {
  return {
    ...content,
    benefits: content.benefits.length
      ? content.benefits
      : outcomes.map((title, index) => ({ id: `outcome-${index + 1}`, title, description: '' })),
    audience: content.audience.length ? content.audience : audience,
  };
}

/**
 * Signed in and just back from paying: access arrives a few seconds after Stripe tells the shop.
 * Waits for it instead of offering the same course again, then opens the student's course page.
 */
function OpeningAccess({ slug }: { slug: string }) {
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const check = async (attemptsLeft: number) => {
      const opened = await loadLearningCourse(slug).then(
        () => true,
        () => false,
      );
      if (stopped) return;
      if (opened) window.location.replace(nextOverviewLocation(slug));
      else if (attemptsLeft > 0)
        timer = window.setTimeout(() => void check(attemptsLeft - 1), 3_000);
      else setWaiting(false);
    };
    void check(10);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [slug]);
  if (waiting) return <p role="status">กำลังเปิดสิทธิ์เรียนให้บัญชีนี้ รอสักครู่…</p>;
  return (
    <>
      <p role="status">
        ยังไม่พบสิทธิ์เรียนในบัญชีนี้ หากชำระเงินด้วยอีเมลอื่น ให้เข้าสู่ระบบด้วยอีเมลนั้น
      </p>
      <button
        className="next-primary-action"
        type="button"
        onClick={() => window.location.reload()}
      >
        ตรวจสิทธิ์อีกครั้ง
      </button>
    </>
  );
}

/**
 * The designed class page for visitors and members who have not bought this course. Someone who
 * has paid (`paid`) or owns the shop (`shopOwner`) sees the same page without a buy button.
 */
export function PublicCourseView({
  course,
  outline,
  pageContent,
  signedIn,
  shopOwner = false,
  paid = false,
  onBuyAgain,
}: {
  course: PublicCourseSummary;
  outline: PublicOutline;
  pageContent: CoursePageContent;
  signedIn: boolean;
  shopOwner?: boolean;
  paid?: boolean;
  onBuyAgain?: () => void;
}) {
  const [dialog, setDialog] = useState<OutlineDialogState | null>(null);
  const loginHref = `/login?next=${encodeURIComponent(nextOverviewLocation(course.slug))}`;
  const buyAction = canBuy(course) ? <CourseEnroll slug={course.slug} signedIn={signedIn} /> : null;
  const studentViewHref = '/admin/next?view=student';
  let actions: ReactNode;
  if (shopOwner)
    actions = (
      <>
        <a className="next-primary-action" href={studentViewHref}>
          ดูมุมนักเรียน
        </a>
        <a className="next-public-secondary" href="/classroom">
          จัดการคอร์ส
        </a>
        <p>คุณเข้าสู่ระบบเป็นเจ้าของร้าน เปิดดูบทเรียนได้โดยไม่ต้องซื้อ</p>
      </>
    );
  else if (paid && signedIn) actions = <OpeningAccess slug={course.slug} />;
  else if (paid)
    actions = (
      <>
        <a className="next-primary-action" href={loginHref}>
          เข้าสู่ระบบเพื่อเรียน <span aria-hidden="true">→</span>
        </a>
        <p>ใช้อีเมลที่ชำระเงิน หากยังไม่เคยมีบัญชี ให้เปิดใช้งานจากลิงก์ในอีเมลก่อน</p>
        {canBuy(course) && onBuyAgain && (
          <button className="next-public-again" type="button" onClick={onBuyAgain}>
            ซื้อให้อีเมลอื่น
          </button>
        )}
      </>
    );
  else
    actions = (
      <>
        {canBuy(course) && <CourseEnroll slug={course.slug} signedIn={signedIn} prominent />}
        {signedIn ? (
          <p>บัญชีนี้ยังไม่มีสิทธิ์เรียนคอร์สนี้ ดูบทที่เปิดฟรีได้ในเนื้อหาคอร์สด้านล่าง</p>
        ) : (
          <a className="next-public-secondary" href={loginHref}>
            เข้าสู่ระบบเพื่อเรียน
          </a>
        )}
      </>
    );
  const lessons = new Map(
    outline.modules.flatMap((module) => module.lessons).map((lesson) => [lesson.id, lesson]),
  );
  return (
    <>
      <LmsNextCourseOverview
        course={overviewCourse(course, outline)}
        progress={null}
        pageContent={withCourseExtras(pageContent, courseExtras(course.slug))}
        onBack={() => window.location.assign('/courses')}
        onStart={() => undefined}
        publicView={{
          header: <PublicHeader signedIn={signedIn} loginHref={loginHref} />,
          coverUrl: publicCourseArtUrl(course),
          longPoster: courseExtras(course.slug).longPoster ?? null,
          instructor: <InstructorCard />,
          badge: course.category ?? 'คอร์สออนไลน์',
          facts: [...outlineStats(outline).slice(2), `สอนโดย ${shop.instructor.name}`],
          price: (course.comingSoon || course.price != null) && (
            <div className="next-public-price">
              <CoursePrice course={course} />
            </div>
          ),
          actions: <div className="next-public-actions">{actions}</div>,
          lessonTag: (lessonId) => {
            const lesson = lessons.get(lessonId);
            return (
              <span className="next-public-lesson-tag">
                {lesson && (
                  <span className="next-outline-time">
                    {formatMinutes(lesson.durationSeconds / 60)}
                  </span>
                )}
                {lesson?.freePreview ? (
                  <span className="next-outline-free">ดูฟรี</span>
                ) : (
                  <span className="next-outline-lock" aria-label="ล็อก">
                    <svg aria-hidden="true" viewBox="0 0 24 24">
                      <rect x="5" y="11" width="14" height="10" rx="2" />
                      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                    </svg>
                  </span>
                )}
              </span>
            );
          },
          moduleTag: (lessonIds) =>
            lessonIds.some((id) => lessons.get(id)?.freePreview) && (
              <span className="next-outline-free next-module-free">ดูฟรี</span>
            ),
          onLesson: (lessonId) => {
            const lesson = lessons.get(lessonId);
            if (!lesson) return;
            // Visitors sign up first; the free lesson opens after they return signed in.
            if (lesson.freePreview && !signedIn) {
              window.location.assign(`${loginHref}&mode=register`);
              return;
            }
            // Paid already, or the owner: a locked lesson must not ask them to buy.
            if (!lesson.freePreview && (shopOwner || paid)) {
              if (shopOwner) window.location.assign(studentViewHref);
              else if (!signedIn) window.location.assign(loginHref);
              return;
            }
            setDialog({ kind: lesson.freePreview ? 'preview' : 'locked', lesson });
          },
        }}
      />
      {dialog && (
        <OutlineDialog
          dialog={dialog}
          slug={course.slug}
          loginHref={loginHref}
          buyAction={buyAction}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

/** Only public endpoints are used; no paid lesson tree or content is requested. */
export function PublicCourseDetail({
  slug,
  signedIn = false,
  shopOwner = false,
}: {
  slug: string;
  signedIn?: boolean;
  shopOwner?: boolean;
}) {
  const [course, setCourse] = useState<PublicCourseSummary | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const [pageContent, setPageContent] = useState<CoursePageContent | null>(null);
  const [outline, setOutline] = useState<PublicOutline | null>(null);
  const [justPaid] = useState(
    () => typeof window !== 'undefined' && returnedFromPayment(window.location.search),
  );
  const [buyAgain, setBuyAgain] = useState(false);
  useEffect(() => {
    if (justPaid) rememberPaidCourse(slug);
  }, [justPaid, slug]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/public/courses', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('PUBLIC_CATALOG_UNAVAILABLE');
        return response.json() as Promise<{ courses: PublicCourseSummary[] }>;
      })
      .then(async (result) => {
        if (controller.signal.aborted) return;
        const found = findPublicCourse(result.courses, slug);
        setCourse(found);
        setPageContent(null);
        setOutline(null);
        if (found) {
          const encoded = encodeURIComponent(slug);
          const [page, outlineResponse] = await Promise.all([
            fetch(`/api/public/courses/${encoded}/page`, { signal: controller.signal }),
            // The outline is optional: a failure keeps the rest of the page usable.
            fetch(`/api/public/courses/${encoded}/outline`, { signal: controller.signal }).catch(
              () => null,
            ),
          ]);
          if (page.ok) {
            const data = (await page.json()) as { pageContent: CoursePageContent };
            if (!controller.signal.aborted) setPageContent(data.pageContent);
          } else if (page.status !== 404) throw new Error('PUBLIC_PAGE_UNAVAILABLE');
          if (outlineResponse?.ok) {
            const data = (await outlineResponse.json()) as { outline: PublicOutline };
            if (!controller.signal.aborted) setOutline(data.outline);
          }
        }
        if (!controller.signal.aborted) setStatus('ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error');
      });
    return () => controller.abort();
  }, [slug, reloadKey]);

  const loginHref = `/login?next=${encodeURIComponent(nextOverviewLocation(slug))}`;

  if (status === 'ready' && course) {
    return (
      <PublicCourseView
        course={course}
        outline={outline ?? emptyOutline}
        pageContent={pageContent ?? emptyCoursePageContent()}
        signedIn={signedIn}
        shopOwner={shopOwner}
        // Signed in, the server already said this account has no access: only a payment made just
        // now counts. Signed out, a payment made earlier in this browser counts too.
        paid={!buyAgain && (justPaid || (!signedIn && paidInThisBrowser(slug)))}
        onBuyAgain={() => setBuyAgain(true)}
      />
    );
  }

  return (
    <main className="next-discovery" id="main-content">
      <PublicHeader signedIn={signedIn} loginHref={loginHref} />
      <div className="next-discovery-inner">
        <a className="next-back-link" href="/courses">
          <span aria-hidden="true">←</span> คอร์สทั้งหมด
        </a>
        {status === 'loading' && <p role="status">กำลังโหลดรายละเอียดคอร์ส…</p>}
        {status === 'error' && (
          <section className="next-discovery-card" role="alert">
            <div className="next-discovery-card-body">
              <h1>ยังโหลดรายละเอียดคอร์สไม่ได้</h1>
              <p>ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง</p>
              <button
                className="next-discovery-login"
                onClick={() => {
                  setStatus('loading');
                  setReloadKey((current) => current + 1);
                }}
                type="button"
              >
                ลองอีกครั้ง
              </button>
            </div>
          </section>
        )}
        {status === 'ready' && !course && (
          <section className="next-discovery-card">
            <div className="next-discovery-card-body">
              <h1>ไม่พบคอร์สนี้</h1>
              <p>คอร์สนี้อาจยังไม่เปิดให้ดู หรือย้ายออกจากรายการสาธารณะแล้ว</p>
              <a href="/courses">ดูคอร์สทั้งหมด</a>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
