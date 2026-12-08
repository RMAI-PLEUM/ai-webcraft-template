import type {
  CourseLesson,
  CourseTree,
  LearningCourseSummary,
  LessonProgressStatus,
} from '@lms/contracts';
import { shop } from '@lms/shop';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { courseExtras, formatMinutes, lessonMinutes } from '../course-art';
import { LearningShell } from '../LearningShell';
import { useLessonSession, type LessonSession } from '../lesson-session';
import { SaveButton } from '../site-pages';
import { SampleLabel, SiteFrame } from '../SiteFrame';
import { allCourses, featuredCourse } from '../use-catalog';
import {
  courseFacts,
  CourseExtrasSections,
  courseHref,
  CourseImage,
  courseStatus,
  inApp,
  lessonHref,
  lessonItems,
  lessonStatusOf,
  ProgressBar,
  startLabel,
  type ClassroomProps,
  type CoursePageProps,
  type FamilyKit,
  type HomeProps,
  type LessonItem,
  useCourseArt,
} from './kit';
import {
  CompleteButton,
  EmptyClassroom,
  LessonNotices,
  LessonPager,
  LessonStage,
  LessonText,
} from './lesson-parts';

/*
 * C: เอกสาร (Notion-like). A workspace page: cover banner, a big page icon, a title, then a
 * database of courses shown as a gallery (C1), a table with a board switch (C2), a
 * kanban of lessons by progress (C3) or one long doc with a tracking contents list (C4).
 */

const STATUS_COLUMNS: Array<[LessonProgressStatus, string]> = [
  ['NOT_STARTED', 'ยังไม่เริ่ม'],
  ['IN_PROGRESS', 'กำลังเรียน'],
  ['COMPLETED', 'เรียนจบ'],
];

function statusLabel(status: LessonProgressStatus | undefined): string {
  return STATUS_COLUMNS.find(([key]) => key === (status ?? 'NOT_STARTED'))![1];
}

function courseState(course: LearningCourseSummary): LessonProgressStatus | 'LOCKED' {
  if (!course.access.allowed) return 'LOCKED';
  if (course.progress?.currentRevisionCompleted) return 'COMPLETED';
  return (course.progress?.percent ?? 0) > 0 ? 'IN_PROGRESS' : 'NOT_STARTED';
}

function StateTag({ state }: { state: LessonProgressStatus | 'LOCKED' }) {
  const label = state === 'LOCKED' ? 'ยังไม่ได้ลงทะเบียน' : statusLabel(state);
  return <span className={`doc-tag is-${state.toLowerCase()}`}>{label}</span>;
}

/** The page icon: a drawn page glyph, never an emoji image. */
function PageIcon() {
  return (
    <span className="doc-page-icon" aria-hidden="true">
      <svg viewBox="0 0 48 48" width="72" height="72">
        <rect
          x="9"
          y="5"
          width="30"
          height="38"
          rx="4"
          fill="var(--shop-surface)"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <path
          d="M16 16h16M16 23h16M16 30h10"
          stroke="var(--shop-accent)"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

function BulbIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    >
      <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3Z" />
    </svg>
  );
}

/**
 * The cover strip. Course art has a face and often a designed title, so it is never cropped
 * to the strip: the whole 3:2 picture sits in the middle on a blurred, dimmed copy of itself.
 */
function DocBanner({ course }: { course: LearningCourseSummary | CourseTree }) {
  const art = useCourseArt(course, 'landscape');
  return (
    <div className="doc-banner">
      {art && <img className="doc-banner-backdrop" src={art.url} alt="" aria-hidden="true" />}
      <CourseImage course={course} shape="landscape" className="doc-banner-art" eager />
    </div>
  );
}

function PageHead({
  banner,
  title,
  description,
  crumbs,
}: {
  banner: LearningCourseSummary | CourseTree | null;
  title: string;
  description: string;
  crumbs?: ReactNode;
}) {
  return (
    <header className={`doc-head${banner ? ' has-banner' : ''}`}>
      {crumbs && <div className="doc-head-inner doc-crumbs-bar">{crumbs}</div>}
      {banner && <DocBanner course={banner} />}
      <div className="doc-head-inner">
        <PageIcon />
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </header>
  );
}

