import type { CourseLesson, LearningCourseSummary } from '@lms/contracts';
import { type ThemeStructure } from '@lms/shop';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { courseArtSource, courseExtras, formatMinutes, lessonMinutes } from '../course-art';
import { useLessonSession } from '../lesson-session';
import { SaveButton } from '../site-pages';
import { SiteFrame } from '../SiteFrame';
import { allCourses, featuredCourse } from '../use-catalog';
import {
  courseFacts,
  courseHref,
  CourseExtrasSections,
  CourseImage,
  hasTitledArt,
  LessonTile,
  courseStatus,
  inApp,
  lessonHref,
  lessonItems,
  lessonStatusOf,
  ProgressBar,
  ProgressRing,
  startLabel,
  type ClassroomProps,
  type CoursePageProps,
  type FamilyKit,
  type HomeProps,
  type LessonItem,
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
 * D: แกลเลอรี. Images lead.
 * D1 masonry columns, D2 square portfolio tiles with a hover reveal, D3 lookbook slides
 * one course at a time, D4 bento grid with stat tiles.
 */

type Grid = ThemeStructure['grid'];

type ArtCourse = Parameters<typeof CourseImage>[0]['course'];
type Shape = 'landscape' | 'poster';

interface Frame {
  shape: Shape;
  style: CSSProperties;
}

/** Plain covers: each lesson shows the course art framed differently. */
const FRAMES = [
  { pos: '50% 45%', zoom: 1 },
  { pos: '25% 35%', zoom: 1.35 },
  { pos: '75% 30%', zoom: 1.25 },
  { pos: '40% 75%', zoom: 1.45 },
  { pos: '65% 60%', zoom: 1.15 },
  { pos: '30% 20%', zoom: 1.3 },
];

/** Designed 2:3 posters carry the course title in roughly their top quarter. */
const POSTER_TITLE_END = 0.28;
const POSTER_X = [50, 36, 64, 44, 58, 40];

/** Masonry rhythm: lesson tiles alternate between these shapes. */
const MASONRY_RATIOS = ['16 / 9', '1 / 1', '4 / 5', '3 / 2'];

function frameVars(pos: string, zoom: number, ratio?: string): CSSProperties {
  return {
    '--gal-pos': pos,
    '--gal-zoom': zoom,
    ...(ratio ? { '--gal-ratio': ratio } : {}),
  } as CSSProperties;
}

/** Height over width of an aspect ratio such as "16 / 9". */
function heightPerWidth(ratio = '16 / 9'): number {
  const [width, height] = ratio.split('/').map(Number);
  return width && height ? height / width : 9 / 16;
}

/**
 * A course card shows its art whole. A poster in a frame of another shape keeps its top,
 * where a designed title sits.
 */
function courseFrame(course: ArtCourse, shape: Shape, index: number, ratio?: string): Frame {
  if (courseArtSource(course, shape)?.titled) {
    return { shape, style: frameVars(shape === 'poster' ? '50% 0%' : '50% 50%', 1, ratio) };
  }
  const frame = FRAMES[index % FRAMES.length]!;
  return { shape, style: frameVars(frame.pos, frame.zoom, ratio) };
}

/**
 * Lessons have no art of their own. A plain cover is framed differently per lesson. A
 * designed poster is cropped below its title, so a lesson never shows a cut-off course
 * title: the crop's top edge is kept under POSTER_TITLE_END for frames up to `ratio`.
 */
export function lessonFrame(course: ArtCourse, index: number, ratio?: string): Frame {
  if (!courseArtSource(course, 'poster')?.titled) {
    const frame = FRAMES[index % FRAMES.length]!;
    return { shape: 'landscape', style: frameVars(frame.pos, frame.zoom, ratio) };
  }
  const zoom = 1.2 + (index % 3) * 0.15;
  const visible = Math.min(1, heightPerWidth(ratio) / 1.5) / zoom;
  const y = Math.min(1, POSTER_TITLE_END / (1 - visible));
  const x = POSTER_X[index % POSTER_X.length]!;
  return { shape: 'poster', style: frameVars(`${x}% ${Math.round(y * 100)}%`, zoom, ratio) };
}

function categoryOf(course: Pick<LearningCourseSummary, 'slug'>): string {
  return courseExtras(course.slug).category ?? 'อื่น ๆ';
}

function percentOf(course: LearningCourseSummary): number | null {
  return course.access.allowed ? (course.progress?.percent ?? 0) : null;
}

function matches(query: string, ...texts: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLocaleLowerCase('th');
  if (!needle) return true;
  return texts.some((text) => text?.toLocaleLowerCase('th').includes(needle));
}

/** A course or lesson picture in its frame. */
function Shot({
  course,
  frame,
  children,
}: {
  course: ArtCourse;
  frame: Frame;
  children?: ReactNode;
}) {
  return (
    <span className="gal-shot" style={frame.style}>
      <CourseImage course={course} shape={frame.shape} />
      {children}
    </span>
  );
}

/** A lesson picture: a numbered tile in the variant's shape, so lessons never repeat one
 * crop of the course art. */
function LessonShot({
  course,
  number,
  lesson,
  ratio,
  children,
}: {
  course: ArtCourse;
  number: number;
  lesson?: Pick<CourseLesson, 'id' | 'content'> | undefined;
  ratio?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <span
      className="gal-shot is-number"
      style={{ '--gal-ratio': ratio ?? '16 / 9' } as CSSProperties}
    >
      <LessonTile
        course={course}
        number={number}
        lesson={lesson}
        shape={ratio === '1 / 1' ? 'square' : ratio === '4 / 5' ? 'portrait' : 'landscape'}
      />
      {children}
    </span>
  );
}

/* ---------- home: filters ---------- */

function Filters({
  categories,
  category,
  onCategory,
  query,
  onQuery,
  count,
}: {
  categories: string[];
  category: string;
  onCategory: (value: string) => void;
  query: string;
  onQuery: (value: string) => void;
  count: number;
}) {
  const searchId = useId();
  return (
    <div className="gal-filters">
      <div className="gal-chips" role="group" aria-label="กรองตามหมวด">
        {['ทั้งหมด', ...categories].map((item) => (
          <button
            key={item}
            type="button"
            className="gal-chip"
            aria-pressed={category === item}
            onClick={() => onCategory(item)}
          >
            {item}
          </button>
        ))}
      </div>
      <label className="gal-search" htmlFor={searchId}>
        <span className="sr-only">ค้นหาคอร์สและบทเรียน</span>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
          <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <input
          id={searchId}
          type="search"
          value={query}
          placeholder="ค้นหาคอร์สหรือบทเรียน"
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      <p className="gal-count" aria-live="polite">
        {count} รายการ
      </p>
    </div>
  );
}

/* ---------- home: tiles ---------- */

/** D1 uses posters, D4's tall tiles too; D2 squares use a designed poster when there is one. */
function courseShape(course: ArtCourse, grid: Grid, tall: boolean): Shape {
  if (grid === 'masonry' || tall) return 'poster';
  if (grid === 'tiles' && courseArtSource(course, 'poster')?.titled) return 'poster';
  return 'landscape';
}

function CourseCard({
  course,
  grid,
  index,
  onOpen,
  className = '',
}: {
  course: LearningCourseSummary;
  grid: Grid;
  index: number;
  onOpen: HomeProps['onOpen'];
  className?: string;
}) {
  const shape = courseShape(course, grid, className.includes('is-tall'));
  const titled = Boolean(courseArtSource(course, shape)?.titled);
  const percent = percentOf(course);
  const ratio = grid === 'masonry' ? '2 / 3' : grid === 'tiles' ? '1 / 1' : undefined;
  return (
    <article
      className={`gal-tile is-course ${className}`.trim()}
      data-titled={titled || undefined}
      data-locked={!course.access.allowed || undefined}
    >
      <a href={courseHref(course)} onClick={inApp(onOpen ? () => onOpen(course) : undefined)}>
        <Shot course={course} frame={courseFrame(course, shape, index, ratio)} />
        <span className="gal-caption">
          <small>{categoryOf(course)}</small>
          {/* D2 reveals text over the picture: never a second copy of a designed title. */}
          <strong className={grid === 'tiles' && titled ? 'sr-only' : undefined}>
            {course.title}
          </strong>
          <em>{courseStatus(course)}</em>
          {grid === 'tiles' && percent !== null && <ProgressRing percent={percent} size={40} />}
        </span>
      </a>
      {grid !== 'tiles' && percent !== null && percent > 0 && <ProgressBar percent={percent} />}
    </article>
  );
}

function LessonCard({
  item,
  ratio,
  onOpenLesson,
  className = '',
}: {
  item: LessonItem;
  ratio?: string | undefined;
  onOpenLesson: HomeProps['onOpenLesson'];
  className?: string;
}) {
  const { course, lesson } = item;
  return (
    <article className={`gal-tile is-lesson ${className}`.trim()}>
      <a
        href={lessonHref(course, lesson.id)}
        onClick={inApp(onOpenLesson ? () => onOpenLesson(course, lesson.id) : undefined)}
      >
        <LessonShot course={course} number={item.number} lesson={lesson} ratio={ratio} />
        <span className="gal-caption">
          <small>
            {course.title} · {formatMinutes(item.minutes)}
          </small>
          <strong>{lesson.title}</strong>
          {item.status === 'COMPLETED' && <em className="gal-done">✓ เรียนจบ</em>}
          {item.status === 'IN_PROGRESS' && <em className="gal-doing">กำลังเรียน</em>}
        </span>
      </a>
    </article>
  );
}

function Empty({ onReset }: { onReset: () => void }) {
  return (
    <div className="gal-empty" role="status">
      <p>ไม่พบคอร์สหรือบทเรียนที่ตรงกับตัวกรอง</p>
      <button type="button" className="gal-chip" onClick={onReset}>
        ล้างตัวกรอง
      </button>
    </div>
  );
}

/* ---------- D3 lookbook ---------- */

function Lookbook({
  courses,
  onOpen,
  onContinue,
}: {
  courses: LearningCourseSummary[];
  onOpen: HomeProps['onOpen'];
  onContinue: HomeProps['onContinue'];
}) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const current = Math.min(active, Math.max(0, courses.length - 1));
  const go = (index: number) => {
    const element = track.current;
    if (!element) return;
    const target = Math.max(0, Math.min(courses.length - 1, index));
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    element.scrollTo({ left: target * element.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
    setActive(target);
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') go(current + 1);
    else if (event.key === 'ArrowLeft') go(current - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(courses.length - 1);
    else return;
    event.preventDefault();
  };
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    <section className="gal-lookbook" aria-roledescription="carousel" aria-label="ลุคบุ๊กคอร์ส">
      <div
        ref={track}
        className="gal-look-track"
        tabIndex={0}
        aria-label="เลื่อนดูคอร์ส ใช้ปุ่มลูกศรซ้ายและขวา"
        onKeyDown={onKey}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (element.clientWidth) setActive(Math.round(element.scrollLeft / element.clientWidth));
        }}
      >
        {courses.map((course, index) => {
          const percent = percentOf(course);
          const extras = courseExtras(course.slug);
          return (
            <article
              key={course.id}
              className="gal-slide"
              aria-roledescription="slide"
              aria-label={`${index + 1} จาก ${courses.length}`}
              data-titled={courseArtSource(course, 'landscape')?.titled || undefined}
            >
              <CourseImage
                course={course}
                shape="landscape"
                className="gal-slide-art"
                eager={index === 0}
              />
              <div className="gal-slide-text">
                <p className="gal-slide-index">
                  {pad(index + 1)} <span>/ {pad(courses.length)}</span>
                </p>
                <p className="gal-slide-kicker">
                  {categoryOf(course)}
                  {extras.level && ` · ${extras.level}`}
                </p>
                <h2 className={hasTitledArt(course, 'landscape') ? 'sr-only' : undefined}>
                  {course.title}
                </h2>
                {course.subtitle && <p className="gal-slide-sub">{course.subtitle}</p>}
                {percent !== null && percent > 0 && (
                  <div className="gal-slide-progress">
                    <ProgressBar percent={percent} />
                    <span>เรียนแล้ว {percent}%</span>
                  </div>
                )}
                <div className="gal-slide-actions">
                  {course.access.allowed && (
                    <button
                      type="button"
                      className="gal-primary"
                      onClick={() => onContinue?.(course)}
                    >
                      {course.progress?.percent ? 'เรียนต่อ' : 'เริ่มเรียน'}
                    </button>
                  )}
                  <a
                    className="gal-secondary"
                    href={courseHref(course)}
                    onClick={inApp(onOpen ? () => onOpen(course) : undefined)}
                  >
                    {course.access.allowed ? 'ดูคอร์ส' : 'ดูรายละเอียด'}
                  </a>
                </div>
              </div>
            </article>
          );
        })}
      </div>
      <div className="gal-look-nav">
        <button
          type="button"
          aria-label="คอร์สก่อนหน้า"
          disabled={current === 0}
          onClick={() => go(current - 1)}
        >
          ←
        </button>
        <span aria-live="polite">
          {current + 1} / {courses.length}
        </span>
        <button
          type="button"
          aria-label="คอร์สถัดไป"
          disabled={current >= courses.length - 1}
          onClick={() => go(current + 1)}
        >
          →
        </button>
      </div>
    </section>
  );
}

