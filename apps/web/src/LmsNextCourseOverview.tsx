import type { CourseProgressSummary, CourseTree } from '@lms/contracts';
import { shop } from '@lms/shop';
import { useEffect, useId, useState, type ReactNode } from 'react';

import { BackArrowIcon } from './BackArrowIcon';
import { LearnerHeader } from './LearnerHeader';
import type { CoursePageContent } from './course-page-content';
import { CheckoutNotice } from './CourseEnroll';
import { readCheckoutStatus } from './public-catalog';

/** Only what the overview renders; a full CourseTree satisfies it. */
export type OverviewCourse = Pick<
  CourseTree,
  'slug' | 'title' | 'subtitle' | 'description' | 'thumbnailMediaId'
> & {
  modules: Array<{ id: string; title: string; lessons: Array<{ id: string; title: string }> }>;
};

/**
 * Same class page for visitors and members who have not bought the course. Students who own
 * the course never pass this, so their page is unchanged.
 */
export interface OverviewPublicView {
  header: ReactNode;
  coverUrl: string | null;
  badge: string;
  facts: string[];
  price: ReactNode;
  actions: ReactNode;
  lessonTag: (lessonId: string) => ReactNode;
  moduleTag?: (lessonIds: string[]) => ReactNode;
  onLesson: (lessonId: string) => void;
  /** A tall sales poster (`courses.<slug>.longPoster`), shown whole under the description. */
  longPoster?: string | null;
  /** Who teaches, shown before the questions. */
  instructor?: ReactNode;
}

interface Props {
  course: OverviewCourse;
  progress: CourseProgressSummary | null;
  pageContent?: CoursePageContent;
  coverImage?: string | null;
  previewMode?: boolean;
  publicView?: OverviewPublicView;
  onBack: () => void;
  onStart: (lessonId: string | null) => void;
}

function CourseIcon({ kind }: { kind: 'folder' | 'book' | 'check' | 'spark' }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
      {kind === 'folder' && <path d="M3.5 6.5h6l2 2h9v9.2a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6.5Z" />}
      {kind === 'book' && (
        <>
          <path d="M12 6.5c-2-1.5-4.6-2-8-1.5v13c3.4-.5 6 .1 8 1.5 2-1.4 4.6-2 8-1.5V5c-3.4-.5-6 .1-8 1.5Z" />
          <path d="M12 6.5v13" />
        </>
      )}
      {kind === 'check' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12 2.5 2.5L16 9" />
        </>
      )}
      {kind === 'spark' && (
        <path d="m12 2 1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9L12 2Zm7 14 .6 1.4L21 18l-1.4.6L19 20l-.6-1.4L17 18l1.4-.6L19 16Z" />
      )}
    </svg>
  );
}

function CourseFAQ({ question, answer }: { question: string; answer: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="next-course-faq-item" data-expanded={open}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{question}</span>
        <span className="next-course-faq-chevron" aria-hidden="true">
          ⌄
        </span>
      </button>
      <div className="next-course-faq-panel" id={panelId} aria-hidden={!open} inert={!open}>
        <div>
          <p>{answer}</p>
        </div>
      </div>
    </div>
  );
}