function OpenCourse({
  course,
  onOpen,
  className,
  children,
}: {
  course: LearningCourseSummary;
  onOpen: HomeProps['onOpen'];
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={courseHref(course)}
      onClick={inApp(onOpen ? () => onOpen(course) : undefined)}
    >
      {children}
    </a>
  );
}

function lessonCount(course: LearningCourseSummary, trees: HomeProps['trees']): string {
  const tree = trees[course.slug];
  return tree ? `${tree.course.modules.flatMap((m) => m.lessons).length} บท` : '—';
}

/* ---------- database views ---------- */

function GalleryView({
  courses,
  trees,
  onOpen,
}: {
  courses: LearningCourseSummary[];
  trees: HomeProps['trees'];
  onOpen: HomeProps['onOpen'];
}) {
  return (
    <ul className="doc-gallery">
      {courses.map((course) => (
        <li key={course.id}>
          <OpenCourse course={course} onOpen={onOpen} className="doc-card">
            <CourseImage course={course} shape="landscape" />
            <span className="doc-card-body">
              <strong>{course.title}</strong>
              <span className="doc-props">
                <span>{courseExtras(course.slug).category ?? 'คอร์ส'}</span>
                <span>{lessonCount(course, trees)}</span>
                <StateTag state={courseState(course)} />
              </span>
              {course.access.allowed && <ProgressBar percent={course.progress?.percent ?? 0} />}
            </span>
          </OpenCourse>
        </li>
      ))}
    </ul>
  );
}