/* ---------- D4 bento stats ---------- */

function BentoStats({
  course,
  items,
  onOpenLesson,
}: {
  course: LearningCourseSummary;
  items: LessonItem[];
  onOpenLesson: HomeProps['onOpenLesson'];
}) {
  const own = items.filter((item) => item.course.slug === course.slug);
  const nextId = course.progress?.continueLessonId;
  const next =
    own.find((item) => item.lesson.id === nextId) ??
    own.find((item) => item.status !== 'COMPLETED');
  const done = items.filter((item) => item.status === 'COMPLETED').length;
  const percent = course.progress?.percent ?? 0;
  return (
    <>
      <section className="gal-tile gal-stat is-percent" aria-label="ความคืบหน้า">
        <small>เรียนแล้ว</small>
        <strong>{percent}%</strong>
        <ProgressBar percent={percent} />
        <span>{course.title}</span>
      </section>
      <section className="gal-tile gal-stat is-next" aria-label="บทถัดไป">
        <small>บทถัดไป</small>
        {next ? (
          <a
            href={lessonHref(course, next.lesson.id)}
            onClick={inApp(onOpenLesson ? () => onOpenLesson(course, next.lesson.id) : undefined)}
          >
            <strong>{next.lesson.title}</strong>
            <span>
              บทที่ {next.number} · {formatMinutes(next.minutes)} →
            </span>
          </a>
        ) : (
          <strong>เรียนครบแล้ว</strong>
        )}
      </section>
      <section className="gal-tile gal-stat is-done" aria-label="บทเรียนที่เรียนจบ">
        <small>เรียนจบ</small>
        <strong>
          {done}
          <span> / {items.length} บท</span>
        </strong>
      </section>
    </>
  );
}

