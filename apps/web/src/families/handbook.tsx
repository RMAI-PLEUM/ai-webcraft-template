import type {
  CourseLesson,
  CourseProgressSummary,
  CourseTree,
  LearningCourseSummary,
  LessonContentBlock,
} from '@lms/contracts';
import { shop, type ThemeStructure } from '@lms/shop';
import { useMemo, useState, type ReactNode } from 'react';

import { courseExtras, formatMinutes, lessonMinutes } from '../course-art';
import { LearningShell } from '../LearningShell';
import { LessonContent } from '../LessonContent';
import type { LessonSession } from '../lesson-session';
import { SaveButton } from '../site-pages';
import { SampleLabel, SiteFrame } from '../SiteFrame';
import { allCourses, featuredCourse } from '../use-catalog';
import {
  courseFacts,
  courseHref,
  CourseExtrasSections,
  CourseImage,
  hasTitledArt,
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
} from './kit';

/*
 * E: คู่มือ. Printed matter: contents pages, numbered steps, a syllabus, recipe cards.
 * E1 book shelf, E2 field-guide checklist, E3 syllabus, E4 recipe cards. The classroom
 * is the classic contents-beside-lesson reader, paged "หน้า X / Y".
 */

type Lessons = ThemeStructure['lessons'];

/** Text-style stopwatch (U+23F1 with the text presentation selector), not an emoji image. */
const TIMER = '⏱︎';

interface Entry {
  lesson: CourseLesson;
  moduleTitle: string;
  moduleIndex: number;
  /** 1-based lesson number in the course. */
  number: number;
  minutes: number;
  /** Page the lesson starts on, as in a printed book. */
  page: number;
}

/** Every lesson in order, with minutes and a book-style starting page. */
function entriesOf(course: CourseTree, progress: CourseProgressSummary | null): Entry[] {
  const lessons = course.modules.flatMap((module, moduleIndex) =>
    module.lessons.map((lesson) => ({ lesson, moduleTitle: module.title, moduleIndex })),
  );
  const minutes = lessons.map(({ lesson }) =>
    lessonMinutes(
      lesson,
      progress?.lessons.find((item) => item.lessonId === lesson.id),
    ),
  );
  const pages = minutes.map((_, index) =>
    minutes.slice(0, index).reduce((page, value) => page + Math.max(1, Math.ceil(value / 4)), 1),
  );
  return lessons.map((item, index) => ({
    ...item,
    number: index + 1,
    minutes: minutes[index]!,
    page: pages[index]!,
  }));
}

/** Pages in the whole book: the last lesson's first page plus its own length. */
function bookLength(entries: Entry[]): number {
  const last = entries.at(-1);
  return last ? last.page + Math.max(1, Math.ceil(last.minutes / 4)) - 1 : 1;
}

/** Spreads lessons over at most four weeks, in order. */
export function weekOf(index: number, total: number): number {
  const weeks = Math.min(4, Math.max(1, total));
  return Math.floor((index * weeks) / Math.max(1, total)) + 1;
}

/** The steps of a lesson: its first list, else its paragraphs. */
export function stepsOf(lesson: Pick<CourseLesson, 'content' | 'summary'>): string[] {
  const list = lesson.content.find((block) => block.type === 'list');
  if (list && list.type === 'list' && list.items.length) return list.items.slice(0, 6);
  const paragraphs = lesson.content.flatMap((block) =>
    block.type === 'paragraph' ? [block.text] : [],
  );
  const steps = paragraphs.length ? paragraphs : lesson.summary ? [lesson.summary] : [];
  return steps.slice(0, 4).map((text) => (text.length > 90 ? `${text.slice(0, 88)}…` : text));
}

function Leader({ children, page }: { children: ReactNode; page: number | string }) {
  return (
    <span className="hb-leader">
      <span className="hb-leader-text">{children}</span>
      <span className="hb-leader-dots" aria-hidden="true" />
      <span className="hb-leader-page">{page}</span>
    </span>
  );
}

function Tick({ done }: { done: boolean }) {
  return (
    <span className={`hb-tick${done ? ' is-done' : ''}`} aria-hidden="true">
      {done ? '✓' : ''}
    </span>
  );
}