function TableView({
  courses,
  trees,
  onOpen,
}: {
  courses: LearningCourseSummary[];
  trees: HomeProps['trees'];
  onOpen: HomeProps['onOpen'];
}) {
  return (
    <div className="doc-table-wrap">
      <table className="doc-table">
        <thead>
          <tr>
            <th scope="col">ชื่อคอร์ส</th>
            <th scope="col">หมวด</th>
            <th scope="col">ระดับ</th>
            <th scope="col">สถานะ</th>
            <th scope="col">ความคืบหน้า</th>
            <th scope="col">บทเรียน</th>
          </tr>
        </thead>
        <tbody>
          {courses.map((course) => {
            const extras = courseExtras(course.slug);
            return (
              <tr key={course.id}>
                <th scope="row">
                  <OpenCourse course={course} onOpen={onOpen} className="doc-row-link">
                    <span className="doc-row-icon" aria-hidden="true">
                      ▤
                    </span>
                    {course.title}
                  </OpenCourse>
                </th>
                <td>{extras.category ?? '—'}</td>
                <td>{extras.level ?? '—'}</td>
                <td>
                  <StateTag state={courseState(course)} />
                </td>
                <td>
                  {course.access.allowed ? (
                    <span className="doc-percent">
                      <ProgressBar percent={course.progress?.percent ?? 0} />
                      {course.progress?.percent ?? 0}%
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td>{lessonCount(course, trees)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CourseBoard({
  courses,
  onOpen,
}: {
  courses: LearningCourseSummary[];
  onOpen: HomeProps['onOpen'];
}) {
  const columns: Array<[LessonProgressStatus | 'LOCKED', string]> = [
    ...STATUS_COLUMNS,
    ['LOCKED', 'ยังไม่ได้ลงทะเบียน'],
  ];
  return (
    <div className="doc-board">
      {columns.map(([state, label]) => {
        const items = courses.filter((course) => courseState(course) === state);
        return (
          <section key={state} className="doc-column">
            <h3>
              <StateTag state={state} /> <small>{items.length}</small>
            </h3>
            {items.map((course) => (
              <OpenCourse
                key={course.id}
                course={course}
                onOpen={onOpen}
                className="doc-board-card"
              >
                <strong>{course.title}</strong>
                <small>{courseStatus(course)}</small>
              </OpenCourse>
            ))}
            {!items.length && <p className="doc-column-empty">ไม่มีรายการ · {label}</p>}
          </section>
        );
      })}
    </div>
  );
}

function LessonBoard({
  items,
  onOpenLesson,
}: {
  items: LessonItem[];
  onOpenLesson: HomeProps['onOpenLesson'];
}) {
  return (
    <div className="doc-board">
      {STATUS_COLUMNS.map(([state, label]) => {
        const cards = items.filter((item) => (item.status ?? 'NOT_STARTED') === state);
        return (
          <section key={state} className="doc-column">
            <h3>
              <StateTag state={state} /> <small>{cards.length}</small>
            </h3>
            {cards.map((item) => (
              <a
                key={`${item.course.slug}-${item.lesson.id}`}
                className="doc-board-card"
                href={lessonHref(item.course, item.lesson.id)}
                onClick={inApp(
                  onOpenLesson ? () => onOpenLesson(item.course, item.lesson.id) : undefined,
                )}
              >
                <strong>{item.lesson.title}</strong>
                <small>
                  {item.course.title} · บทที่ {item.number} · {formatMinutes(item.minutes)}
                </small>
              </a>
            ))}
            {!cards.length && <p className="doc-column-empty">ไม่มีบทที่{label}</p>}
          </section>
        );
      })}
    </div>
  );
}

/** Highlights the contents entry of the section in view. */
function useScrollSpy(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(ids[0] ?? null);
  const key = ids.join('|');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: '-80px 0px -60% 0px' },
    );
    for (const id of key.split('|')) {
      const element = id && document.getElementById(id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [key]);
  return active;
}

function OnThisPage({
  entries,
}: {
  entries: Array<{ id: string; label: string; depth?: number }>;
}) {
  const active = useScrollSpy(entries.map((entry) => entry.id));
  if (!entries.length) return null;
  return (
    <nav className="doc-toc" aria-label="ในหน้านี้">
      <h2>ในหน้านี้</h2>
      <ol>
        {entries.map((entry) => (
          <li key={entry.id} data-depth={entry.depth ?? 0}>
            <a href={`#${entry.id}`} aria-current={active === entry.id ? 'location' : undefined}>
              {entry.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function DocHome({ catalog, trees, onOpen, onOpenLesson }: HomeProps) {
  const courses = allCourses(catalog);
  const items = lessonItems(catalog, trees);
  const entries = courses.map((course) => ({
    id: `doc-course-${course.slug}`,
    label: course.title,
  }));
  return (
    <div className="doc-single">
      <article className="doc-page">
        <PageHead
          banner={null}
          title={`${shop.shopName}: คู่มือเรียน`}
          description={shop.tagline}
        />
        <p className="doc-callout">
          <BulbIcon />
          <span>
            <b>เคล็ดลับ</b> เปิดบทเรียนจากหัวข้อด้านล่างได้เลย ความคืบหน้าบันทึกให้อัตโนมัติ
          </span>
        </p>
        {courses.map((course) => {
          const lessons = items.filter((item) => item.course.slug === course.slug);
          return (
            <section key={course.id} id={`doc-course-${course.slug}`} className="doc-section">
              <h2>{course.title}</h2>
              <p className="doc-props">
                <StateTag state={courseState(course)} />
                <span>{courseExtras(course.slug).category ?? 'คอร์ส'}</span>
                {course.access.allowed && <span>เรียนแล้ว {course.progress?.percent ?? 0}%</span>}
              </p>
              <p>{course.description}</p>
              {lessons.length > 0 ? (
                <ul className="doc-toggles">
                  {lessons.map((item) => (
                    <li key={item.lesson.id}>
                      <details>
                        <summary>
                          <span>{item.lesson.title}</span>
                          <small>{statusLabel(item.status)}</small>
                        </summary>
                        <p>{item.lesson.summary || 'บทนี้ยังไม่มีคำอธิบายย่อ'}</p>
                        <a
                          href={lessonHref(item.course, item.lesson.id)}
                          onClick={inApp(
                            onOpenLesson
                              ? () => onOpenLesson(item.course, item.lesson.id)
                              : undefined,
                          )}
                        >
                          เปิดบทเรียน →
                        </a>
                      </details>
                    </li>
                  ))}
                </ul>
              ) : (
                <OpenCourse course={course} onOpen={onOpen} className="doc-link">
                  {course.access.allowed ? 'เปิดคอร์ส →' : 'ดูรายละเอียดคอร์ส →'}
                </OpenCourse>
              )}
            </section>
          );
        })}
      </article>
      <OnThisPage entries={entries} />
    </div>
  );
}

export function DocsHome(props: HomeProps) {
  const { catalog, trees, status, structure, onOpen, onOpenLesson } = props;
  const courses = allCourses(catalog);
  const [view, setView] = useState<'table' | 'board'>('table');
  const items = useMemo(() => lessonItems(catalog, trees), [catalog, trees]);
  if (status === 'loading' && !courses.length)
    return (
      <p className="kit-page" role="status">
        กำลังโหลดหน้า…
      </p>
    );
  if (!courses.length)
    return (
      <section className="kit-page kit-empty">
        <h1>หน้านี้ยังว่าง</h1>
        <p>เมื่อร้านเผยแพร่คอร์สแรก คอร์สจะขึ้นในฐานข้อมูลนี้</p>
      </section>
    );
  if (structure.grid === 'doc') return <DocHome {...props} />;
  const featured = featuredCourse(catalog);
  return (
    <article className={`doc-page doc-db-${structure.grid}`}>
      <PageHead
        banner={structure.hero === 'banner' ? featured : null}
        title="คลังคอร์สของฉัน"
        description={`${shop.shopName} · ${shop.tagline}`}
      />
      <section className="doc-database" aria-labelledby="doc-db-title">
        <div className="doc-db-bar">
          <h2 id="doc-db-title">
            {structure.grid === 'board' ? 'บทเรียนตามความคืบหน้า' : 'คอร์สทั้งหมด'}
          </h2>
          {structure.grid === 'table' && (
            <div className="doc-views" role="group" aria-label="มุมมอง">
              <button
                type="button"
                aria-pressed={view === 'table'}
                onClick={() => setView('table')}
              >
                ตาราง
              </button>
              <button
                type="button"
                aria-pressed={view === 'board'}
                onClick={() => setView('board')}
              >
                บอร์ด
              </button>
            </div>
          )}
          <a className="doc-db-more" href="/courses">
            เปิดเต็มหน้า
          </a>
        </div>
        {structure.grid === 'gallery' && (
          <GalleryView courses={courses} trees={trees} onOpen={onOpen} />
        )}
        {structure.grid === 'table' &&
          (view === 'table' ? (
            <TableView courses={courses} trees={trees} onOpen={onOpen} />
          ) : (
            <CourseBoard courses={courses} onOpen={onOpen} />
          ))}
        {structure.grid === 'board' &&
          (items.length ? (
            <LessonBoard items={items} onOpenLesson={onOpenLesson} />
          ) : (
            <CourseBoard courses={courses} onOpen={onOpen} />
          ))}
      </section>
      {structure.grid === 'board' && catalog.locked.length > 0 && (
        <section className="doc-database">
          <div className="doc-db-bar">
            <h2>คอร์สที่ยังไม่ได้ลงทะเบียน</h2>
          </div>
          <TableView courses={catalog.locked} trees={trees} onOpen={onOpen} />
        </section>
      )}
    </article>
  );
}

/* ---------- course page: a doc with properties and lesson toggles ---------- */

function LessonToggle({
  lesson,
  number,
  minutes,
  status,
  onStart,
}: {
  lesson: CourseLesson;
  number: number;
  minutes: number;
  status: LessonProgressStatus | undefined;
  onStart: (id: string) => void;
}) {
  return (
    <li>
      <details>
        <summary>
          <span>
            {number}. {lesson.title}
          </span>
          <small>
            {formatMinutes(minutes)} · {statusLabel(status)}
          </small>
        </summary>
        <p>{lesson.summary || 'บทนี้ยังไม่มีคำอธิบายย่อ'}</p>
        <button type="button" className="doc-link" onClick={() => onStart(lesson.id)}>
          เปิดบทเรียน →
        </button>
      </details>
    </li>
  );
}

export function DocsCoursePage({ course, progress, structure, onBack, onStart }: CoursePageProps) {
  const facts = courseFacts(course, progress);
  const lessons = course.modules.flatMap((module) =>
    module.lessons.map((lesson) => ({ lesson, module })),
  );
  const minutesOf = (lesson: CourseLesson) =>
    lessonMinutes(
      lesson,
      progress?.lessons.find((item) => item.lessonId === lesson.id),
    );
  const numberOf = (lesson: CourseLesson) =>
    lessons.findIndex((item) => item.lesson.id === lesson.id) + 1;
  const extras = courseExtras(course.slug);
  return (
    <SiteFrame className="doc-detail family-C" header={{ nav: structure.nav }}>
      <article className="doc-page">
        <PageHead
          banner={structure.hero === 'banner' ? course : null}
          title={course.title}
          description={course.subtitle ?? course.description}
          crumbs={
            <p className="doc-crumbs">
              <a href="/" onClick={inApp(onBack)}>
                คลังคอร์สของฉัน
              </a>{' '}
              / <span>{course.title}</span>
            </p>
          }
        />
        <dl className="doc-properties">
          <div>
            <dt>สถานะ</dt>
            <dd>
              <StateTag
                state={
                  facts.completed ? 'COMPLETED' : facts.started ? 'IN_PROGRESS' : 'NOT_STARTED'
                }
              />
            </dd>
          </div>
          <div>
            <dt>ความคืบหน้า</dt>
            <dd className="doc-percent">
              <ProgressBar percent={facts.percent} /> {facts.percent}%
            </dd>
          </div>
          <div>
            <dt>ระยะเวลา</dt>
            <dd>
              {formatMinutes(facts.minutes)} · {facts.lessons} บท
            </dd>
          </div>
          <div>
            <dt>ผู้สอน</dt>
            <dd>{shop.instructor.name}</dd>
          </div>
          {extras.level && (
            <div>
              <dt>ระดับ</dt>
              <dd>{extras.level}</dd>
            </div>
          )}
        </dl>
        <div className="doc-actions">
          <button
            type="button"
            className="doc-primary"
            disabled={!facts.startLessonId}
            onClick={() => onStart(facts.startLessonId)}
          >
            {startLabel(facts)}
          </button>
          <SaveButton courseSlug={course.slug} title={course.title} />
        </div>
        <p className="doc-body">{course.description}</p>

        {structure.lessons === 'table' ? (
          <div className="doc-table-wrap">
            <table className="doc-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">บทเรียน</th>
                  <th scope="col">หมวด</th>
                  <th scope="col">เวลา</th>
                  <th scope="col">สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {lessons.map(({ lesson, module }) => (
                  <tr key={lesson.id}>
                    <td>{numberOf(lesson)}</td>
                    <th scope="row">
                      <button
                        type="button"
                        className="doc-row-link"
                        onClick={() => onStart(lesson.id)}
                      >
                        {lesson.title}
                      </button>
                    </th>
                    <td>{module.title}</td>
                    <td>{formatMinutes(minutesOf(lesson))}</td>
                    <td>
                      <StateTag state={lessonStatusOf(progress, lesson.id) ?? 'NOT_STARTED'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : structure.lessons === 'board' ? (
          <div className="doc-board">
            {STATUS_COLUMNS.map(([state]) => {
              const cards = lessons.filter(
                ({ lesson }) => (lessonStatusOf(progress, lesson.id) ?? 'NOT_STARTED') === state,
              );
              return (
                <section key={state} className="doc-column">
                  <h3>
                    <StateTag state={state} /> <small>{cards.length}</small>
                  </h3>
                  {cards.map(({ lesson }) => (
                    <button
                      key={lesson.id}
                      type="button"
                      className="doc-board-card"
                      onClick={() => onStart(lesson.id)}
                    >
                      <strong>{lesson.title}</strong>
                      <small>
                        บทที่ {numberOf(lesson)} · {formatMinutes(minutesOf(lesson))}
                      </small>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        ) : (
          course.modules.map((module) => (
            <section key={module.id} className="doc-section">
              <h2>{module.title}</h2>
              {module.description && <p>{module.description}</p>}
              <ul className="doc-toggles">
                {module.lessons.map((lesson) => (
                  <LessonToggle
                    key={lesson.id}
                    lesson={lesson}
                    number={numberOf(lesson)}
                    minutes={minutesOf(lesson)}
                    status={lessonStatusOf(progress, lesson.id)}
                    onStart={(id) => onStart(id)}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        <CourseExtrasSections slug={course.slug} className="doc-extras" />
      </article>
    </SiteFrame>
  );
}

/* ---------- classroom ---------- */

/** The lesson's own ordered steps, or a few general to-dos for a lesson without any. */
const GENERAL_TODOS = ['อ่านบทนี้จนจบ', 'ลองทำตามบทเรียนหนึ่งครั้ง', 'จดสิ่งที่อยากถามไว้'];

export function lessonTodos(
  lesson: Pick<CourseTree['modules'][number]['lessons'][number], 'content'>,
) {
  const list = lesson.content.find((block) => block.type === 'list' && block.style === 'ordered');
  return list && list.type === 'list' && list.items.length
    ? { items: list.items.slice(0, 8), own: true }
    : { items: GENERAL_TODOS, own: false };
}

/**
 * Callout and to-do list under each lesson; ticks are kept in this browser only. C3 shows the
 * to-dos as a small board (to do / doing / done); the others as a checklist.
 */
function DocExtras({
  session,
  course,
  board = false,
}: {
  session: LessonSession;
  course: CourseTree;
  board?: boolean;
}) {
  const lesson = session.lesson!;
  const key = `lms-todo:${course.slug}:${lesson.id}`;
  const [done, setDone] = useState<number[]>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(key) ?? '[]') as number[];
    } catch {
      return [];
    }
  });
  const todos = lessonTodos(lesson);
  const toggle = (index: number) => {
    const next = done.includes(index) ? done.filter((item) => item !== index) : [...done, index];
    setDone(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* storage unavailable: ticks last for this visit */
    }
  };
  const card = (todo: string, index: number) => (
    <li key={todo}>
      <label>
        <input type="checkbox" checked={done.includes(index)} onChange={() => toggle(index)} />
        <span>{todo}</span>
      </label>
    </li>
  );
  const firstOpen = todos.items.findIndex((_, index) => !done.includes(index));
  const columns: Array<[string, number[]]> = [
    ['ต้องทำ', todos.items.map((_, i) => i).filter((i) => !done.includes(i) && i !== firstOpen)],
    ['กำลังทำ', firstOpen >= 0 ? [firstOpen] : []],
    ['เสร็จแล้ว', todos.items.map((_, i) => i).filter((i) => done.includes(i))],
  ];
  return (
    <div className="doc-lesson-extras">
      <p className="doc-callout">
        <BulbIcon />
        <span>
          <b>เคล็ดลับ</b> {lesson.summary || 'ลองทำตามทันทีหลังอ่านจบ จะจำได้ดีกว่าอ่านรวดเดียว'}
        </span>
      </p>
      <h3>สิ่งที่ต้องทำ</h3>
      {board ? (
        <div className="doc-todo-board" aria-label="บอร์ดสิ่งที่ต้องทำ">
          {columns.map(([title, indexes]) => (
            <section key={title} className="doc-todo-column">
              <h4>
                {title} <small>{indexes.length}</small>
              </h4>
              <ul className="doc-todos">
                {indexes.map((index) => card(todos.items[index]!, index))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul className="doc-todos">{todos.items.map(card)}</ul>
      )}
      <p className="doc-todo-note">
        {!todos.own && <SampleLabel>รายการตัวอย่าง</SampleLabel>} ติ๊กแล้วระบบจำไว้ในเครื่องนี้
      </p>
    </div>
  );
}

/** C4: one centred doc, no sidebar, with a contents list that follows the reader. */
function SinglePageClassroom({
  course,
  initialLessonId,
  structure,
  onBack,
  onOpenStudio,
  onLessonChange,
  previewMode = false,
}: ClassroomProps) {
  const session = useLessonSession({ course, initialLessonId, previewMode, onLessonChange });
  const { lesson, lessons, activeIndex, selectLesson, statusOf } = session;
  if (!lesson) return <EmptyClassroom onBack={onBack} />;
  const headings = lesson.content
    .map((block, index) =>
      block.type === 'heading'
        ? { id: `doc-h-${index}`, label: block.text, depth: block.level - 2 }
        : null,
    )
    .filter((entry): entry is { id: string; label: string; depth: number } => Boolean(entry));
  const entries = [
    { id: 'doc-lesson-top', label: lesson.title },
    ...headings,
    { id: 'doc-lesson-list', label: 'บทอื่นในคอร์สนี้' },
  ];
  return (
    <SiteFrame
      className="doc-classroom family-C"
      header={{ nav: structure.nav, onBack, backLabel: 'กลับหน้าคอร์ส' }}
      footer={false}
    >
      <LessonNotices session={session} previewMode={previewMode} onOpenStudio={onOpenStudio} />
      <div className="doc-single">
        <article className="doc-page doc-lesson-page">
          <p className="doc-crumbs" id="doc-lesson-top">
            <button type="button" className="text-button" onClick={onBack}>
              {course.title}
            </button>{' '}
            / บทที่ {activeIndex + 1}
          </p>
          <div className="doc-lesson-title">
            <h1>{lesson.title}</h1>
            <CompleteButton session={session} />
          </div>
          <LessonStage session={session} course={course} className="doc-stage" />
          <LessonText
            session={session}
            course={course}
            previewMode={previewMode}
            extras={<DocExtras key={session.activeLessonId} session={session} course={course} />}
          />
          <LessonPager session={session} />
          <section id="doc-lesson-list" className="doc-section">
            <h2>บทอื่นในคอร์สนี้</h2>
            <ol className="doc-lesson-list">
              {lessons.map((item, index) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={item.id === lesson.id ? 'page' : undefined}
                    onClick={() => selectLesson(item.id)}
                  >
                    <span>{index + 1}.</span> {item.title}
                    <small>{statusLabel(statusOf(item.id))}</small>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </article>
        <OnThisPage entries={entries} />
      </div>
    </SiteFrame>
  );
}

export function DocsClassroom(props: ClassroomProps) {
  const { course, initialLessonId, structure, onBack, onOpenStudio, onLessonChange, previewMode } =
    props;
  if (structure.nav === 'hidden') return <SinglePageClassroom {...props} />;
  return (
    <LearningShell
      key={course.id}
      course={course}
      initialLessonId={initialLessonId}
      previewMode={previewMode ?? false}
      onBack={onBack}
      onOpenStudio={onOpenStudio}
      family="C"
      collapsible={structure.nav !== 'rail'}
      renderExtras={(session) => (
        <DocExtras
          key={session.activeLessonId}
          session={session}
          course={course}
          board={structure.lessons === 'board'}
        />
      )}
      {...(onLessonChange ? { onLessonChange } : {})}
    />
  );
}

export const docsKit: FamilyKit = {
  Home: DocsHome,
  CoursePage: DocsCoursePage,
  Classroom: DocsClassroom,
};
