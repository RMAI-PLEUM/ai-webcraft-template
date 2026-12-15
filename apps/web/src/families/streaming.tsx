import type { LearningCourseSummary } from '@lms/contracts';
import { shop, type ThemeStructure } from '@lms/shop';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { courseExtras, formatMinutes, lessonMinutes } from '../course-art';
import { InstructorCard } from '../InstructorCard';
import { useLessonSession } from '../lesson-session';
import { SaveButton } from '../site-pages';
import { SiteFrame } from '../SiteFrame';
import { allCourses, featuredCourse } from '../use-catalog';
import {
  continueHref,
  courseFacts,
  courseHref,
  CourseExtrasSections,
  CourseImage,
  hasTitledArt,
  LessonTile as NumberTile,
  courseStatus,
  inApp,
  lessonHref,
  lessonItems,
  lessonStatusOf,
  newestLessons,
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
  LessonStage,
  LessonText,
} from './lesson-parts';

/*
 * A: สตรีมมิ่ง. Dark, cinematic, browse by rows.
 * A1 billboard hero + 16:9 rows, A2 split hero + 2:3 poster rows, A3 icon rail + ranked
 * row, A4 carousel hero + 4-column grid.
 */

type Progress = ThemeStructure['progress'];

function PlayIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
      <path d="M7 4.5v15l12-7.5-12-7.5Z" fill="currentColor" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.01" />
    </svg>
  );
}

function percentOf(course: LearningCourseSummary): number | null {
  return course.access.allowed ? (course.progress?.percent ?? 0) : null;
}

/** Hero buttons: continue (or details for a locked course) and details. */
function HeroActions({
  course,
  onOpen,
  onContinue,
}: {
  course: LearningCourseSummary;
  onOpen: HomeProps['onOpen'];
  onContinue: HomeProps['onContinue'];
}) {
  const owned = course.access.allowed;
  const started = (course.progress?.percent ?? 0) > 0;
  return (
    <div className="stream-actions">
      <a
        className="stream-play"
        href={continueHref(course)}
        onClick={inApp(onContinue ? () => onContinue(course) : undefined)}
      >
        <PlayIcon />
        {owned ? (started ? 'เรียนต่อ' : 'เริ่มเรียน') : 'ดูตัวอย่าง'}
      </a>
      <a
        className="stream-more"
        href={courseHref(course)}
        onClick={inApp(onOpen ? () => onOpen(course) : undefined)}
      >
        <InfoIcon />
        รายละเอียด
      </a>
    </div>
  );
}

function HeroText({
  course,
  eyebrow,
  as: Heading = 'h1',
  titled = false,
}: {
  course: LearningCourseSummary;
  eyebrow: string;
  as?: 'h1' | 'h2';
  /** The art beside or behind already shows the title, so the heading is for screen readers. */
  titled?: boolean;
}) {
  const extras = courseExtras(course.slug);
  const percent = percentOf(course);
  return (
    <>
      <p className="stream-eyebrow">
        <span>{shop.shortName}</span> {eyebrow}
        {extras.category && <em>{extras.category}</em>}
      </p>
      <Heading className={titled ? 'sr-only' : 'stream-hero-title'}>{course.title}</Heading>
      {course.subtitle && <p className="stream-hero-sub">{course.subtitle}</p>}
      {percent !== null && percent > 0 && (
        <div className="stream-hero-progress">
          <ProgressBar percent={percent} />
          <span>เรียนแล้ว {percent}%</span>
        </div>
      )}
    </>
  );
}

function Billboard({ course, onOpen, onContinue }: { course: LearningCourseSummary } & HomeProps) {
  const titled = hasTitledArt(course, 'landscape');
  return (
    <section className="stream-billboard" data-titled={titled || undefined}>
      <CourseImage course={course} shape="landscape" className="stream-billboard-art" eager />
      <div className="stream-billboard-text">
        <HeroText course={course} eyebrow="คอร์สแนะนำ" titled={titled} />
        <HeroActions course={course} onOpen={onOpen} onContinue={onContinue} />
      </div>
    </section>
  );
}

function SplitHero({ course, onOpen, onContinue }: { course: LearningCourseSummary } & HomeProps) {
  const titled = hasTitledArt(course, 'landscape');
  return (
    <section className="stream-split" data-titled={titled || undefined}>
      <div className="stream-split-text">
        <HeroText course={course} eyebrow="เรียนต่อจากครั้งก่อน" titled={titled} />
        <HeroActions course={course} onOpen={onOpen} onContinue={onContinue} />
      </div>
      <CourseImage course={course} shape="landscape" className="stream-split-art" eager />
    </section>
  );
}

