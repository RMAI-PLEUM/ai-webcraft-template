import type { CourseTree } from '@lms/contracts';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

import { BackArrowIcon } from './BackArrowIcon';
import { LessonContent } from './LessonContent';
import { LearnerHeader } from './LearnerHeader';
import { useLessonSession, type LessonSession } from './lesson-session';
import { shopFamily, type ShopFamily } from './shop-layout';
import {
  clampLessonSidebarWidth,
  lessonSidebarMaxWidth,
  LESSON_SIDEBAR_DEFAULT_WIDTH,
  LESSON_SIDEBAR_MIN_WIDTH,
} from './lesson-sidebar-resize';

export function ArrowIcon({ direction }: { direction: 'left' | 'right' }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d={direction === 'left' ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6'} />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg aria-hidden="true" className="check-icon" viewBox="0 0 24 24">
      <path d="m5 12 4 4L19 6" />
    </svg>
  );
}

interface LearningShellProps {
  course: CourseTree;
  initialLessonId?: string | null;
  onBack: () => void;
  onOpenStudio: (() => void) | null;
  previewMode?: boolean;
  onLessonChange?: (lessonId: string) => void;
  /** Design family, exposed as data-family so each family can restyle the classic classroom. */
  family?: ShopFamily;
  /** Extra blocks a family adds to the lesson (callouts, to-dos), rendered after the text. */
  renderExtras?: (session: LessonSession) => ReactNode;
  /** Shows a button that hides the contents sidebar on wide screens. */
  collapsible?: boolean;
  /** Replaces the "บทเรียน X / Y" line above the lesson title. */
  renderMeta?: (session: LessonSession) => ReactNode;
  /** Replaces the lesson text, for a family that lays the lesson out its own way. */
  renderContent?: (session: LessonSession) => ReactNode;
  /** Replaces the previous/next buttons under the lesson. */
  renderPager?: (session: LessonSession) => ReactNode;
}