/* ---------- home ---------- */

export function GalleryHome(props: HomeProps) {
  const { catalog, trees, status, structure, onOpen, onContinue, onOpenLesson } = props;
  const courses = allCourses(catalog);
  const items = useMemo(() => lessonItems(catalog, trees), [catalog, trees]);
  const [category, setCategory] = useState('ทั้งหมด');
  const [query, setQuery] = useState('');
  const grid = structure.grid;

  if (status === 'loading' && !courses.length) {
    return (
      <p className="kit-page" role="status">
        กำลังโหลดแกลเลอรี…
      </p>
    );
  }
  if (!courses.length) {
    return (
      <section className="kit-page kit-empty">
        <h1>แกลเลอรียังว่าง</h1>
        <p>เมื่อร้านเผยแพร่คอร์สแรก ภาพคอร์สจะขึ้นที่นี่</p>
      </section>
    );
  }

  const categories = [...new Set(courses.map(categoryOf))];
  const inCategory = (course: LearningCourseSummary) =>
    category === 'ทั้งหมด' || categoryOf(course) === category;
  const shownCourses = courses.filter(
    (course) => inCategory(course) && matches(query, course.title, course.subtitle),
  );
  const shownLessons = items.filter(
    (item) => inCategory(item.course) && matches(query, item.lesson.title, item.course.title),
  );
  const count = shownCourses.length + shownLessons.length;
  const reset = () => {
    setCategory('ทั้งหมด');
    setQuery('');
  };
  const featured = featuredCourse(catalog);
  const lessonCards = (ratio: (index: number) => string | undefined, size?: string) =>
    shownLessons.map((item, index) => (
      <LessonCard
        key={`${item.course.slug}-${item.lesson.id}`}
        item={item}
        ratio={ratio(index)}
        onOpenLesson={onOpenLesson}
        className={size && index % 3 === 0 ? size : ''}
      />
    ));

  return (
    <div className={`gal-home gal-v-${grid}`}>
      <header className="gal-intro">
        <h1>{grid === 'slides' ? 'ลุคบุ๊ก' : 'แกลเลอรีคอร์ส'}</h1>
        <p>เลือกจากภาพ แล้วเปิดบทเรียนได้ทันที</p>
      </header>
      <Filters
        categories={categories}
        category={category}
        onCategory={setCategory}
        query={query}
        onQuery={setQuery}
        count={count}
      />
      {count === 0 && <Empty onReset={reset} />}

      {grid === 'slides' ? (
        <>
          {shownCourses.length > 0 && (
            <Lookbook courses={shownCourses} onOpen={onOpen} onContinue={onContinue} />
          )}
          {shownLessons.length > 0 && (
            <section className="gal-section" aria-labelledby="gal-lessons-title">
              <h2 id="gal-lessons-title">บทเรียน</h2>
              <div className="gal-grid is-lessons">{lessonCards(() => '4 / 3')}</div>
            </section>
          )}
        </>
      ) : grid === 'bento' ? (
        count > 0 && (
          <div className="gal-bento">
            {featured?.access.allowed && shownCourses.includes(featured) && (
              <CourseCard
                course={featured}
                grid={grid}
                index={0}
                onOpen={onOpen}
                className="is-big"
              />
            )}
            {featured?.access.allowed && (
              <BentoStats course={featured} items={items} onOpenLesson={onOpenLesson} />
            )}
            {shownCourses
              .filter((course) => course !== featured || !featured.access.allowed)
              .map((course, index) => (
                <CourseCard
                  key={course.id}
                  course={course}
                  grid={grid}
                  index={index + 1}
                  onOpen={onOpen}
                  className="is-tall"
                />
              ))}
            {lessonCards(() => undefined, 'is-wide')}
          </div>
        )
      ) : (
        count > 0 && (
          <div className={`gal-grid is-${grid}`}>
            {shownCourses.map((course, index) => (
              <CourseCard
                key={course.id}
                course={course}
                grid={grid}
                index={index}
                onOpen={onOpen}
              />
            ))}
            {lessonCards((index) =>
              grid === 'masonry' ? MASONRY_RATIOS[index % MASONRY_RATIOS.length] : '1 / 1',
            )}
          </div>
        )
      )}
    </div>
  );
}

