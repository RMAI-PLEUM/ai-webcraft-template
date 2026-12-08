import type { CourseTree, LearningCourseSummary } from '@lms/contracts';
import { shop } from '@lms/shop';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { courseExtras, formatMinutes, lessonMinutes, lessonPosterUrl } from '../course-art';
import { useLessonSession, type LessonSession } from '../lesson-session';
import { ProtectedVideo } from '../ProtectedVideo';
import { SaveButton } from '../site-pages';
import { SampleLabel, SiteFrame } from '../SiteFrame';
import { useModalFocus } from '../use-modal-focus';
import { allCourses, featuredCourse } from '../use-catalog';
import {
  continueHref,
  courseFacts,
  CourseExtrasSections,
  courseHref,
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
} from './kit';
import {
  CompleteButton,
  EmptyClassroom,
  LessonNotices,
  LessonStage,
  LessonText,
} from './lesson-parts';

/*
 * B: ตัวตนเป็นจุดเด่น (MasterClass-like). Instructor-led, premium and editorial.
 * B1 cinematic split hero + course rows, B2 a gallery of tall portrait cards under a
 * centred logo, B3 a 3-column chapter-card grid on warm paper, B4 a two-column magazine.
 */

function two(value: number): string {
  return String(value).padStart(2, '0');
}

function Portrait({ className = '' }: { className?: string }) {
  return (
    <figure className={`master-portrait ${className}`.trim()}>
      <img src={shop.instructor.portrait} alt={`ภาพของ ${shop.instructor.name}`} />
      <figcaption>
        <strong>{shop.instructor.name}</strong>
        <span>{shop.instructor.title}</span>
      </figcaption>
    </figure>
  );
}

/** The class trailer: the video of the course's first free-preview lesson, which any
 * signed-in member may watch. A course without one shows its cover and says so. */
type TrailerCourse = Pick<LearningCourseSummary, 'slug' | 'title' | 'thumbnailMediaId'> & {
  id?: string;
  access?: LearningCourseSummary['access'];
};

function TrailerButton({
  course,
  label = 'ดูตัวอย่างคลาส',
}: {
  course: TrailerCourse;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="master-trailer" onClick={() => setOpen(true)}>
        <span className="master-trailer-icon" aria-hidden="true">
          ▶
        </span>
        {label}
      </button>
      {open && <TrailerModal course={course} onClose={() => setOpen(false)} />}
    </>
  );
}

interface TrailerLesson {
  id: string;
  title: string;
}

interface PublicOutlineResponse {
  outline?: {
    modules?: Array<{
      lessons: Array<TrailerLesson & { freePreview: boolean; hasVideo: boolean }>;
    }>;
  };
}

/** The first free-preview lesson with a video in a `/api/public/courses/:slug/outline` body. */
export function trailerFromOutline(body: PublicOutlineResponse | null): TrailerLesson | null {
  const found = body?.outline?.modules
    ?.flatMap((module) => module.lessons)
    .find((item) => item.freePreview && item.hasVideo);
  return found ? { id: found.id, title: found.title } : null;
}