function OpenLink({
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

function LessonLink({
  item,
  onOpenLesson,
  className,
  children,
}: {
  item: LessonItem;
  onOpenLesson: HomeProps['onOpenLesson'];
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={lessonHref(item.course, item.lesson.id)}
      onClick={inApp(onOpenLesson ? () => onOpenLesson(item.course, item.lesson.id) : undefined)}
    >
      {children}
    </a>
  );
}

/* ---------- E1 shelf ---------- */

function Shelf({
  courses,
  catalog,
  trees,
  onOpen,
  onContinue,
}: HomeProps & { courses: LearningCourseSummary[] }) {
  const reading = featuredCourse(catalog);
  const tree = reading ? trees[reading.slug] : undefined;
  const entries = tree ? entriesOf(tree.course, tree.progress) : [];
  const current = entries.find((entry) => entry.lesson.id === reading?.progress?.continueLessonId);
  return (
    <>
      <header className="hb-intro is-centered">
        <p className="hb-kicker">{shop.shopName}</p>
        <h1>ชั้นหนังสือ</h1>
        <p>{shop.tagline}</p>
      </header>
      <ul className="hb-shelf" aria-label="หนังสือทั้งหมด">
        {courses.map((course) => (
          <li key={course.id} data-locked={!course.access.allowed || undefined}>
            <OpenLink course={course} onOpen={onOpen} className="hb-book">
              <span className="hb-stand">
                <CourseImage course={course} shape="poster" className="hb-book-cover" />
              </span>
              <span className="hb-book-text">
                <strong>{course.title}</strong>
                <small>{courseStatus(course)}</small>
              </span>
            </OpenLink>
          </li>
        ))}
      </ul>
      {reading?.access.allowed && current && (
        <section className="hb-reading" aria-label="อ่านค้างไว้">
          <CourseImage course={reading} shape="poster" className="hb-reading-cover" />
          <div>
            <p className="hb-kicker">อ่านค้างไว้</p>
            <h2>{reading.title}</h2>
            <p>
              หน้า {current.page} · บทที่ {current.number} {current.lesson.title}
            </p>
            <ProgressBar percent={reading.progress?.percent ?? 0} />
          </div>
          <button type="button" className="hb-button" onClick={() => onContinue?.(reading)}>
            อ่านต่อ
          </button>
        </section>
      )}
    </>
  );
}

/* ---------- E2 checklist ---------- */

function Meter({
  done,
  total,
  label = 'ขั้นตอน',
}: {
  done: number;
  total: number;
  label?: string;
}) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="hb-meter" role="status">
      <span>
        ทำแล้ว <strong>{done}</strong> / {total} {label}
      </span>
      <ProgressBar percent={percent} label={`ทำแล้ว ${percent}%`} />
      <b>{percent}%</b>
    </div>
  );
}