/* ---------- course page: big cover, then a picture per lesson ---------- */

export function GalleryCoursePage({
  course,
  progress,
  structure,
  onBack,
  onStart,
}: CoursePageProps) {
  const facts = courseFacts(course, progress);
  const extras = courseExtras(course.slug);
  const lessons = course.modules.flatMap((module) =>
    module.lessons.map((lesson) => ({ lesson, module })),
  );
  const grid = structure.grid;
  return (
    <SiteFrame className={`gal-detail family-D gal-v-${grid}`} header={{ nav: structure.nav }}>
      <div className="gal-cover">
        <CourseImage course={course} shape="landscape" className="gal-cover-art" eager />
      </div>
      <section className="gal-detail-head">
        <a className="gal-back" href="/" onClick={inApp(onBack)}>
          ← แกลเลอรี
        </a>
        <p className="gal-kicker">
          {extras.category ?? 'คอร์สออนไลน์'}
          {extras.level && ` · ${extras.level}`}
        </p>
        <h1 className={hasTitledArt(course, 'landscape') ? 'sr-only' : undefined}>
          {course.title}
        </h1>
        {course.subtitle && <p className="gal-sub">{course.subtitle}</p>}
        <p className="gal-meta">
          <span>{facts.lessons} บท</span>
          <span>{formatMinutes(facts.minutes)}</span>
          <span>{facts.modules} หมวด</span>
        </p>
        {facts.percent > 0 && (
          <div className="gal-detail-progress">
            <ProgressBar percent={facts.percent} />
            <span>เรียนแล้ว {facts.percent}%</span>
          </div>
        )}
        <div className="gal-actions">
          <button
            type="button"
            className="gal-primary"
            disabled={!facts.startLessonId}
            onClick={() => onStart(facts.startLessonId)}
          >
            {startLabel(facts)}
          </button>
          <SaveButton courseSlug={course.slug} title={course.title} />
        </div>
        {course.description && <p className="gal-description">{course.description}</p>}
      </section>

      <section className="gal-section" aria-labelledby="gal-course-lessons">
        <h2 id="gal-course-lessons">บทเรียน {lessons.length} บท</h2>
        <ol className={`gal-lesson-grid is-${grid}`}>
          {lessons.map(({ lesson, module }, index) => {
            const status = lessonStatusOf(progress, lesson.id);
            const minutes = lessonMinutes(
              lesson,
              progress?.lessons.find((item) => item.lessonId === lesson.id),
            );
            return (
              <li key={lesson.id} className={lesson.id === facts.startLessonId ? 'is-next' : ''}>
                <button type="button" className="gal-lesson" onClick={() => onStart(lesson.id)}>
                  <LessonShot
                    course={course}
                    number={index + 1}
                    lesson={lesson}
                    ratio={
                      grid === 'masonry'
                        ? MASONRY_RATIOS[index % MASONRY_RATIOS.length]
                        : grid === 'tiles'
                          ? '1 / 1'
                          : undefined
                    }
                  />
                  <span className="gal-caption">
                    <small>
                      {module.title} · {formatMinutes(minutes)}
                    </small>
                    <strong>{lesson.title}</strong>
                    {status === 'COMPLETED' && <em className="gal-done">✓ เรียนจบ</em>}
                    {status === 'IN_PROGRESS' && <em className="gal-doing">กำลังเรียน</em>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </section>
      <CourseExtrasSections slug={course.slug} className="kit-extras gal-extras" />
    </SiteFrame>
  );
}

/* ---------- classroom: media viewer, filmstrip and slide-over notes ---------- */

/** How each D template moves between lessons: a filmstrip (D1), a grid of lesson tiles (D2),
 * one full-bleed slide per lesson (D3) or a bento of clip, notes and next lesson (D4). */
export type ViewerLayout = 'film' | 'tiles' | 'slide' | 'bento';

export function viewerLayout(structure: ClassroomProps['structure']): ViewerLayout {
  if (structure.grid === 'tiles') return 'tiles';
  if (structure.grid === 'slides') return 'slide';
  if (structure.grid === 'bento') return 'bento';
  return 'film';
}

export function GalleryClassroom({
  course,
  initialLessonId,
  structure,
  onBack,
  onOpenStudio,
  onLessonChange,
  previewMode = false,
}: ClassroomProps) {
  const session = useLessonSession({ course, initialLessonId, previewMode, onLessonChange });
  const { lesson, lessons, activeIndex, previous, next, selectLesson, statusOf } = session;
  const layout = viewerLayout(structure);
  const [notesChoice, setNotesChoice] = useState<boolean | null>(null);
  const strip = useRef<HTMLOListElement>(null);
  const notesId = useId();
  // Reading lessons open with their notes; video lessons open with the viewer clear. The bento
  // keeps its notes in a tile, so it never opens the slide-over.
  const notesOpen = layout !== 'bento' && (notesChoice ?? !lesson?.videoMediaId);

  useEffect(() => {
    const current = strip.current?.querySelector<HTMLElement>('[aria-current="true"]');
    current?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [activeIndex]);

  useEffect(() => {
    if (!notesOpen) return;
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setNotesChoice(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [notesOpen]);

  if (!lesson) return <EmptyClassroom onBack={onBack} />;
  const arrow = (direction: 'prev' | 'next') => {
    const target = direction === 'prev' ? previous : next;
    return (
      <button
        type="button"
        className={`gal-arrow is-${direction}`}
        aria-label={
          target
            ? `${direction === 'prev' ? 'บทก่อนหน้า' : 'บทถัดไป'}: ${target.title}`
            : direction === 'prev'
              ? 'บทแรกแล้ว'
              : 'บทสุดท้ายแล้ว'
        }
        disabled={!target}
        onClick={() => target && selectLesson(target.id)}
      >
        {direction === 'prev' ? '‹' : '›'}
      </button>
    );
  };
  const stage = (
    <LessonStage
      session={session}
      course={course}
      className="gal-stage"
      stillNote="บทนี้เป็นบทอ่าน เปิดโน้ตบทเรียนเพื่ออ่านเนื้อหา"
      still={<Shot course={course} frame={lessonFrame(course, activeIndex + 1, '16 / 9')} />}
    />
  );
  const tileFor = (
    item: (typeof lessons)[number],
    index: number,
    shape: 'landscape' | 'square',
  ) => (
    <LessonTile
      course={course}
      number={index + 1}
      lesson={item}
      previewMode={previewMode}
      shape={shape}
      label=""
    />
  );
  const lessonButtons = (shape: 'landscape' | 'square') =>
    lessons.map((item, index) => (
      <li key={item.id}>
        <button
          type="button"
          aria-current={item.id === lesson.id ? 'true' : undefined}
          onClick={() => selectLesson(item.id)}
        >
          {tileFor(item, index, shape)}
          <span className="gal-film-text">
            <small>{index + 1}</small> {item.title}
          </span>
          {statusOf(item.id) === 'COMPLETED' && (
            <span className="gal-film-done" aria-label="เรียนจบแล้ว">
              ✓
            </span>
          )}
        </button>
      </li>
    ));

  let main: ReactNode;
  if (layout === 'bento') {
    main = (
      <div className="gal-bento-room">
        <section className="gal-bento-tile is-clip" aria-label="คลิปบทเรียน">
          {stage}
          <div className="gal-bento-caption">
            <p>บทที่ {activeIndex + 1}</p>
            <h1>{lesson.title}</h1>
          </div>
        </section>
        <section className="gal-bento-tile is-notes" aria-labelledby="gal-bento-notes">
          <h2 id="gal-bento-notes">โน้ตบทเรียน</h2>
          <LessonText session={session} course={course} previewMode={previewMode} />
        </section>
        <section className="gal-bento-tile is-next" aria-label="บทถัดไป">
          {next ? (
            <button type="button" onClick={() => selectLesson(next.id)}>
              {tileFor(next, activeIndex + 1, 'landscape')}
              <small>บทถัดไป · บทที่ {activeIndex + 2}</small>
              <strong>{next.title}</strong>
            </button>
          ) : (
            <p>
              <small>บทสุดท้ายแล้ว</small>
              <strong>เรียนครบทุกบทในคอร์สนี้</strong>
            </p>
          )}
        </section>
        <nav className="gal-bento-tile is-lessons" aria-label="บทเรียนทั้งหมด">
          <h2>บทเรียนทั้งหมด</h2>
          <ol ref={strip}>{lessonButtons('square')}</ol>
        </nav>
      </div>
    );
  } else if (layout === 'slide') {
    main = (
      <section className="gal-slide-view" aria-label={`บทที่ ${activeIndex + 1}`}>
        <div className="gal-slide-frame">
          {stage}
          <div className="gal-slide-arrows">
            {arrow('prev')}
            {arrow('next')}
          </div>
        </div>
        {/* Title and dots sit under the clip, never over the picture or its controls. */}
        <div className="gal-slide-bar">
          <div className="gal-slide-caption">
            <p>
              บทที่ {activeIndex + 1} / {lessons.length}
            </p>
            <h1>{lesson.title}</h1>
          </div>
          <nav className="gal-slide-dots" aria-label="บทเรียนทั้งหมด">
            {lessons.map((item, index) => (
              <button
                key={item.id}
                type="button"
                aria-label={`บทที่ ${index + 1}: ${item.title}`}
                aria-current={item.id === lesson.id ? 'true' : undefined}
                data-done={statusOf(item.id) === 'COMPLETED' || undefined}
                onClick={() => selectLesson(item.id)}
              />
            ))}
          </nav>
        </div>
      </section>
    );
  } else {
    main = (
      <>
        <div className="gal-viewer-stage">
          {arrow('prev')}
          {stage}
          {arrow('next')}
        </div>
        <div className="gal-viewer-caption">
          <p>บทที่ {activeIndex + 1}</p>
          <h1>{lesson.title}</h1>
        </div>
        <nav
          className={layout === 'tiles' ? 'gal-lesson-tiles' : 'gal-filmstrip'}
          aria-label="บทเรียนทั้งหมด"
        >
          {layout === 'tiles' && <h2>บทเรียนทั้งหมด</h2>}
          <ol ref={strip}>{lessonButtons(layout === 'tiles' ? 'square' : 'landscape')}</ol>
        </nav>
      </>
    );
  }

  return (
    <div
      className={`gal-viewer-page family-D is-${layout}`}
      data-layout={layout}
      data-notes={notesOpen || undefined}
      data-preview={previewMode || undefined}
    >
      <header className="gal-viewer-bar">
        <button type="button" className="gal-viewer-back" onClick={onBack}>
          ← <span>{course.title}</span>
        </button>
        <span className="gal-viewer-count">
          บทที่ {activeIndex + 1} / {lessons.length}
        </span>
        {layout !== 'bento' && (
          <button
            type="button"
            className="gal-notes-toggle"
            aria-expanded={notesOpen}
            aria-controls={notesId}
            onClick={() => setNotesChoice(!notesOpen)}
          >
            {notesOpen ? 'ซ่อนโน้ต' : 'โน้ตบทเรียน'}
          </button>
        )}
        <CompleteButton session={session} />
      </header>
      <main className="gal-viewer-main" id="main-content">
        <LessonNotices session={session} previewMode={previewMode} onOpenStudio={onOpenStudio} />
        {main}
      </main>
      {layout !== 'bento' && (
        <aside id={notesId} className="gal-notes" hidden={!notesOpen} aria-label="โน้ตบทเรียน">
          <div className="gal-notes-head">
            <h2>โน้ตบทเรียน</h2>
            <button
              type="button"
              className="gal-notes-close"
              aria-label="ปิดโน้ตบทเรียน"
              onClick={() => setNotesChoice(false)}
            >
              ×
            </button>
          </div>
          <LessonText session={session} course={course} previewMode={previewMode} />
          <LessonPager session={session} />
        </aside>
      )}
    </div>
  );
}

export const galleryKit: FamilyKit = {
  Home: GalleryHome,
  CoursePage: GalleryCoursePage,
  Classroom: GalleryClassroom,
};