/** Spotlight carousel: arrows, dots and a pause button; it never moves on its own for
 * people who prefer reduced motion. */
function Carousel({
  courses,
  onOpen,
  onContinue,
}: { courses: LearningCourseSummary[] } & HomeProps) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const count = courses.length;
  useEffect(() => {
    if (paused || hovered || count < 2) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % count), 7000);
    return () => window.clearInterval(timer);
  }, [paused, hovered, count]);
  const course = courses[index % Math.max(count, 1)];
  if (!course) return null;
  const go = (step: number) => setIndex((current) => (current + step + count) % count);
  const titled = hasTitledArt(course, 'landscape');
  return (
    <section
      className="stream-carousel"
      aria-roledescription="carousel"
      aria-label="คอร์สเด่น"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
    >
      <div
        className="stream-carousel-slide"
        key={course.id}
        role="group"
        aria-roledescription="slide"
        aria-label={`${index + 1} จาก ${count}`}
        data-titled={titled || undefined}
      >
        <CourseImage course={course} shape="landscape" className="stream-carousel-art" eager />
        <div className="stream-carousel-text">
          <HeroText course={course} eyebrow="สปอตไลต์" titled={titled} />
          <HeroActions course={course} onOpen={onOpen} onContinue={onContinue} />
        </div>
      </div>
      <div className="stream-carousel-controls">
        <button
          type="button"
          className="stream-round"
          aria-label="คอร์สก่อนหน้า"
          onClick={() => go(-1)}
        >
          ‹
        </button>
        <button
          type="button"
          className="stream-round"
          aria-label="คอร์สถัดไป"
          onClick={() => go(1)}
        >
          ›
        </button>
        <button
          type="button"
          className="stream-pause"
          aria-pressed={paused}
          onClick={() => setPaused((value) => !value)}
        >
          {paused ? 'เล่นสไลด์' : 'หยุดสไลด์'}
        </button>
      </div>
      <div className="stream-thumbs" aria-label="เลือกคอร์ส">
        {courses.map((item, thumb) => (
          <button
            key={item.id}
            type="button"
            className="stream-thumb"
            aria-label={`ไปที่ ${item.title}`}
            aria-current={thumb === index || undefined}
            onClick={() => setIndex(thumb)}
          >
            <CourseImage course={item} shape="landscape" />
            <span aria-hidden="true">{item.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** A course tile in the variant's shape, with progress drawn the variant's way. */
function StreamTile({
  course,
  card,
  progress,
  onOpen,
  withProgress = false,
}: {
  course: LearningCourseSummary;
  card: ThemeStructure['card'];
  progress: Progress;
  onOpen: HomeProps['onOpen'];
  withProgress?: boolean;
}) {
  const shape = card === 'poster' ? 'poster' : 'landscape';
  const percent = percentOf(course);
  const showProgress = withProgress && percent !== null;
  return (
    <a
      className={`stream-tile stream-tile-${shape}`}
      href={courseHref(course)}
      onClick={inApp(onOpen ? () => onOpen(course) : undefined)}
      data-locked={!course.access.allowed || undefined}
    >
      <span className="stream-tile-frame">
        <CourseImage course={course} shape={shape} />
        {showProgress && progress === 'tile' && (
          <span className="stream-tile-bar">
            <ProgressBar percent={percent} />
          </span>
        )}
        {showProgress && progress === 'ring' && (
          <span className="stream-tile-ring">
            <ProgressRing percent={percent} size={40} />
          </span>
        )}
        {!course.access.allowed && <span className="stream-lock">ยังไม่ได้ลงทะเบียน</span>}
      </span>
      <span className="stream-tile-text">
        <strong>{course.title}</strong>
        <small>{courseStatus(course)}</small>
      </span>
      {showProgress && progress === 'bar' && <ProgressBar percent={percent} />}
    </a>
  );
}

function LessonTile({
  item,
  onOpenLesson,
}: {
  item: LessonItem;
  onOpenLesson: HomeProps['onOpenLesson'];
}) {
  return (
    <a
      className="stream-tile stream-tile-landscape stream-lesson-tile"
      href={lessonHref(item.course, item.lesson.id)}
      onClick={inApp(onOpenLesson ? () => onOpenLesson(item.course, item.lesson.id) : undefined)}
    >
      <span className="stream-tile-frame">
        <NumberTile course={item.course} number={item.number} lesson={item.lesson} label="ตอนที่" />
        {item.status === 'COMPLETED' && <span className="stream-done">ดูจบแล้ว</span>}
      </span>
      <span className="stream-tile-text">
        <strong>{item.lesson.title}</strong>
        <small>
          {item.course.title} · {formatMinutes(item.minutes)}
        </small>
      </span>
    </a>
  );
}

/** A horizontal snap row with scroll buttons (rows layouts) or a plain grid (A4). */
function Shelf({
  title,
  action,
  layout,
  shape,
  children,
}: {
  title: string;
  action?: ReactNode;
  layout: 'row' | 'grid';
  shape: 'poster' | 'landscape';
  children: ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const scroll = (direction: number) =>
    track.current?.scrollBy({
      left: direction * track.current.clientWidth * 0.85,
      behavior: 'smooth',
    });
  return (
    <section className={`stream-shelf is-${layout} is-${shape}`}>
      <div className="stream-shelf-head">
        <h2>{title}</h2>
        {action}
        {layout === 'row' && (
          <span className="stream-shelf-arrows">
            <button
              type="button"
              aria-label={`เลื่อน ${title} ไปทางซ้าย`}
              onClick={() => scroll(-1)}
            >
              ‹
            </button>
            <button type="button" aria-label={`เลื่อน ${title} ไปทางขวา`} onClick={() => scroll(1)}>
              ›
            </button>
          </span>
        )}
      </div>
      <div className="stream-track" ref={track}>
        {children}
      </div>
    </section>
  );
}

function RankedShelf({
  courses,
  onOpen,
}: {
  courses: LearningCourseSummary[];
  onOpen: HomeProps['onOpen'];
}) {
  const track = useRef<HTMLOListElement>(null);
  const scroll = (direction: number) =>
    track.current?.scrollBy({
      left: direction * track.current.clientWidth * 0.85,
      behavior: 'smooth',
    });
  return (
    <section className="stream-shelf is-row is-ranked">
      <div className="stream-shelf-head">
        <h2>คอร์สแนะนำ</h2>
        <span className="stream-shelf-arrows">
          <button type="button" aria-label="เลื่อน คอร์สแนะนำ ไปทางซ้าย" onClick={() => scroll(-1)}>
            ‹
          </button>
          <button type="button" aria-label="เลื่อน คอร์สแนะนำ ไปทางขวา" onClick={() => scroll(1)}>
            ›
          </button>
        </span>
      </div>
      <ol className="stream-track stream-ranked" ref={track}>
        {courses.slice(0, 10).map((course, index) => (
          <li key={course.id}>
            <a
              href={courseHref(course)}
              onClick={inApp(onOpen ? () => onOpen(course) : undefined)}
              aria-label={`${index + 1}. ${course.title}`}
            >
              <span className="stream-rank" aria-hidden="true">
                {index + 1}
              </span>
              <CourseImage course={course} shape="poster" />
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function StreamingHome(props: HomeProps) {
  const { catalog, trees, status, structure, onOpen, onOpenLesson } = props;
  const courses = allCourses(catalog);
  const featured = featuredCourse(catalog);
  const lessons = useMemo(() => newestLessons(lessonItems(catalog, trees)), [catalog, trees]);
  const inProgress = catalog.active.filter((course) => !course.progress?.currentRevisionCompleted);
  const layout = structure.grid === 'columns' ? 'grid' : 'row';
  const shape = structure.card === 'poster' ? 'poster' : 'landscape';
  // One course cannot be ranked: the home page opens with that course instead of a lone "1".
  const onlyOne = structure.grid === 'ranked' && courses.length === 1;
  const ranked = structure.grid === 'ranked' && !onlyOne;

  if (status === 'loading' && !courses.length) {
    return (
      <p className="kit-page" role="status">
        กำลังโหลดคอร์ส…
      </p>
    );
  }
  if (!courses.length || !featured) {
    return (
      <section className="kit-page kit-empty">
        <h1>ยังไม่มีคอร์ส</h1>
        <p>เมื่อร้านเผยแพร่คอร์สแรก คอร์สจะขึ้นที่นี่</p>
      </section>
    );
  }

  const tile = (course: LearningCourseSummary, withProgress = false) => (
    <StreamTile
      key={course.id}
      course={course}
      card={structure.card}
      progress={structure.progress}
      onOpen={onOpen}
      withProgress={withProgress}
    />
  );

  return (
    <div className={`stream-home stream-hero-${structure.hero} stream-grid-${structure.grid}`}>
      {structure.hero === 'billboard' && <Billboard course={featured} {...props} />}
      {(structure.hero === 'split' || onlyOne) && <SplitHero course={featured} {...props} />}
      {structure.hero === 'carousel' && <Carousel courses={courses} {...props} />}
      {onlyOne && (
        // One course: what it teaches and who teaches it, instead of a row with a single card.
        <div className="stream-only-course">
          <CourseExtrasSections slug={featured.slug} only={['outcomes', 'audience']} />
          <InstructorCard />
        </div>
      )}
      <div className="stream-shelves">
        {ranked && <RankedShelf courses={courses} onOpen={onOpen} />}
        {inProgress.length > 0 && (
          <Shelf title="เรียนต่อ" layout={layout} shape={shape}>
            {inProgress.map((course) => tile(course, true))}
          </Shelf>
        )}
        {!onlyOne && (
          <Shelf
            title="คอร์สทั้งหมด"
            layout={layout}
            shape={shape}
            action={
              <a className="stream-see-all" href="/courses">
                ดูทั้งหมด
              </a>
            }
          >
            {courses.map((course) => tile(course))}
          </Shelf>
        )}
        {lessons.length > 0 && (
          <Shelf title="บทเรียนใหม่" layout={layout} shape="landscape">
            {lessons.map((item) => (
              <LessonTile
                key={`${item.course.slug}-${item.lesson.id}`}
                item={item}
                onOpenLesson={onOpenLesson}
              />
            ))}
          </Shelf>
        )}
      </div>
    </div>
  );
}

/* ---------- course page: hero still, then a season-like episode list ---------- */

export function StreamingCoursePage({
  course,
  progress,
  structure,
  onBack,
  onStart,
}: CoursePageProps) {
  const facts = courseFacts(course, progress);
  const extras = courseExtras(course.slug);
  const [season, setSeason] = useState(() => {
    const current = course.modules.findIndex((module) =>
      module.lessons.some((lesson) => lesson.id === facts.startLessonId),
    );
    return Math.max(0, current);
  });
  const module = course.modules[season];
  const offset = course.modules
    .slice(0, season)
    .reduce((total, item) => total + item.lessons.length, 0);
  const titled = hasTitledArt(course, 'landscape');
  return (
    <SiteFrame className="stream-detail family-A" header={{ nav: structure.nav }}>
      <section className="stream-detail-hero" data-titled={titled || undefined}>
        <CourseImage course={course} shape="landscape" className="stream-billboard-art" eager />
        <div className="stream-billboard-text">
          <a className="stream-back" href="/" onClick={inApp(onBack)}>
            ← หน้าแรก
          </a>
          <p className="stream-eyebrow">
            <span>{shop.shortName}</span> {extras.category ?? 'คอร์สออนไลน์'}
            {extras.level && <em>{extras.level}</em>}
          </p>
          <h1 className={titled ? 'sr-only' : 'stream-hero-title'}>{course.title}</h1>
          {course.subtitle && <p className="stream-hero-sub">{course.subtitle}</p>}
          <p className="stream-meta">
            <span>{facts.modules} ซีซัน</span>
            <span>{facts.lessons} ตอน</span>
            <span>{formatMinutes(facts.minutes)}</span>
          </p>
          {facts.percent > 0 && (
            <div className="stream-hero-progress">
              <ProgressBar percent={facts.percent} />
              <span>เรียนแล้ว {facts.percent}%</span>
            </div>
          )}
          <div className="stream-actions">
            <button
              type="button"
              className="stream-play"
              disabled={!facts.startLessonId}
              onClick={() => onStart(facts.startLessonId)}
            >
              <PlayIcon />
              {startLabel(facts)}
            </button>
            <SaveButton courseSlug={course.slug} title={course.title} />
          </div>
        </div>
      </section>

      <div className="stream-detail-body">
        <section className="stream-episodes" aria-labelledby="stream-episodes-title">
          <div className="stream-episodes-head">
            <h2 id="stream-episodes-title">ตอนทั้งหมด</h2>
            {course.modules.length > 1 && (
              <label className="stream-season">
                <span className="sr-only">เลือกซีซัน</span>
                <select value={season} onChange={(event) => setSeason(Number(event.target.value))}>
                  {course.modules.map((item, index) => (
                    <option key={item.id} value={index}>
                      ซีซัน {index + 1}: {item.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {module?.description && <p className="stream-season-note">{module.description}</p>}
          <ol className="stream-episode-list">
            {module?.lessons.map((lesson, index) => {
              const state = lessonStatusOf(progress, lesson.id);
              const minutes = lessonMinutes(
                lesson,
                progress?.lessons.find((item) => item.lessonId === lesson.id),
              );
              return (
                <li key={lesson.id}>
                  <button
                    type="button"
                    className="stream-episode"
                    aria-current={lesson.id === facts.startLessonId ? 'step' : undefined}
                    onClick={() => onStart(lesson.id)}
                  >
                    <span className="stream-episode-number sr-only">{offset + index + 1}</span>
                    <span className="stream-episode-thumb">
                      <NumberTile
                        course={course}
                        number={offset + index + 1}
                        lesson={lesson}
                        label="ตอนที่"
                      />
                      <span className="stream-episode-play" aria-hidden="true">
                        <PlayIcon />
                      </span>
                      {state === 'COMPLETED' && <span className="stream-done">ดูจบแล้ว</span>}
                    </span>
                    <span className="stream-episode-text">
                      <span className="stream-episode-title">
                        <strong>{lesson.title}</strong>
                        <small>{formatMinutes(minutes)}</small>
                      </span>
                      {lesson.summary && (
                        <span className="stream-episode-summary">{lesson.summary}</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>

        <aside className="stream-about">
          <h2>เกี่ยวกับคอร์ส</h2>
          <p>{course.description}</p>
          <CourseExtrasSections slug={course.slug} />
          <p>
            <b>ผู้สอน</b> {shop.instructor.name} · {shop.instructor.title}
          </p>
        </aside>
      </div>
    </SiteFrame>
  );
}

/* ---------- classroom: theater mode ---------- */

/** How each A template lists the episodes around the player. */
export type TheaterLayout = 'list' | 'posters' | 'rail' | 'carousel';

export function theaterLayout(structure: ClassroomProps['structure']): TheaterLayout {
  if (structure.hero === 'split') return 'posters';
  if (structure.hero === 'none') return 'rail';
  if (structure.hero === 'carousel') return 'carousel';
  return 'list';
}

type Session = ReturnType<typeof useLessonSession>;

function EpisodeList({
  session,
  course,
  kind,
  previewMode,
}: {
  session: Session;
  course: ClassroomProps['course'];
  kind: 'mini' | 'posters' | 'rail' | 'carousel';
  previewMode: boolean;
}) {
  const { lesson, lessons, selectLesson, statusOf } = session;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (kind === 'mini') return;
    const current = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    current?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [kind, lesson?.id]);
  const scroll = (direction: number) =>
    list.current?.scrollBy({
      left: direction * list.current.clientWidth * 0.8,
      behavior: 'smooth',
    });
  const items = (
    <ol ref={list} className={`stream-${kind}-list`}>
      {lessons.map((item, index) => (
        <li key={item.id}>
          <button
            type="button"
            aria-current={item.id === lesson?.id ? 'true' : undefined}
            onClick={() => selectLesson(item.id)}
          >
            {kind === 'mini' ? (
              <span className="stream-mini-number">{index + 1}</span>
            ) : (
              <NumberTile
                course={course}
                number={index + 1}
                lesson={item}
                previewMode={previewMode}
                shape={kind === 'posters' ? 'portrait' : 'landscape'}
                label={kind === 'rail' ? '' : 'ตอนที่'}
              />
            )}
            <span className="stream-episode-name">{item.title}</span>
            {statusOf(item.id) === 'COMPLETED' && (
              <span className="stream-mini-done" aria-label="ดูจบแล้ว">
                ✓
              </span>
            )}
          </button>
        </li>
      ))}
    </ol>
  );
  if (kind !== 'carousel') return items;
  return (
    <nav className="stream-ep-carousel" aria-label="ตอนทั้งหมด">
      <button
        type="button"
        className="stream-carousel-arrow is-prev"
        aria-label="เลื่อนดูตอนก่อนหน้า"
        onClick={() => scroll(-1)}
      >
        ‹
      </button>
      {items}
      <button
        type="button"
        className="stream-carousel-arrow is-next"
        aria-label="เลื่อนดูตอนถัดไป"
        onClick={() => scroll(1)}
      >
        ›
      </button>
    </nav>
  );
}

function UpNext({
  session,
  course,
  previewMode,
}: {
  session: Session;
  course: ClassroomProps['course'];
  previewMode: boolean;
}) {
  const { next, activeIndex, selectLesson } = session;
  return next ? (
    <button type="button" className="stream-next-card" onClick={() => selectLesson(next.id)}>
      <small>ตอนถัดไป</small>
      <span className="stream-episode-thumb">
        <NumberTile
          course={course}
          number={activeIndex + 2}
          lesson={next}
          previewMode={previewMode}
          label="ตอนที่"
        />
        <span className="stream-episode-play" aria-hidden="true">
          <PlayIcon />
        </span>
      </span>
      <strong>{next.title}</strong>
    </button>
  ) : (
    <p className="stream-next-card is-last">ตอนสุดท้ายของคอร์สแล้ว</p>
  );
}

export function StreamingClassroom({
  course,
  initialLessonId,
  structure,
  onBack,
  onOpenStudio,
  onLessonChange,
  previewMode = false,
}: ClassroomProps) {
  const session = useLessonSession({ course, initialLessonId, previewMode, onLessonChange });
  const { lesson, lessons, activeIndex } = session;
  const layout = theaterLayout(structure);
  if (!lesson) return <EmptyClassroom onBack={onBack} />;
  const article = (
    <article className="stream-lesson">
      <p className="stream-eyebrow">
        <span>ตอนที่ {activeIndex + 1}</span>
        {!lesson.requiredForCompletion && <em>บทเรียนเสริม</em>}
      </p>
      <h1>{lesson.title}</h1>
      <LessonText session={session} course={course} previewMode={previewMode} />
    </article>
  );
  const bar = (
    <header className="stream-theater-bar">
      <button type="button" className="stream-theater-back" onClick={onBack}>
        ← <span>{course.title}</span>
      </button>
      <span className="stream-theater-count">
        ตอนที่ {activeIndex + 1} / {lessons.length}
      </span>
      <CompleteButton session={session} />
    </header>
  );
  const notices = (
    <LessonNotices session={session} previewMode={previewMode} onOpenStudio={onOpenStudio} />
  );
  const upNext = <UpNext session={session} course={course} previewMode={previewMode} />;

  if (layout === 'rail') {
    return (
      <div
        className="stream-theater family-A is-rail"
        data-layout={layout}
        data-preview={previewMode || undefined}
      >
        <aside className="stream-episode-rail" aria-label="ตอนทั้งหมด">
          <h2>ตอนทั้งหมด</h2>
          <EpisodeList session={session} course={course} kind="rail" previewMode={previewMode} />
        </aside>
        <div className="stream-rail-main">
          {bar}
          <LessonStage session={session} course={course} className="stream-stage" />
          <main className="stream-theater-body" id="main-content">
            {notices}
            <div className="stream-theater-grid is-single">
              {article}
              <aside className="stream-up-next" aria-label="ตอนต่อไป">
                {upNext}
              </aside>
            </div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`stream-theater family-A is-${layout}`}
      data-layout={layout}
      data-preview={previewMode || undefined}
    >
      {bar}
      <LessonStage session={session} course={course} className="stream-stage" />
      {layout === 'carousel' && (
        <EpisodeList session={session} course={course} kind="carousel" previewMode={previewMode} />
      )}
      <main className="stream-theater-body" id="main-content">
        {notices}
        {layout === 'posters' ? (
          <div className="stream-theater-grid is-posters">
            <aside className="stream-poster-column" aria-label="ตอนทั้งหมด">
              <h2>ตอนทั้งหมด</h2>
              <EpisodeList
                session={session}
                course={course}
                kind="posters"
                previewMode={previewMode}
              />
            </aside>
            {article}
          </div>
        ) : (
          <div className="stream-theater-grid">
            {article}
            <aside
              className="stream-up-next"
              aria-label={layout === 'carousel' ? 'ตอนต่อไป' : 'ตอนต่อไปและรายการตอน'}
            >
              {upNext}
              {layout === 'list' && (
                <>
                  <h2>ตอนทั้งหมด</h2>
                  <EpisodeList
                    session={session}
                    course={course}
                    kind="mini"
                    previewMode={previewMode}
                  />
                </>
              )}
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}

export const streamingKit: FamilyKit = {
  Home: StreamingHome,
  CoursePage: StreamingCoursePage,
  Classroom: StreamingClassroom,
};