/** The first free-preview lesson with a video, from the course's public outline. */
function useTrailerLesson(slug: string): TrailerLesson | null | 'loading' {
  const [lesson, setLesson] = useState<TrailerLesson | null | 'loading'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/public/courses/${encodeURIComponent(slug)}/outline`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: PublicOutlineResponse | null) => setLesson(trailerFromOutline(body)))
      .catch(() => {
        if (!controller.signal.aborted) setLesson(null);
      });
    return () => controller.abort();
  }, [slug]);
  return lesson;
}

function TrailerModal({ course, onClose }: { course: TrailerCourse; onClose: () => void }) {
  const ref = useModalFocus(true, onClose);
  const trailer = useTrailerLesson(course.slug);
  return (
    <div className="master-modal-backdrop" role="presentation" onClick={onClose}>
      <section
        ref={ref}
        className="master-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="master-trailer-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="master-trailer-title">ตัวอย่างคลาส: {course.title}</h2>
          <button type="button" aria-label="ปิดตัวอย่าง" onClick={onClose}>
            ×
          </button>
        </header>
        {trailer && trailer !== 'loading' ? (
          <>
            <div className="master-modal-player">
              <ProtectedVideo
                courseSlug={course.slug}
                lessonId={trailer.id}
                title={`ตัวอย่างคลาส ${course.title}`}
                freePreview
                poster={lessonPosterUrl(course, null)}
              />
            </div>
            <p>ดูฟรี: {trailer.title} บทแรกของคลาสนี้</p>
          </>
        ) : (
          <>
            <div className="master-modal-player">
              <CourseImage course={course} shape="landscape" eager />
              {trailer === null && (
                <span className="master-modal-play" aria-hidden="true">
                  ▶
                </span>
              )}
            </div>
            <p>
              {trailer === 'loading'
                ? 'กำลังเตรียมตัวอย่างคลาส…'
                : 'คลาสนี้ยังไม่มีคลิปตัวอย่าง เปิดบทเรียนให้ดูฟรีได้ในระบบหลังบ้าน'}
            </p>
          </>
        )}
      </section>
    </div>
  );
}

/** The configured outcomes, or else the first lesson titles of the course. */
function Outcomes({
  slug,
  trees,
  title = 'สิ่งที่คุณจะได้เรียน',
}: {
  slug: string;
  trees: HomeProps['trees'];
  title?: string;
}) {
  const configured = courseExtras(slug).outcomes ?? [];
  const lessons =
    trees[slug]?.course.modules.flatMap((module) => module.lessons.map((lesson) => lesson.title)) ??
    [];
  const outcomes = (configured.length ? configured : lessons).slice(0, 4);
  if (!outcomes.length) return null;
  return (
    <section className="master-outcomes">
      <h2 className="master-label">{title}</h2>
      <ol>
        {outcomes.map((item, index) => (
          <li key={item}>
            <b>{two(index + 1)}</b>
            <span>{item}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function OpenLink({
  course,
  onOpen,
  children,
  className,
}: {
  course: LearningCourseSummary;
  onOpen: HomeProps['onOpen'];
  children: ReactNode;
  className: string;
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

function ContinueLink({
  course,
  onContinue,
}: {
  course: LearningCourseSummary;
  onContinue: HomeProps['onContinue'];
}) {
  const owned = course.access.allowed;
  const started = (course.progress?.percent ?? 0) > 0;
  return (
    <a
      className="master-primary"
      href={continueHref(course)}
      onClick={inApp(onContinue ? () => onContinue(course) : undefined)}
    >
      {owned ? (started ? 'เรียนต่อ' : 'เริ่มเรียน') : 'ดูรายละเอียดคลาส'}
    </a>
  );
}

function CourseProgress({
  course,
  ring = false,
}: {
  course: LearningCourseSummary;
  ring?: boolean;
}) {
  if (!course.access.allowed)
    return <small className="master-status">{courseStatus(course)}</small>;
  const percent = course.progress?.percent ?? 0;
  return ring ? (
    <ProgressRing percent={percent} size={40} />
  ) : (
    <span className="master-progress">
      <ProgressBar percent={percent} />
      <small>{courseStatus(course)}</small>
    </span>
  );
}

/* ---------- homes ---------- */

function CinematicHome({ catalog, trees, onOpen, onContinue }: HomeProps) {
  const courses = allCourses(catalog);
  const featured = featuredCourse(catalog)!;
  return (
    <div className="master-home master-cinematic">
      <section className="master-hero">
        <div className="master-hero-text">
          <p className="master-label">{shop.shopName} · มาสเตอร์คลาส</p>
          <h1>{featured.title}</h1>
          <p className="master-lede">{featured.subtitle ?? featured.description}</p>
          <p className="master-byline">
            สอนโดย <strong>{shop.instructor.name}</strong> · {shop.instructor.title}
          </p>
          <div className="master-actions">
            <ContinueLink course={featured} onContinue={onContinue} />
            <TrailerButton course={featured} />
          </div>
        </div>
        <Portrait className="master-hero-portrait" />
      </section>
      <div className="master-band">
        <Outcomes slug={featured.slug} trees={trees} />
      </div>
      <section className="master-section">
        <h2 className="master-label">คลาสทั้งหมด</h2>
        <ol className="master-rows">
          {courses.map((course, index) => (
            <li key={course.id}>
              <OpenLink course={course} onOpen={onOpen} className="master-row">
                <b className="master-row-number">{two(index + 1)}</b>
                <CourseImage course={course} shape="landscape" />
                <span className="master-row-text">
                  <strong>{course.title}</strong>
                  <small>{course.subtitle ?? course.description}</small>
                  <CourseProgress course={course} />
                </span>
                <span className="master-row-go" aria-hidden="true">
                  →
                </span>
              </OpenLink>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function GalleryHome({ catalog, trees, onOpen }: HomeProps) {
  const courses = allCourses(catalog);
  const featured = featuredCourse(catalog)!;
  return (
    <div className="master-home master-gallery">
      <header className="master-gallery-head">
        <p className="master-label">คลาสจากคนที่ทำจริง</p>
        <h1>เลือกคลาส แล้วเริ่มเรียนได้ทันที</h1>
        <TrailerButton course={featured} label="ดูตัวอย่างคลาสเด่น" />
      </header>
      <ul className="master-portraits">
        {courses.map((course) => (
          <li key={course.id}>
            <OpenLink course={course} onOpen={onOpen} className="master-portrait-card">
              <CourseImage course={course} shape="poster" />
              <span className="master-portrait-name">
                <small>{shop.instructor.name}</small>
                <strong>{course.title}</strong>
                <em>{courseStatus(course)}</em>
              </span>
              {course.access.allowed && (course.progress?.percent ?? 0) > 0 && (
                <span className="master-portrait-bar">
                  <ProgressBar percent={course.progress!.percent} />
                </span>
              )}
            </OpenLink>
          </li>
        ))}
      </ul>
      <div className="master-band">
        <Outcomes slug={featured.slug} trees={trees} />
      </div>
    </div>
  );
}

function ChaptersHome({ catalog, trees, onOpen, onOpenLesson, onContinue }: HomeProps) {
  const featured = featuredCourse(catalog)!;
  const chapters = useMemo(
    () => lessonItems(catalog, trees).filter((item) => item.course.slug === featured.slug),
    [catalog, trees, featured.slug],
  );
  const courses = allCourses(catalog);
  return (
    <div className="master-home master-chapters">
      <header className="master-chapters-head">
        <div>
          <p className="master-label">{featured.title}</p>
          <h1>บทเรียนทั้งหมดของคลาส</h1>
          <p className="master-byline">
            สอนโดย <strong>{shop.instructor.name}</strong>
          </p>
        </div>
        <div className="master-actions">
          <ContinueLink course={featured} onContinue={onContinue} />
          <TrailerButton course={featured} />
        </div>
      </header>
      {chapters.length > 0 ? (
        <ol className="master-chapter-grid">
          {chapters.map((item) => (
            <li key={item.lesson.id}>
              <a
                className="master-chapter"
                href={lessonHref(item.course, item.lesson.id)}
                onClick={inApp(
                  onOpenLesson ? () => onOpenLesson(item.course, item.lesson.id) : undefined,
                )}
                data-status={item.status}
              >
                <LessonTile
                  course={item.course}
                  number={item.number}
                  lesson={item.lesson}
                  label=""
                />
                <span className="master-chapter-text">
                  <small>บทที่ {two(item.number)}</small>
                  <strong>{item.lesson.title}</strong>
                  <em>
                    {formatMinutes(item.minutes)}
                    {item.status === 'COMPLETED' && ' · เรียนจบแล้ว'}
                  </em>
                </span>
              </a>
            </li>
          ))}
        </ol>
      ) : (
        <p className="kit-empty-line">บทเรียนจะขึ้นที่นี่เมื่อคุณมีคลาสที่เปิดเรียนแล้ว</p>
      )}
      <section className="master-section master-split">
        <Portrait />
        <div>
          <h2 className="master-label">รู้จักเรา</h2>
          <p className="master-bio">{shop.instructor.bio}</p>
          <Outcomes slug={featured.slug} trees={trees} />
        </div>
      </section>
      <section className="master-section">
        <h2 className="master-label">คลาสอื่นจากร้านนี้</h2>
        <ul className="master-course-cards">
          {courses.map((course) => (
            <li key={course.id}>
              <OpenLink course={course} onOpen={onOpen} className="master-course-card">
                <CourseImage course={course} shape="landscape" />
                <span>
                  <strong>{course.title}</strong>
                  <CourseProgress course={course} ring />
                </span>
              </OpenLink>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function MagazineHome({ catalog, trees, onOpen, onContinue }: HomeProps) {
  const courses = allCourses(catalog);
  const featured = featuredCourse(catalog)!;
  return (
    <div className="master-home master-magazine">
      <section className="master-quote-spread">
        <blockquote>
          <p>“{shop.instructor.bio}”</p>
          <footer>
            — {shop.instructor.name}, {shop.instructor.title}
          </footer>
        </blockquote>
        <div className="master-quote-side">
          <Portrait />
          <div className="master-actions">
            <ContinueLink course={featured} onContinue={onContinue} />
            <TrailerButton course={featured} />
          </div>
        </div>
      </section>
      <div className="master-magazine-body">
        <Outcomes slug={featured.slug} trees={trees} title="ในฉบับนี้คุณจะได้เรียน" />
        {courses.map((course, index) => (
          <article key={course.id} className={`master-feature${index % 2 ? ' is-flipped' : ''}`}>
            <CourseImage course={course} shape="landscape" />
            <div>
              <p className="master-label">
                {two(index + 1)} · {courseExtras(course.slug).category ?? 'คลาส'}
              </p>
              <h2 className={hasTitledArt(course, 'landscape') ? 'sr-only' : undefined}>
                {course.title}
              </h2>
              <p>{course.description}</p>
              <CourseProgress course={course} />
              <OpenLink course={course} onOpen={onOpen} className="master-read-more">
                อ่านต่อ →
              </OpenLink>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

export function InstructorHome(props: HomeProps) {
  const courses = allCourses(props.catalog);
  if (props.status === 'loading' && !courses.length)
    return (
      <p className="kit-page" role="status">
        กำลังโหลดคลาส…
      </p>
    );
  if (!courses.length)
    return (
      <section className="kit-page kit-empty">
        <h1>ยังไม่มีคลาส</h1>
        <p>เมื่อร้านเผยแพร่คลาสแรก คลาสจะขึ้นที่นี่</p>
      </section>
    );
  switch (props.structure.grid) {
    case 'portraits':
      return <GalleryHome {...props} />;
    case 'chapters':
      return <ChaptersHome {...props} />;
    case 'magazine':
      return <MagazineHome {...props} />;
    default:
      return <CinematicHome {...props} />;
  }
}

/* ---------- course page ---------- */

export function InstructorCoursePage({
  course,
  progress,
  structure,
  onBack,
  onStart,
}: CoursePageProps) {
  const facts = courseFacts(course, progress);
  const extras = courseExtras(course.slug);
  const offsets = course.modules.map((_, index) =>
    course.modules.slice(0, index).reduce((total, item) => total + item.lessons.length, 0),
  );
  return (
    <SiteFrame className="master-detail family-B" header={{ nav: structure.nav }}>
      <section className="master-hero master-detail-hero">
        <div className="master-hero-text">
          <a className="master-back" href="/" onClick={inApp(onBack)}>
            ← คลาสทั้งหมด
          </a>
          <p className="master-label">
            {extras.category ?? 'มาสเตอร์คลาส'}
            {extras.level ? ` · ${extras.level}` : ''}
          </p>
          <h1>{course.title}</h1>
          {course.subtitle && <p className="master-lede">{course.subtitle}</p>}
          <p className="master-byline">
            สอนโดย <strong>{shop.instructor.name}</strong> · {facts.lessons} บท ·{' '}
            {formatMinutes(facts.minutes)}
          </p>
          {facts.percent > 0 && (
            <span className="master-progress">
              <ProgressBar percent={facts.percent} />
              <small>เรียนแล้ว {facts.percent}%</small>
            </span>
          )}
          <div className="master-actions">
            <button
              type="button"
              className="master-primary"
              disabled={!facts.startLessonId}
              onClick={() => onStart(facts.startLessonId)}
            >
              {startLabel(facts)}
            </button>
            <TrailerButton course={course} />
            <SaveButton courseSlug={course.slug} title={course.title} />
          </div>
        </div>
        <Portrait className="master-hero-portrait" />
      </section>

      <section className="master-section">
        <h2 className="master-label">บทเรียนในคลาสนี้</h2>
        {course.modules.map((module, moduleIndex) => (
          <div key={module.id} className="master-module">
            {course.modules.length > 1 && <h3>{module.title}</h3>}
            <ol className="master-chapter-grid">
              {module.lessons.map((lesson, lessonIndex) => {
                const number = offsets[moduleIndex]! + lessonIndex + 1;
                const status = lessonStatusOf(progress, lesson.id);
                return (
                  <li key={lesson.id}>
                    <button
                      type="button"
                      className="master-chapter"
                      data-status={status}
                      aria-current={lesson.id === facts.startLessonId ? 'step' : undefined}
                      onClick={() => onStart(lesson.id)}
                    >
                      <LessonTile course={course} number={number} lesson={lesson} label="" />
                      <span className="master-chapter-text">
                        <small>บทที่ {two(number)}</small>
                        <strong>{lesson.title}</strong>
                        <em>
                          {formatMinutes(
                            lessonMinutes(
                              lesson,
                              progress?.lessons.find((item) => item.lessonId === lesson.id),
                            ),
                          )}
                          {status === 'COMPLETED' && ' · เรียนจบแล้ว'}
                        </em>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </section>

      <section className="master-section master-split">
        <Portrait />
        <div>
          <h2 className="master-label">เกี่ยวกับเรา</h2>
          <h3 className="master-teacher-name">{shop.instructor.name}</h3>
          <p className="master-bio">{shop.instructor.bio}</p>
          <p className="master-about">{course.description}</p>
        </div>
      </section>

      <section className="master-section">
        <CourseExtrasSections slug={course.slug} className="master-extras" />
      </section>
    </SiteFrame>
  );
}

/* ---------- classroom: video, playlist rail and tabs ---------- */

type ClassTab = 'overview' | 'exercise' | 'files';

const CLASS_TABS: Array<[ClassTab, string]> = [
  ['overview', 'ภาพรวม'],
  ['exercise', 'แบบฝึกหัด'],
  ['files', 'ไฟล์ประกอบ'],
];

/** Sample exercise steps for a lesson; ticks are kept in this browser only. */
function useExerciseChecks(courseSlug: string, lessonId: string) {
  const key = `lms-exercise:${courseSlug}:${lessonId}`;
  const [checked, setChecked] = useState<number[]>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(key) ?? '[]') as number[];
    } catch {
      return [];
    }
  });
  const toggle = (index: number) => {
    const next = checked.includes(index)
      ? checked.filter((item) => item !== index)
      : [...checked, index];
    setChecked(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* storage may be unavailable; the ticks still work for this visit */
    }
  };
  return { checked, toggle };
}

function ExerciseTab({ session, course }: { session: LessonSession; course: CourseTree }) {
  const lesson = session.lesson!;
  const steps = [
    `ดูบท "${lesson.title}" จนจบ แล้วจดสิ่งสำคัญที่บทนี้ย้ำ 3 ข้อ`,
    'ลองทำตามขั้นตอนในบทนี้ด้วยของที่มีอยู่ที่บ้าน',
    'ถ่ายรูปหรืออัดเสียงผลงานของคุณ แล้วเทียบกับตัวอย่างในบทเรียน',
    'แชร์ผลงานในชุมชนเพื่อรับคำแนะนำ',
  ];
  const { checked, toggle } = useExerciseChecks(course.slug, lesson.id);
  return (
    <div className="master-exercise">
      <p>
        <SampleLabel>แบบฝึกหัดตัวอย่าง</SampleLabel> ติ๊กเมื่อทำเสร็จ ระบบจำไว้ในเครื่องนี้
      </p>
      <ul>
        {steps.map((step, index) => (
          <li key={step}>
            <label>
              <input
                type="checkbox"
                checked={checked.includes(index)}
                onChange={() => toggle(index)}
              />
              <span>{step}</span>
            </label>
          </li>
        ))}
      </ul>
      <a className="master-read-more" href="/community">
        ไปที่ชุมชน →
      </a>
    </div>
  );
}

function FilesTab({ session }: { session: LessonSession }) {
  if (session.resources.length === 0) {
    return (
      <div className="master-files">
        <p>คลาสนี้ยังไม่มีไฟล์ประกอบ เมื่อมีการอัปโหลดไฟล์ ไฟล์จะขึ้นที่นี่ให้ดาวน์โหลด</p>
      </div>
    );
  }
  return (
    <div className="master-files">
      <ul>
        {session.resources.map((resource) => (
          <li key={resource.mediaId}>
            <span>{resource.displayName}</span>
            <button type="button" onClick={() => void session.downloadResource(resource)}>
              ดาวน์โหลด
            </button>
          </li>
        ))}
      </ul>
      <p aria-live="polite">{session.downloadMessage}</p>
    </div>
  );
}

/** How each B template arranges the class: a side playlist (B1, B3), the playlist under
 * the video (B2) or an editorial two-column article (B4). */
export type ClassLayout = 'playlist' | 'below' | 'editorial';

export function classLayout(structure: ClassroomProps['structure']): ClassLayout {
  if (structure.grid === 'portraits') return 'below';
  if (structure.grid === 'magazine') return 'editorial';
  return 'playlist';
}

function Playlist({
  session,
  course,
  previewMode,
  layout,
}: {
  session: LessonSession;
  course: ClassroomProps['course'];
  previewMode: boolean;
  layout: ClassLayout;
}) {
  const { lesson, lessons, selectLesson, statusOf, displayProgress } = session;
  return (
    <aside className={`master-playlist is-${layout}`} aria-label="รายการบทเรียน">
      <header>
        <strong>{layout === 'editorial' ? 'สารบัญบทเรียน' : course.title}</strong>
        {displayProgress && (
          <span className="master-progress">
            <ProgressBar percent={displayProgress.percent} />
            <small>เรียนแล้ว {displayProgress.percent}%</small>
          </span>
        )}
      </header>
      <ol>
        {lessons.map((item, index) => (
          <li key={item.id}>
            <button
              type="button"
              aria-current={item.id === lesson?.id ? 'true' : undefined}
              onClick={() => selectLesson(item.id)}
            >
              <LessonTile
                course={course}
                number={index + 1}
                lesson={item}
                previewMode={previewMode}
                label=""
                className="master-playlist-thumb"
              />
              <span className="master-playlist-text">
                <strong>{item.title}</strong>
                <small>
                  {formatMinutes(
                    lessonMinutes(
                      item,
                      displayProgress?.lessons.find((entry) => entry.lessonId === item.id),
                    ),
                  )}
                  {statusOf(item.id) === 'COMPLETED' && ' · จบแล้ว'}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}

export function InstructorClassroom({
  course,
  initialLessonId,
  structure,
  onBack,
  onOpenStudio,
  onLessonChange,
  previewMode = false,
}: ClassroomProps) {
  const session = useLessonSession({ course, initialLessonId, previewMode, onLessonChange });
  const [tab, setTab] = useState<ClassTab>('overview');
  const { lesson, lessons, activeIndex } = session;
  const layout = classLayout(structure);
  if (!lesson) return <EmptyClassroom onBack={onBack} />;
  const playlist = (
    <Playlist session={session} course={course} previewMode={previewMode} layout={layout} />
  );
  const frame = (children: ReactNode) => (
    <SiteFrame
      className={`master-classroom family-B is-${layout}`}
      header={{ nav: structure.nav, onBack, backLabel: 'กลับหน้าคลาส' }}
      footer={false}
    >
      <LessonNotices session={session} previewMode={previewMode} onOpenStudio={onOpenStudio} />
      {children}
    </SiteFrame>
  );

  if (layout === 'editorial') {
    return frame(
      <article className="master-editorial" data-layout={layout}>
        <LessonStage session={session} course={course} className="master-stage" />
        <header className="master-editorial-head">
          <p className="master-label">
            บทที่ {two(activeIndex + 1)} จาก {two(lessons.length)} · {course.title}
          </p>
          <h1>{lesson.title}</h1>
          {lesson.summary && <p className="master-standfirst">{lesson.summary}</p>}
          <CompleteButton session={session} />
        </header>
        <div className="master-editorial-columns">
          <LessonText session={session} course={course} previewMode={previewMode} />
        </div>
        <div className="master-editorial-extras">
          <section aria-labelledby="master-editorial-exercise">
            <h2 id="master-editorial-exercise">แบบฝึกหัด</h2>
            <ExerciseTab key={lesson.id} session={session} course={course} />
          </section>
          <section aria-labelledby="master-editorial-files">
            <h2 id="master-editorial-files">ไฟล์ประกอบ</h2>
            <FilesTab session={session} />
          </section>
        </div>
        {playlist}
      </article>,
    );
  }

  return frame(
    <div className={`master-class-layout is-${layout}`} data-layout={layout}>
      <div className="master-class-main">
        <LessonStage session={session} course={course} className="master-stage" />
        {layout === 'below' && playlist}
        <div className="master-class-head">
          <div>
            <p className="master-label">
              บทที่ {two(activeIndex + 1)} จาก {two(lessons.length)}
            </p>
            <h1>{lesson.title}</h1>
          </div>
          <CompleteButton session={session} />
        </div>
        <div className="master-tabs" role="tablist" aria-label="รายละเอียดบทเรียน">
          {CLASS_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`master-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`master-panel-${id}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          className="master-tab-panel"
          role="tabpanel"
          id={`master-panel-${tab}`}
          aria-labelledby={`master-tab-${tab}`}
        >
          {tab === 'overview' && (
            <LessonText session={session} course={course} previewMode={previewMode} />
          )}
          {tab === 'exercise' && <ExerciseTab key={lesson.id} session={session} course={course} />}
          {tab === 'files' && <FilesTab session={session} />}
        </div>
      </div>
      {layout === 'playlist' && playlist}
    </div>,
  );
}

export const instructorKit: FamilyKit = {
  Home: InstructorHome,
  CoursePage: InstructorCoursePage,
  Classroom: InstructorClassroom,
};