function CourseModule({
  module,
  moduleIndex,
  completed,
  onStart,
  publicView,
}: {
  module: OverviewCourse['modules'][number];
  moduleIndex: number;
  completed: Set<string>;
  onStart: Props['onStart'];
  publicView?: OverviewPublicView | undefined;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const displayTitle = module.title.replace(/^บทที่\s+\d+\s*[·:]\s*/, '');

  return (
    <section className="next-module" data-expanded={open}>
      <button
        className="next-module-toggle"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="next-module-folder" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none">
            <path d="M3.5 6.5h6l2 2h9v9.2a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6.5Z" />
          </svg>
        </span>
        <span className="next-module-title">
          {moduleIndex + 1} <strong>{displayTitle}</strong>
        </span>
        <span className="next-module-count">{module.lessons.length} บทเรียน</span>
        {publicView?.moduleTag?.(module.lessons.map((lesson) => lesson.id))}
        <span className="next-chevron" aria-hidden="true">
          ⌄
        </span>
      </button>
      <div id={panelId} className="next-module-panel" aria-hidden={!open} inert={!open}>
        <div className="next-module-panel-inner">
          <ol>
            {module.lessons.map((lesson, lessonIndex) => (
              <li key={lesson.id}>
                <button
                  type="button"
                  onClick={() => (publicView ? publicView.onLesson(lesson.id) : onStart(lesson.id))}
                >
                  <span
                    className={`next-overview-lesson-circle${completed.has(lesson.id) ? ' is-complete' : ''}`}
                    aria-hidden="true"
                  >
                    {completed.has(lesson.id) ? '✓' : ''}
                  </span>
                  <span className="next-overview-lesson-name">
                    <small>
                      {moduleIndex + 1}.{lessonIndex + 1}
                    </small>
                    {lesson.title}
                  </span>
                  <span className="next-lesson-status">
                    {publicView
                      ? publicView.lessonTag(lesson.id)
                      : completed.has(lesson.id)
                        ? 'เรียนแล้ว'
                        : 'เปิดบทเรียน'}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

export function LmsNextCourseOverview({
  course,
  progress,
  pageContent: providedPageContent,
  coverImage,
  previewMode = false,
  publicView,
  onBack,
  onStart,
}: Props) {
  const [loadedPage, setLoadedPage] = useState<{
    slug: string;
    content: CoursePageContent;
  }>();
  const [pageError, setPageError] = useState('');
  const [pageRetry, setPageRetry] = useState(0);
  const pageContent =
    providedPageContent ?? (loadedPage?.slug === course.slug ? loadedPage.content : undefined);
  useEffect(() => {
    if (providedPageContent) return;
    const controller = new AbortController();
    void fetch(`/api/learning/courses/${encodeURIComponent(course.slug)}/page`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 404) return;
        if (!response.ok) throw new Error('ยังโหลดรายละเอียดเพิ่มเติมไม่ได้');
        const body = (await response.json()) as { pageContent: CoursePageContent };
        if (!controller.signal.aborted) {
          setLoadedPage({ slug: course.slug, content: body.pageContent });
          setPageError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPageError('ยังโหลดรายละเอียดเพิ่มเติมไม่ได้');
      });
    return () => controller.abort();
  }, [course.slug, providedPageContent, pageRetry]);
  const [failedCover, setFailedCover] = useState(false);
  const [checkoutStatus] = useState(() =>
    previewMode || typeof window === 'undefined'
      ? null
      : readCheckoutStatus(window.location.search),
  );
  const firstLesson = course.modules.flatMap((module) => module.lessons)[0] ?? null;
  const continueLessonId = progress?.continueLessonId ?? firstLesson?.id ?? null;
  const lessonCount = course.modules.reduce((sum, module) => sum + module.lessons.length, 0);
  const completed = new Set(
    progress?.lessons
      .filter((lesson) => lesson.status === 'COMPLETED')
      .map((lesson) => lesson.lessonId) ?? [],
  );

  return (
    <main className="next-overview" id="main-content">
      <a className="skip-link" href="#next-course-title">
        ไปที่รายละเอียดคอร์ส
      </a>
      {publicView ? (
        publicView.header
      ) : (
        <LearnerHeader showClassroomTabs suppressDashboard={previewMode} />
      )}
      <div className="next-overview-inner">
        <CheckoutNotice status={checkoutStatus} />
        {pageError && (
          <p role="alert">
            {pageError}{' '}
            <button onClick={() => setPageRetry((value) => value + 1)}>ลองอีกครั้ง</button>
          </p>
        )}
        <button className="next-back-link" onClick={onBack}>
          <BackArrowIcon /> {publicView ? 'คอร์สทั้งหมด' : 'คอร์สของฉัน'}
        </button>
        <section className="next-overview-hero" aria-labelledby="next-course-title">
          <div className="next-overview-cover">
            {(publicView ? publicView.coverUrl : coverImage || course.thumbnailMediaId) &&
            !failedCover ? (
              <img
                src={
                  publicView?.coverUrl ||
                  coverImage ||
                  `/api/learning/courses/${encodeURIComponent(course.slug)}/thumbnail`
                }
                alt=""
                onError={() => setFailedCover(true)}
              />
            ) : (
              <div className="next-overview-cover-fallback" aria-hidden="true">
                <span>{shop.shortName}</span>
                <strong>{course.title}</strong>
              </div>
            )}
          </div>
          <div className="next-overview-summary">
            <span className="next-badge">{publicView ? publicView.badge : 'คอร์สของคุณ'}</span>
            <h1 id="next-course-title">{course.title}</h1>
            {course.subtitle && <p className="next-subtitle">{course.subtitle}</p>}
            <div className="next-course-facts" aria-label="ข้อมูลคอร์ส">
              <span>
                <CourseIcon kind="folder" />
                {course.modules.length} หมวด
              </span>
              <span>
                <CourseIcon kind="book" />
                {lessonCount} บทเรียน
              </span>
              {publicView ? (
                publicView.facts.map((fact) => (
                  <span key={fact}>
                    <CourseIcon kind="check" />
                    {fact}
                  </span>
                ))
              ) : (
                <span>
                  <CourseIcon kind="check" />
                  {completed.size} บทเรียนที่เรียนแล้ว
                </span>
              )}
            </div>
            {publicView?.price}
            {progress && (
              <div className="next-overview-progress">
                <div>
                  <span>
                    เรียนไปแล้ว {progress.completedRequiredLessons}/{progress.requiredLessons}{' '}
                    บทเรียนหลัก
                  </span>
                  <strong>{progress.percent}%</strong>
                </div>
                <div
                  className="next-progress-track"
                  role="progressbar"
                  aria-label="ความคืบหน้าคอร์ส"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress.percent}
                >
                  <span style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }} />
                </div>
              </div>
            )}
            {publicView ? (
              publicView.actions
            ) : (
              <button
                className="next-primary-action"
                disabled={!continueLessonId}
                onClick={() => onStart(continueLessonId)}
              >
                {progress?.lastViewedAt ? 'เรียนต่อจากครั้งล่าสุด' : 'เริ่มเรียน'}
                <span aria-hidden="true">→</span>
              </button>
            )}
          </div>
        </section>
        {course.description && (
          <section className="next-about" aria-labelledby="next-about-title">
            <h2 id="next-about-title">เกี่ยวกับคอร์ส</h2>
            <p>{course.description}</p>
          </section>
        )}
        {publicView?.longPoster && (
          <figure className="next-long-poster">
            <img
              src={publicView.longPoster}
              alt={`รายละเอียดคอร์ส ${course.title}`}
              loading="lazy"
            />
          </figure>
        )}
        {pageContent && pageContent.benefits.length > 0 && (
          <section className="next-course-benefits" aria-labelledby="next-benefits-title">
            <h2 id="next-benefits-title">ได้อะไรบ้าง</h2>
            <div className="next-course-benefit-grid">
              {pageContent.benefits.map((item) => (
                <article key={item.id}>
                  <span className="next-course-benefit-icon">
                    <CourseIcon kind="spark" />
                  </span>
                  <div>
                    <h3>{item.title}</h3>
                    {item.description && <p>{item.description}</p>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
        {pageContent && (pageContent.audience.length > 0 || pageContent.notFor.length > 0) && (
          <section className="next-course-audience" aria-label="คอร์สนี้เหมาะกับใคร">
            {pageContent.audience.length > 0 && (
              <div>
                <h2>เหมาะกับใคร</h2>
                <ul>
                  {pageContent.audience.map((item, index) => (
                    <li key={`${index}-${item}`}>
                      <span aria-hidden="true">✓</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {pageContent.notFor.length > 0 && (
              <div>
                <h2>ไม่เหมาะกับใคร</h2>
                <ul>
                  {pageContent.notFor.map((item, index) => (
                    <li key={`${index}-${item}`}>
                      <span aria-hidden="true">×</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
        <section
          className="next-curriculum"
          id="next-curriculum"
          aria-labelledby="next-curriculum-title"
        >
          <div className="next-section-heading">
            <h2 id="next-curriculum-title">เนื้อหาคอร์ส</h2>
            <span>{course.modules.length} หมวด</span>
          </div>
          {course.modules.map((module, moduleIndex) => (
            <CourseModule
              key={module.id}
              module={module}
              moduleIndex={moduleIndex}
              completed={completed}
              onStart={onStart}
              publicView={publicView}
            />
          ))}
        </section>
        {publicView?.instructor}
        {pageContent && pageContent.faq.length > 0 && (
          <section className="next-course-faq" aria-labelledby="next-course-faq-title">
            <h2 id="next-course-faq-title">คำถามที่พบบ่อย</h2>
            <div>
              {pageContent.faq.map((item) => (
                <CourseFAQ key={item.id} question={item.question} answer={item.answer} />
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