function Checklist({ catalog, trees, onOpen, onOpenLesson }: HomeProps) {
  const items = lessonItems(catalog, trees);
  const done = items.filter((item) => item.status === 'COMPLETED').length;
  return (
    <>
      <header className="hb-banner">
        <div>
          <p className="hb-kicker">{shop.shopName} · คู่มือภาคสนาม</p>
          <h1>ทำตามทีละขั้น จนทำเป็น</h1>
          <p>{shop.tagline}</p>
        </div>
      </header>
      <div className="hb-sticky">
        <Meter done={done} total={items.length} />
      </div>
      {catalog.active.map((course) => {
        const steps = items.filter((item) => item.course.slug === course.slug);
        return (
          <section key={course.id} className="hb-guide" aria-labelledby={`hb-${course.slug}`}>
            <div className="hb-guide-main">
              <h2 id={`hb-${course.slug}`}>
                <OpenLink course={course} onOpen={onOpen}>
                  {course.title}
                </OpenLink>
              </h2>
              {course.subtitle && <p className="hb-muted">{course.subtitle}</p>}
              <ol className="hb-steps">
                {steps.map((item) => (
                  <li key={item.lesson.id}>
                    <LessonLink item={item} onOpenLesson={onOpenLesson} className="hb-step">
                      <Tick done={item.status === 'COMPLETED'} />
                      <span>
                        <small>ขั้นตอนที่ {item.number}</small>
                        <strong>{item.lesson.title}</strong>
                      </span>
                      <em>
                        {item.status === 'COMPLETED' ? 'ทำแล้ว' : formatMinutes(item.minutes)}
                      </em>
                    </LessonLink>
                  </li>
                ))}
              </ol>
            </div>
            <CourseExtrasSections slug={course.slug} only={['equipment']} className="hb-prepare" />
          </section>
        );
      })}
      {catalog.locked.length > 0 && (
        <section className="hb-guide is-locked" aria-labelledby="hb-more">
          <h2 id="hb-more">คู่มือเล่มอื่น</h2>
          <ul className="hb-rows">
            {catalog.locked.map((course) => (
              <li key={course.id}>
                <OpenLink course={course} onOpen={onOpen} className="hb-row">
                  <strong>{course.title}</strong>
                  <small>{courseStatus(course)}</small>
                </OpenLink>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/* ---------- E3 syllabus ---------- */

function courseCode(index: number) {
  return `ทป ${101 + index}`;
}

function Syllabus({
  courses,
  catalog,
  trees,
  onOpen,
  onOpenLesson,
}: HomeProps & { courses: LearningCourseSummary[] }) {
  const items = lessonItems(catalog, trees);
  const totalMinutes = items.reduce((total, item) => total + item.minutes, 0);
  const featured = featuredCourse(catalog);
  const term = items.filter((item) => item.course.slug === featured?.slug);
  return (
    <>
      <header className="hb-split">
        <div>
          <p className="hb-kicker">{shop.shopName}</p>
          <h1>ประมวลรายวิชา</h1>
          <p>{shop.tagline}</p>
        </div>
        <dl className="hb-facts">
          <div>
            <dt>รายวิชา</dt>
            <dd>{courses.length}</dd>
          </div>
          <div>
            <dt>บทเรียนที่ลงทะเบียน</dt>
            <dd>{items.length}</dd>
          </div>
          <div>
            <dt>เวลาเรียนรวม</dt>
            <dd>{formatMinutes(totalMinutes)}</dd>
          </div>
        </dl>
      </header>
      <section className="hb-section" aria-labelledby="hb-catalogue">
        <h2 id="hb-catalogue">รายวิชาทั้งหมด</h2>
        <div className="hb-table-wrap">
          <table className="hb-table">
            <thead>
              <tr>
                <th scope="col">รหัส</th>
                <th scope="col">รายวิชา</th>
                <th scope="col">หมวด</th>
                <th scope="col">ระดับ</th>
                <th scope="col">สถานะ</th>
              </tr>
            </thead>
            <tbody>
              {courses.map((course, index) => {
                const extras = courseExtras(course.slug);
                return (
                  <tr key={course.id}>
                    <td>{courseCode(index)}</td>
                    <th scope="row">
                      <OpenLink course={course} onOpen={onOpen}>
                        {course.title}
                      </OpenLink>
                    </th>
                    <td>{extras.category ?? '—'}</td>
                    <td>{extras.level ?? '—'}</td>
                    <td>{courseStatus(course)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {featured && term.length > 0 && (
        <section className="hb-section" aria-labelledby="hb-term">
          <h2 id="hb-term">ตารางเรียน: {featured.title}</h2>
          <Weeks
            entries={term.map((item) => ({
              id: item.lesson.id,
              title: item.lesson.title,
              minutes: item.minutes,
              done: item.status === 'COMPLETED',
              link: (children: ReactNode) => (
                <LessonLink item={item} onOpenLesson={onOpenLesson}>
                  {children}
                </LessonLink>
              ),
            }))}
          />
        </section>
      )}
    </>
  );
}

interface WeekEntry {
  id: string;
  title: string;
  minutes: number;
  done: boolean;
  link: (children: ReactNode) => ReactNode;
}

function Weeks({ entries }: { entries: WeekEntry[] }) {
  const weeks = new Map<number, WeekEntry[]>();
  entries.forEach((entry, index) => {
    const week = weekOf(index, entries.length);
    weeks.set(week, [...(weeks.get(week) ?? []), entry]);
  });
  return (
    <ol className="hb-weeks">
      {[...weeks].map(([week, list]) => (
        <li key={week}>
          <h3>สัปดาห์ที่ {week}</h3>
          <ul>
            {list.map((entry) => (
              <li key={entry.id} className={entry.done ? 'is-done' : ''}>
                {entry.link(
                  <>
                    <Tick done={entry.done} />
                    <span>{entry.title}</span>
                    <small>{formatMinutes(entry.minutes)}</small>
                  </>,
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

/* ---------- E4 recipe cards ---------- */

function RecipeFacts({
  minutes,
  level,
  steps,
}: {
  minutes: number;
  level?: string | undefined;
  steps?: number | undefined;
}) {
  return (
    <dl className="hb-recipe-facts">
      <div>
        <dt>
          <span aria-hidden="true">{TIMER}</span> ใช้เวลา
        </dt>
        <dd>{formatMinutes(minutes)}</dd>
      </div>
      <div>
        <dt>ระดับ</dt>
        <dd>{level ?? 'ทุกระดับ'}</dd>
      </div>
      {steps !== undefined && (
        <div>
          <dt>ขั้นตอน</dt>
          <dd>{steps} บท</dd>
        </div>
      )}
    </dl>
  );
}

function Recipes({
  courses,
  catalog,
  trees,
  onOpen,
}: HomeProps & { courses: LearningCourseSummary[] }) {
  const items = lessonItems(catalog, trees);
  return (
    <>
      <header className="hb-intro">
        <p className="hb-kicker">{shop.shopName}</p>
        <h1>การ์ดสูตร</h1>
        <p>หยิบการ์ดใบไหนก็ได้ แล้วทำตามทีละขั้น</p>
      </header>
      <ul className="hb-recipes">
        {courses.map((course) => {
          const extras = courseExtras(course.slug);
          const own = items.filter((item) => item.course.slug === course.slug);
          const minutes = own.reduce((total, item) => total + item.minutes, 0);
          return (
            <li
              key={course.id}
              className="hb-recipe"
              data-locked={!course.access.allowed || undefined}
            >
              <CourseImage course={course} shape="poster" className="hb-recipe-art" />
              <div className="hb-recipe-body">
                <p className="hb-kicker">{extras.category ?? 'คอร์สออนไลน์'}</p>
                <h2>{course.title}</h2>
                {own.length > 0 ? (
                  <RecipeFacts minutes={minutes} level={extras.level} steps={own.length} />
                ) : (
                  <p className="hb-muted">{courseStatus(course)}</p>
                )}
                {(extras.equipment?.length ?? 0) > 0 && (
                  <div className="hb-tools">
                    <h3>อุปกรณ์</h3>
                    <ul>
                      {extras.equipment!.slice(0, 3).map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <OpenLink course={course} onOpen={onOpen} className="hb-button">
                  {course.access.allowed ? 'เปิดการ์ด' : 'ดูรายละเอียด'}
                </OpenLink>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/* ---------- home ---------- */

export function HandbookHome(props: HomeProps) {
  const { catalog, status, structure } = props;
  const courses = allCourses(catalog);
  if (status === 'loading' && !courses.length) {
    return (
      <p className="kit-page" role="status">
        กำลังเปิดคู่มือ…
      </p>
    );
  }
  if (!courses.length) {
    return (
      <section className="kit-page kit-empty">
        <h1>ยังไม่มีคู่มือ</h1>
        <p>เมื่อร้านเผยแพร่คอร์สแรก คอร์สจะขึ้นที่นี่</p>
      </section>
    );
  }
  const view =
    structure.grid === 'checklist' ? (
      <Checklist {...props} />
    ) : structure.grid === 'syllabus' ? (
      <Syllabus {...props} courses={courses} />
    ) : structure.grid === 'recipes' ? (
      <Recipes {...props} courses={courses} />
    ) : (
      <Shelf {...props} courses={courses} />
    );
  return <div className={`hb-home hb-v-${structure.grid}`}>{view}</div>;
}

/* ---------- course page ---------- */

const SAMPLE_ASSESSMENT = [
  ['แบบฝึกหัดท้ายบท', '40%', 'ส่งครบทุกบท'],
  ['ชิ้นงานจริง 1 ชิ้น', '40%', 'ทำตามโจทย์ท้ายคอร์ส'],
  ['การเข้าเรียน', '20%', 'เรียนครบทุกบทหลัก'],
];

function Contents({
  entries,
  course,
  progress,
  onStart,
}: {
  entries: Entry[];
  course: CourseTree;
  progress: CourseProgressSummary | null;
  onStart: (id: string) => void;
}) {
  return (
    <section className="hb-contents" aria-labelledby="hb-contents-title">
      <h2 id="hb-contents-title">สารบัญ</h2>
      {course.modules.map((module, moduleIndex) => (
        <div key={module.id} className="hb-part">
          <h3>
            ภาคที่ {moduleIndex + 1} · {module.title}
          </h3>
          <ol>
            {entries
              .filter((entry) => entry.moduleIndex === moduleIndex)
              .map((entry) => (
                <li key={entry.lesson.id}>
                  <button type="button" onClick={() => onStart(entry.lesson.id)}>
                    <Leader page={entry.page}>
                      <small>บทที่ {entry.number}</small> {entry.lesson.title}
                      {lessonStatusOf(progress, entry.lesson.id) === 'COMPLETED' && (
                        <span className="hb-read"> ✓ อ่านแล้ว</span>
                      )}
                    </Leader>
                  </button>
                </li>
              ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

function StepList({
  entries,
  progress,
  onStart,
}: {
  entries: Entry[];
  progress: CourseProgressSummary | null;
  onStart: (id: string) => void;
}) {
  return (
    <ol className="hb-steps">
      {entries.map((entry) => {
        const done = lessonStatusOf(progress, entry.lesson.id) === 'COMPLETED';
        return (
          <li key={entry.lesson.id}>
            <button type="button" className="hb-step" onClick={() => onStart(entry.lesson.id)}>
              <Tick done={done} />
              <span>
                <small>ขั้นตอนที่ {entry.number}</small>
                <strong>{entry.lesson.title}</strong>
                {entry.lesson.summary && <span className="hb-muted">{entry.lesson.summary}</span>}
              </span>
              <em>{done ? 'ทำแล้ว' : formatMinutes(entry.minutes)}</em>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function SyllabusBody({
  entries,
  course,
  progress,
  onStart,
}: {
  entries: Entry[];
  course: CourseTree;
  progress: CourseProgressSummary | null;
  onStart: (id: string) => void;
}) {
  const outcomes = courseExtras(course.slug).outcomes;
  return (
    <>
      <section className="hb-section" aria-labelledby="hb-outcomes">
        <h2 id="hb-outcomes">ผลการเรียนรู้</h2>
        <ol className="hb-outcomes">
          {(outcomes?.length
            ? outcomes
            : entries.slice(0, 4).map((entry) => entry.lesson.title)
          ).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
      </section>
      <section className="hb-section" aria-labelledby="hb-weeks">
        <h2 id="hb-weeks">แผนการเรียนรายสัปดาห์</h2>
        <Weeks
          entries={entries.map((entry) => ({
            id: entry.lesson.id,
            title: entry.lesson.title,
            minutes: entry.minutes,
            done: lessonStatusOf(progress, entry.lesson.id) === 'COMPLETED',
            link: (children: ReactNode) => (
              <button type="button" onClick={() => onStart(entry.lesson.id)}>
                {children}
              </button>
            ),
          }))}
        />
      </section>
      <section className="hb-section" aria-labelledby="hb-assess">
        <h2 id="hb-assess">
          การวัดผล <SampleLabel />
        </h2>
        <div className="hb-table-wrap">
          <table className="hb-table">
            <thead>
              <tr>
                <th scope="col">งาน</th>
                <th scope="col">สัดส่วน</th>
                <th scope="col">เกณฑ์</th>
              </tr>
            </thead>
            <tbody>
              {SAMPLE_ASSESSMENT.map(([task, weight, rule]) => (
                <tr key={task}>
                  <th scope="row">{task}</th>
                  <td>{weight}</td>
                  <td>{rule}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function RecipeCards({
  entries,
  course,
  progress,
  onStart,
}: {
  entries: Entry[];
  course: CourseTree;
  progress: CourseProgressSummary | null;
  onStart: (id: string) => void;
}) {
  const extras = courseExtras(course.slug);
  return (
    <ol className="hb-cards">
      {entries.map((entry) => {
        const steps = stepsOf(entry.lesson);
        const done = lessonStatusOf(progress, entry.lesson.id) === 'COMPLETED';
        return (
          <li key={entry.lesson.id} className="hb-card">
            <p className="hb-card-number">
              การ์ดที่ {entry.number}
              {done && <span> ✓ ทำแล้ว</span>}
            </p>
            <h3>{entry.lesson.title}</h3>
            <RecipeFacts minutes={entry.minutes} level={extras.level} />
            {(extras.equipment?.length ?? 0) > 0 && (
              <div className="hb-tools">
                <h4>อุปกรณ์</h4>
                <ul>
                  {extras.equipment!.slice(0, 3).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {steps.length > 0 && (
              <div className="hb-method">
                <h4>ขั้นตอน</h4>
                <ol>
                  {steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </div>
            )}
            <button type="button" className="hb-button" onClick={() => onStart(entry.lesson.id)}>
              {done ? 'ทบทวน' : 'เริ่มทำ'}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export function HandbookCoursePage({
  course,
  progress,
  structure,
  onBack,
  onStart,
}: CoursePageProps) {
  const facts = courseFacts(course, progress);
  const extras = courseExtras(course.slug);
  const entries = useMemo(() => entriesOf(course, progress), [course, progress]);
  const done = entries.filter(
    (entry) => lessonStatusOf(progress, entry.lesson.id) === 'COMPLETED',
  ).length;
  const lessons: Lessons = structure.lessons;
  const start = (id: string) => onStart(id);
  return (
    <SiteFrame className={`hb-detail family-E hb-v-${lessons}`} header={{ nav: structure.nav }}>
      <div className="hb-page">
        <header className={`hb-detail-head${lessons === 'toc' ? ' has-cover' : ''}`}>
          {lessons === 'toc' && (
            <CourseImage course={course} shape="poster" className="hb-book-cover" eager />
          )}
          <div>
            <a className="hb-back" href="/" onClick={inApp(onBack)}>
              ← {lessons === 'toc' ? 'ชั้นหนังสือ' : 'หน้าแรก'}
            </a>
            <p className="hb-kicker">
              {extras.category ?? 'คอร์สออนไลน์'}
              {extras.level && ` · ${extras.level}`}
            </p>
            <h1
              className={
                lessons === 'toc' && hasTitledArt(course, 'poster') ? 'sr-only' : undefined
              }
            >
              {course.title}
            </h1>
            {course.subtitle && <p className="hb-sub">{course.subtitle}</p>}
            {lessons === 'weeks' ? (
              <dl className="hb-facts is-inline">
                <div>
                  <dt>ผู้สอน</dt>
                  <dd>{shop.instructor.name}</dd>
                </div>
                <div>
                  <dt>ระยะเวลา</dt>
                  <dd>{formatMinutes(facts.minutes)}</dd>
                </div>
                <div>
                  <dt>จำนวนบท</dt>
                  <dd>{facts.lessons} บท</dd>
                </div>
              </dl>
            ) : (
              <p className="hb-meta">
                {facts.lessons} บท · {formatMinutes(facts.minutes)}
                {lessons === 'toc' && ` · ${bookLength(entries)} หน้า`}
              </p>
            )}
            <div className="hb-actions">
              <button
                type="button"
                className="hb-button"
                disabled={!facts.startLessonId}
                onClick={() => onStart(facts.startLessonId)}
              >
                {lessons === 'toc' ? (facts.started ? 'อ่านต่อ' : 'เปิดอ่าน') : startLabel(facts)}
              </button>
              <SaveButton courseSlug={course.slug} title={course.title} />
            </div>
          </div>
        </header>

        {lessons === 'steps' && (
          <div className="hb-sticky">
            <Meter done={done} total={entries.length} />
          </div>
        )}

        {lessons === 'steps' ? (
          <div className="hb-guide">
            <div className="hb-guide-main">
              <StepList entries={entries} progress={progress} onStart={start} />
            </div>
            <CourseExtrasSections slug={course.slug} only={['equipment']} className="hb-prepare" />
          </div>
        ) : lessons === 'weeks' ? (
          <SyllabusBody entries={entries} course={course} progress={progress} onStart={start} />
        ) : lessons === 'cards' ? (
          <RecipeCards entries={entries} course={course} progress={progress} onStart={start} />
        ) : (
          <Contents entries={entries} course={course} progress={progress} onStart={start} />
        )}

        {course.description && <p className="hb-description">{course.description}</p>}
        {lessons !== 'steps' && (
          <CourseExtrasSections
            slug={course.slug}
            only={lessons === 'weeks' ? ['audience', 'equipment'] : undefined}
            className="kit-extras hb-extras"
          />
        )}
      </div>
    </SiteFrame>
  );
}

/* ---------- classroom: a paged reader ---------- */

/** Where the reader is in the book: the same page numbers as the contents page. */
/** Where the reader is: lesson n of the course, and the page it starts on in the contents. */
function bookPosition(course: CourseTree, session: LessonSession) {
  const entries = entriesOf(course, session.displayProgress);
  const current = entries[session.activeIndex];
  return {
    lesson: session.activeIndex + 1,
    lessons: session.lessons.length,
    page: current?.page ?? 1,
  };
}

function PageMeta({
  course,
  session,
  lessons,
}: {
  course: CourseTree;
  session: LessonSession;
  lessons: Lessons;
}) {
  const position = bookPosition(course, session);
  return (
    <span className="hb-page-meta">
      {lessons === 'weeks' && (
        <span>สัปดาห์ที่ {weekOf(session.activeIndex, session.lessons.length)} · </span>
      )}
      บทที่ {position.lesson} / {position.lessons}
      {lessons === 'toc' && <span> · หน้า {position.page} ในสารบัญ</span>}
    </span>
  );
}

function PagePager({ course, session }: { course: CourseTree; session: LessonSession }) {
  const { previous, next, selectLesson } = session;
  const { lesson, lessons } = bookPosition(course, session);
  return (
    <nav className="hb-pager" aria-label="เปลี่ยนบท">
      <button
        type="button"
        disabled={!previous}
        onClick={() => previous && selectLesson(previous.id)}
      >
        <span>← บทก่อน</span>
        <small>{previous?.title ?? 'บทแรกแล้ว'}</small>
      </button>
      <span className="hb-pager-count" aria-hidden="true">
        {lesson} / {lessons}
      </span>
      <button type="button" disabled={!next} onClick={() => next && selectLesson(next.id)}>
        <span>บทถัดไป →</span>
        <small>{next?.title ?? 'จบเล่มแล้ว'}</small>
      </button>
    </nav>
  );
}

/** The lesson split into its ordered steps and everything else. */
function splitSteps(blocks: LessonContentBlock[]) {
  const index = blocks.findIndex((block) => block.type === 'list' && block.style === 'ordered');
  const list = index >= 0 ? blocks[index] : undefined;
  const steps = list && list.type === 'list' ? list.items : [];
  // The heading right before the steps ("ลงมือทำ") belongs to them.
  const lead = index > 0 && blocks[index - 1]?.type === 'heading' ? index - 1 : index;
  return {
    steps,
    before: index >= 0 ? blocks.slice(0, lead) : blocks,
    after: index >= 0 ? blocks.slice(index + 1) : [],
  };
}

/** E2: the lesson's steps as a checklist; ticks are kept in this browser only. */
function CheckSteps({ steps, storageKey }: { steps: string[]; storageKey: string }) {
  const [done, setDone] = useState<number[]>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(storageKey) ?? '[]') as number[];
    } catch {
      return [];
    }
  });
  const toggle = (index: number) => {
    const next = done.includes(index) ? done.filter((item) => item !== index) : [...done, index];
    setDone(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* storage unavailable: ticks last for this visit */
    }
  };
  return (
    <section className="hb-check-steps" aria-labelledby={`${storageKey}-title`}>
      <h2 id={`${storageKey}-title`}>
        ลงมือทำ{' '}
        <small>
          ทำแล้ว {done.length} / {steps.length} ขั้นตอน
        </small>
      </h2>
      <ol>
        {steps.map((step, index) => (
          <li key={step} data-done={done.includes(index) || undefined}>
            <label>
              <input
                type="checkbox"
                checked={done.includes(index)}
                onChange={() => toggle(index)}
              />
              <span className="hb-check-number">ขั้นตอนที่ {index + 1}</span>
              <span>{step}</span>
            </label>
          </li>
        ))}
      </ol>
      <p className="hb-check-note">ติ๊กแล้วระบบจำไว้ในเครื่องนี้</p>
    </section>
  );
}

function ReaderContent({
  session,
  course,
  lessons,
  previewMode,
}: {
  session: LessonSession;
  course: CourseTree;
  lessons: Lessons;
  previewMode: boolean;
}) {
  const lesson = session.lesson!;
  const extras = courseExtras(course.slug);
  const { steps, before, after } = splitSteps(lesson.content);
  const text = (blocks: LessonContentBlock[]) =>
    blocks.length > 0 && (
      <LessonContent
        blocks={blocks}
        lessonTitle={lesson.title}
        courseSlug={course.slug}
        lessonId={lesson.id}
        previewMode={previewMode}
      />
    );

  if (lessons === 'steps' && steps.length) {
    return (
      <>
        {text(before)}
        <CheckSteps
          key={lesson.id}
          steps={steps}
          storageKey={`lms-steps-${course.slug}-${lesson.id}`}
        />
        {text(after)}
      </>
    );
  }

  if (lessons === 'weeks') {
    const week = weekOf(session.activeIndex, session.lessons.length);
    const heading = lesson.content.find((block) => block.type === 'heading');
    return (
      <>
        <header className="hb-week-head" aria-label={`สัปดาห์ที่ ${week}`}>
          <p className="hb-week-number">
            <small>สัปดาห์ที่</small>
            <b>{week}</b>
          </p>
          <dl>
            <div>
              <dt>ผลการเรียนรู้ของบทนี้</dt>
              <dd>{heading && heading.type === 'heading' ? heading.text : lesson.title}</dd>
            </div>
            {steps.length > 0 && (
              <div>
                <dt>งานของสัปดาห์</dt>
                <dd>{steps[steps.length - 1]}</dd>
              </div>
            )}
            <div>
              <dt>เวลาเรียน</dt>
              <dd>{formatMinutes(lessonMinutes(lesson))}</dd>
            </div>
          </dl>
        </header>
        {text(lesson.content)}
      </>
    );
  }

  if (lessons === 'cards') {
    return (
      <>
        <article className="hb-recipe-card" aria-label={`การ์ดสูตร: ${lesson.title}`}>
          <header>
            <p className="hb-kicker">การ์ดที่ {session.activeIndex + 1}</p>
            <h2>{lesson.title}</h2>
          </header>
          <dl className="hb-recipe-facts">
            <div>
              <dt>
                <span aria-hidden="true">{TIMER}</span> ใช้เวลา
              </dt>
              <dd>{formatMinutes(lessonMinutes(lesson))}</dd>
            </div>
            <div>
              <dt>ระดับ</dt>
              <dd>{extras.level ?? 'ทุกระดับ'}</dd>
            </div>
            <div>
              <dt>อุปกรณ์</dt>
              <dd>
                {extras.equipment?.length ? extras.equipment.join(' · ') : 'ไม่ต้องใช้อุปกรณ์พิเศษ'}
              </dd>
            </div>
          </dl>
          {steps.length > 0 && (
            <>
              <h3>วิธีทำ</h3>
              <ol className="hb-recipe-steps">
                {steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </>
          )}
        </article>
        {text(steps.length ? [...before, ...after] : lesson.content)}
      </>
    );
  }

  return text(lesson.content);
}

export function HandbookClassroom(props: ClassroomProps) {
  const { course, initialLessonId, structure, onBack, onOpenStudio, onLessonChange, previewMode } =
    props;
  const lessons = structure.lessons;
  return (
    <LearningShell
      key={course.id}
      course={course}
      initialLessonId={initialLessonId}
      previewMode={previewMode ?? false}
      onBack={onBack}
      onOpenStudio={onOpenStudio}
      family="E"
      renderMeta={(session) => <PageMeta course={course} session={session} lessons={lessons} />}
      renderPager={(session) => <PagePager course={course} session={session} />}
      renderContent={(session) => (
        <div className={`hb-reader is-${lessons}`} data-layout={lessons}>
          <ReaderContent
            session={session}
            course={course}
            lessons={lessons}
            previewMode={previewMode ?? false}
          />
        </div>
      )}
      renderExtras={() =>
        lessons === 'steps' ? (
          <CourseExtrasSections slug={course.slug} only={['equipment']} className="hb-prepare" />
        ) : null
      }
      {...(onLessonChange ? { onLessonChange } : {})}
    />
  );
}

export const handbookKit: FamilyKit = {
  Home: HandbookHome,
  CoursePage: HandbookCoursePage,
  Classroom: HandbookClassroom,
};