/** The classic classroom: a contents sidebar beside the lesson. Notion and Handbook use it. */
export function LearningShell({
  course,
  initialLessonId = null,
  onBack,
  onOpenStudio,
  previewMode = false,
  onLessonChange,
  family = shopFamily(),
  renderExtras,
  collapsible = false,
  renderMeta,
  renderContent,
  renderPager,
}: LearningShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(
    () => !initialLessonId && window.matchMedia('(max-width: 767px)').matches,
  );
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  const [hasEnteredLesson, setHasEnteredLesson] = useState(
    () => Boolean(initialLessonId) || !window.matchMedia('(max-width: 767px)').matches,
  );
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>(() =>
    !initialLessonId && window.matchMedia('(max-width: 767px)').matches
      ? Object.fromEntries(course.modules.map((module) => [module.id, false]))
      : {},
  );
  const drawerRef = useRef<HTMLElement | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const dividerRef = useRef<HTMLDivElement | null>(null);
  const resizingRef = useRef<{ layoutLeft: number; pointerId: number } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(LESSON_SIDEBAR_DEFAULT_WIDTH);
  const menuScrollRef = useRef(0);
  const showingMenu = isMobile && drawerOpen;
  const session = useLessonSession({
    course,
    initialLessonId,
    previewMode,
    onLessonChange,
    entered: hasEnteredLesson,
    videoActive: !showingMenu,
  });
  const {
    lessons,
    lesson,
    activeIndex,
    activeLessonId,
    displayProgress,
    lessonProgress,
    progressMessage,
    completing,
    completeDisabled,
    loadError,
    retryLoad,
    resources,
    downloadMessage,
    downloadResource,
    saveCheckpoint,
    markLessonComplete,
    video,
  } = session;

  useEffect(() => {
    if (!showingMenu) return;
    window.scrollTo({ top: menuScrollRef.current, behavior: 'instant' });
    drawerRef.current?.focus({ preventScroll: true });
  }, [showingMenu]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    const update = () => {
      setIsMobile(media.matches);
      if (!media.matches) setHasEnteredLesson(true);
    };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const keepSidebarInViewport = () => {
      dividerRef.current?.setAttribute(
        'aria-valuemax',
        String(lessonSidebarMaxWidth(window.innerWidth)),
      );
      setSidebarWidth((current) => clampLessonSidebarWidth(current, window.innerWidth));
    };
    window.addEventListener('resize', keepSidebarInViewport);
    return () => window.removeEventListener('resize', keepSidebarInViewport);
  }, []);

  if (!lesson) {
    return (
      <main className="empty-state">
        <p className="eyebrow">Course unavailable</p>
        <h1>This course has no published lessons yet.</h1>
        <p>Return later after the course team publishes the first lesson.</p>
        <button className="secondary-button" onClick={onBack}>
          กลับไปที่คอร์ส
        </button>
      </main>
    );
  }

  function selectLesson(id: string) {
    if (showingMenu) menuScrollRef.current = window.scrollY;
    setHasEnteredLesson(true);
    const module = course.modules.find((item) => item.lessons.some((item) => item.id === id));
    if (module) setExpandedModules((current) => ({ ...current, [module.id]: true }));
    setDrawerOpen(false);
    session.selectLesson(id);
  }

  function resizeSidebar(width: number, commit: boolean) {
    const next = clampLessonSidebarWidth(width, window.innerWidth);
    layoutRef.current?.style.setProperty('--next-sidebar-width', `${next}px`);
    dividerRef.current?.setAttribute('aria-valuenow', String(next));
    if (commit) setSidebarWidth(next);
  }

  function beginSidebarResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !layoutRef.current) return;
    event.preventDefault();
    resizingRef.current = {
      layoutLeft: layoutRef.current.getBoundingClientRect().left,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.dataset.dragging = 'true';
  }

  function moveSidebarDivider(event: PointerEvent<HTMLDivElement>) {
    const resizing = resizingRef.current;
    if (!resizing || resizing.pointerId !== event.pointerId) return;
    resizeSidebar(event.clientX - resizing.layoutLeft, false);
  }

  function endSidebarResize(event: PointerEvent<HTMLDivElement>) {
    const resizing = resizingRef.current;
    if (!resizing || resizing.pointerId !== event.pointerId) return;
    resizeSidebar(event.clientX - resizing.layoutLeft, true);
    resizingRef.current = null;
    event.currentTarget.dataset.dragging = 'false';
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function resizeSidebarWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const current = Number(dividerRef.current?.getAttribute('aria-valuenow')) || sidebarWidth;
    const next =
      event.key === 'ArrowLeft'
        ? current - 24
        : event.key === 'ArrowRight'
          ? current + 24
          : event.key === 'Home'
            ? LESSON_SIDEBAR_MIN_WIDTH
            : event.key === 'End'
              ? lessonSidebarMaxWidth(window.innerWidth)
              : null;
    if (next === null) return;
    event.preventDefault();
    resizeSidebar(next, true);
  }

  function openMenu() {
    void saveCheckpoint(false, true);
    setDrawerOpen(true);
  }

  function returnToLesson() {
    setHasEnteredLesson(true);
    menuScrollRef.current = window.scrollY;
    setDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'instant' });
    window.requestAnimationFrame(() =>
      document.getElementById('lesson-content')?.focus({ preventScroll: true }),
    );
  }

  return (
    <div
      className={`learning-app${showingMenu ? ' is-course-menu' : ''}`}
      data-family={family}
      data-preview={previewMode ? 'true' : undefined}
    >
      <a className="skip-link" href={showingMenu ? '#course-contents' : '#lesson-content'}>
        {showingMenu ? 'ไปที่สารบัญคอร์ส' : 'ไปที่บทเรียน'}
      </a>
      <LearnerHeader
        suppressDashboard={previewMode}
        backLabel={isMobile && !showingMenu ? 'กลับสารบัญคอร์ส' : 'กลับหน้าคอร์ส'}
        onBack={() => {
          if (isMobile && !showingMenu) {
            openMenu();
            return;
          }
          void saveCheckpoint(false, true);
          onBack();
        }}
      />
      <div
        className={`course-layout${collapsible && collapsed && !isMobile ? ' is-collapsed' : ''}`}
        ref={layoutRef}
        style={{ '--next-sidebar-width': `${sidebarWidth}px` } as CSSProperties}
      >
        <aside
          id="course-contents"
          ref={drawerRef}
          tabIndex={-1}
          className={`course-sidebar ${drawerOpen ? 'is-open' : ''}`}
          aria-label="สารบัญคอร์ส"
          aria-hidden={isMobile && !showingMenu}
          inert={isMobile && !showingMenu}
        >
          <div className="contents-toolbar">
            <button
              className="text-button"
              onClick={() => {
                void saveCheckpoint(false, true);
                onBack();
              }}
            >
              <BackArrowIcon /> ภาพรวมคอร์ส
            </button>
            {hasEnteredLesson && (
              <button className="drawer-close text-button" onClick={returnToLesson}>
                กลับบทเรียน
              </button>
            )}
          </div>
          <div className="course-heading">
            <h2>{course.title}</h2>
            <p>{course.subtitle}</p>
            {displayProgress && (
              <div className="sidebar-progress" aria-label={`${displayProgress.percent}% complete`}>
                <span>
                  {displayProgress.completedRequiredLessons}/{displayProgress.requiredLessons}{' '}
                  บทเรียนหลัก
                </span>
                <strong>{displayProgress.percent}%</strong>
                <div
                  role="progressbar"
                  aria-label="ความคืบหน้าคอร์ส"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={displayProgress.percent}
                >
                  <i style={{ width: `${displayProgress.percent}%` }} />
                </div>
              </div>
            )}
          </div>
          <nav className="module-list">
            {course.modules.map((module) => {
              const expanded =
                expandedModules[module.id] ?? module.lessons.some((item) => item.id === lesson.id);
              return (
                <section key={module.id}>
                  <h3>
                    <button
                      className="module-toggle"
                      aria-expanded={expanded}
                      aria-controls={`module-lessons-${module.id}`}
                      onClick={() =>
                        setExpandedModules((current) => ({ ...current, [module.id]: !expanded }))
                      }
                    >
                      <span>{module.title}</span>
                      <svg
                        className="module-chevron"
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        width="18"
                        height="18"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                  </h3>
                  <div
                    className="module-lesson-panel"
                    id={`module-lessons-${module.id}`}
                    aria-hidden={!expanded}
                    inert={!expanded}
                  >
                    <div className="module-lesson-panel-inner">
                      {module.lessons.map((item) => {
                        const status = displayProgress?.lessons.find(
                          (progress) => progress.lessonId === item.id,
                        )?.status;
                        return (
                          <button
                            aria-current={item.id === lesson.id ? 'page' : undefined}
                            className={
                              item.id === lesson.id ? 'lesson-link is-active' : 'lesson-link'
                            }
                            key={item.id}
                            onClick={() => selectLesson(item.id)}
                          >
                            <span
                              className="lesson-index next-lesson-status-circle"
                              aria-label={status === 'COMPLETED' ? 'เรียนจบแล้ว' : undefined}
                            >
                              {status === 'COMPLETED' ? <CheckIcon /> : null}
                            </span>
                            <span>
                              <small className="next-lesson-number">
                                {String(lessons.indexOf(item) + 1).padStart(2, '0')}
                              </small>
                              {item.title}
                            </span>
                            {!item.requiredForCompletion && <small>เสริม</small>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>
              );
            })}
          </nav>
          {onOpenStudio && (
            <button className="studio-link" onClick={onOpenStudio}>
              จัดการคอร์ส
            </button>
          )}
          <button
            className="studio-link secondary"
            onClick={() => {
              void saveCheckpoint(false, true);
              onBack();
            }}
          >
            กลับไปที่คอร์ส
          </button>
        </aside>

        <div
          aria-controls="course-contents"
          aria-label="ปรับความกว้างสารบัญ"
          aria-orientation="vertical"
          aria-valuemax={lessonSidebarMaxWidth(window.innerWidth)}
          aria-valuemin={LESSON_SIDEBAR_MIN_WIDTH}
          aria-valuenow={sidebarWidth}
          className="next-sidebar-divider"
          data-dragging="false"
          onKeyDown={resizeSidebarWithKeyboard}
          onPointerCancel={endSidebarResize}
          onPointerDown={beginSidebarResize}
          onPointerMove={moveSidebarDivider}
          onPointerUp={endSidebarResize}
          ref={dividerRef}
          role="separator"
          tabIndex={0}
        >
          <span className="next-sidebar-divider-line" aria-hidden="true" />
          <span className="next-sidebar-divider-handle" aria-hidden="true">
            <svg viewBox="0 0 16 24" fill="none">
              <path d="M5 6v12M11 6v12" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </span>
        </div>

        <main
          className="lesson-main"
          id="lesson-content"
          tabIndex={-1}
          hidden={showingMenu}
          inert={showingMenu}
        >
          {previewMode && (
            <div className="preview-banner" role="note">
              <strong>ตัวอย่างสำหรับผู้ดูแล</strong>
              <span>แสดงบทเรียนที่บันทึกในระบบ ไม่บันทึกความคืบหน้าของผู้เรียน</span>
              {onOpenStudio && (
                <button className="secondary-button" onClick={onOpenStudio}>
                  จัดการคอร์ส
                </button>
              )}
            </div>
          )}
          {loadError && (
            <div className="catalog-error" role="alert">
              <p>โหลดความคืบหน้าหรือเอกสารไม่สำเร็จ ข้อมูลอาจยังไม่ครบ</p>
              <button className="secondary-button" onClick={retryLoad}>
                ลองโหลดอีกครั้ง
              </button>
            </div>
          )}
          {displayProgress?.historicalCompletion && (
            <div className="historical-completion" role="status">
              <strong>เคยเรียนครบคอร์สแล้ว</strong>
              <span>
                {' '}
                {new Date(displayProgress.historicalCompletion.completedAt).toLocaleDateString()}
              </span>
              {displayProgress.newRequiredLessons > 0 && (
                <small>มีบทเรียนใหม่ {displayProgress.newRequiredLessons} บท</small>
              )}
            </div>
          )}
          <article className="lesson-body">
            <div className="next-lesson-topline">
              <div>
                <div className="lesson-meta">
                  {renderMeta ? (
                    renderMeta(session)
                  ) : (
                    <>
                      บทเรียน {activeIndex + 1} / {lessons.length}
                    </>
                  )}
                  {!lesson.requiredForCompletion && <span>บทเรียนเสริม</span>}
                </div>
                <h1>{lesson.title}</h1>
              </div>
              <div className="next-lesson-actions">
                {collapsible && !isMobile && (
                  <button
                    className="next-collapse-button"
                    type="button"
                    aria-pressed={collapsed}
                    aria-controls="course-contents"
                    onClick={() => setCollapsed((value) => !value)}
                  >
                    {collapsed ? 'แสดงสารบัญ' : 'ซ่อนสารบัญ'}
                  </button>
                )}
                <button
                  className="next-lessons-button"
                  type="button"
                  onClick={openMenu}
                  aria-controls="course-contents"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24">
                    <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                  </svg>
                  บทเรียน
                </button>
                <button
                  className={`next-completion-button${lessonProgress?.status === 'COMPLETED' ? ' is-complete' : ''}`}
                  type="button"
                  disabled={completeDisabled}
                  onClick={() => void markLessonComplete(false)}
                  aria-label={
                    lessonProgress?.status === 'COMPLETED'
                      ? 'เรียนจบแล้ว'
                      : 'ทำเครื่องหมายว่าเรียนจบ'
                  }
                >
                  <CheckIcon />
                  {completing
                    ? 'กำลังบันทึก…'
                    : lessonProgress?.status === 'COMPLETED'
                      ? 'เรียนจบแล้ว'
                      : 'เรียนจบ'}
                </button>
              </div>
            </div>
            <p className="lesson-summary">{lesson.summary}</p>
            {video}
            <nav className="mobile-lesson-navigation" aria-label="Menu และบทถัดไป">
              <button onClick={openMenu} aria-controls="course-contents">
                <ArrowIcon direction="left" />
                Menu
              </button>
              <button
                disabled={activeIndex === lessons.length - 1}
                onClick={() => selectLesson(lessons[activeIndex + 1]!.id)}
              >
                Next
                <ArrowIcon direction="right" />
              </button>
            </nav>
            <p className="progress-sync-message" aria-live="polite">
              {progressMessage}
            </p>
            {renderContent ? (
              renderContent(session)
            ) : (
              <LessonContent
                blocks={lesson.content}
                lessonTitle={lesson.title}
                courseSlug={course.slug}
                lessonId={activeLessonId}
                previewMode={previewMode}
              />
            )}
            {renderExtras?.(session)}
            {resources.length > 0 && (
              <section className="protected-resources" aria-labelledby="protected-resources-title">
                <h2 id="protected-resources-title">เอกสารประกอบคอร์ส</h2>
                <div>
                  {resources.map((resource) => (
                    <button key={resource.mediaId} onClick={() => void downloadResource(resource)}>
                      <span>กดเพื่อโหลด {resource.displayName}</span>
                    </button>
                  ))}
                </div>
                <p aria-live="polite">{downloadMessage}</p>
              </section>
            )}
          </article>
          {renderPager ? (
            renderPager(session)
          ) : (
            <nav className="lesson-pagination" aria-label="เปลี่ยนบทเรียน">
              <button
                disabled={activeIndex === 0}
                onClick={() => selectLesson(lessons[activeIndex - 1]!.id)}
              >
                <ArrowIcon direction="left" />
                <span>
                  <small>บทก่อนหน้า</small>
                  {lessons[activeIndex - 1]?.title ?? 'บทแรก'}
                </span>
              </button>
              <button
                disabled={activeIndex === lessons.length - 1}
                onClick={() => selectLesson(lessons[activeIndex + 1]!.id)}
              >
                <span>
                  <small>บทถัดไป</small>
                  {lessons[activeIndex + 1]?.title ?? 'จบคอร์ส'}
                </span>
                <ArrowIcon direction="right" />
              </button>
            </nav>
          )}
        </main>
      </div>
    </div>
  );
}
