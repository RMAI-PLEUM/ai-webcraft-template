import type {
  CourseLesson,
  CourseModule,
  CourseProgressSummary,
  CourseTree,
  LearningCourseCatalogResponse,
  LearningCourseSummary,
  LessonProgressStatus,
} from '@lms/contracts';
import { shop, type ThemeStructure } from '@lms/shop';
import {
  createContext,
  useContext,
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from 'react';

import {
  courseArtSource,
  courseExtras,
  lessonMinutes,
  lessonPictureUrl,
  type ArtShape,
} from '../course-art';
import { nextOverviewLocation } from '../lms-next';
import { learningLocation } from '../learning-location';
import type { CatalogStatus, CourseTrees } from '../use-catalog';

/** Where a course card leads: the course page, or straight back into the lesson. */
export function courseHref(course: Pick<LearningCourseSummary, 'slug'>): string {
  return nextOverviewLocation(course.slug);
}

export function continueHref(course: LearningCourseSummary): string {
  return course.access.allowed
    ? learningLocation(course.slug, course.progress?.continueLessonId)
    : courseHref(course);
}

/**
 * Click handler for in-app links: a plain click runs the in-app navigation, while
 * new-tab clicks (Ctrl, Cmd, middle button) keep the link's normal behaviour.
 */
export function inApp(handler: (() => void) | undefined) {
  if (!handler) return undefined;
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    handler();
  };
}

export interface HomeNavigation {
  /** Opens the course page (owned) or the sales page (not owned). */
  onOpen?: ((course: LearningCourseSummary) => void) | undefined;
  /** Continues an owned course at its next lesson. */
  onContinue?: ((course: LearningCourseSummary) => void) | undefined;
  /** Opens one lesson of an owned course. */
  onOpenLesson?: ((course: LearningCourseSummary, lessonId: string) => void) | undefined;
}

export interface HomeProps extends HomeNavigation {
  catalog: LearningCourseCatalogResponse;
  trees: CourseTrees;
  status: CatalogStatus;
  structure: ThemeStructure;
}

export interface CoursePageProps {
  course: CourseTree;
  progress: CourseProgressSummary | null;
  structure: ThemeStructure;
  onBack: () => void;
  onStart: (lessonId: string | null) => void;
}

export interface ClassroomProps {
  course: CourseTree;
  initialLessonId: string | null;
  structure: ThemeStructure;
  onBack: () => void;
  onOpenStudio: (() => void) | null;
  onLessonChange?: (lessonId: string) => void;
  previewMode?: boolean;
}

/** The three pages a design family owns. */
export interface FamilyKit {
  Home: ComponentType<HomeProps>;
  CoursePage: ComponentType<CoursePageProps>;
  Classroom: ComponentType<ClassroomProps>;
}

const CoverOverrideContext = createContext<Record<string, string>>({});

/** Admin previews supply their own cover URLs by course id. */
export function CoverOverrides({
  value,
  children,
}: {
  value: Record<string, string>;
  children: ReactNode;
}) {
  return <CoverOverrideContext.Provider value={value}>{children}</CoverOverrideContext.Provider>;
}

/**
 * Course art in a frame of the given shape. Art with the title designed in is shown as is;
 * an uploaded cover gets its title as text beside it, never painted over the image.
 */
/** The art a CourseImage of this course and shape shows, or null for the designed fallback. */
export function useCourseArt(
  course: Pick<LearningCourseSummary, 'slug' | 'thumbnailMediaId' | 'title'> & { id?: string },
  shape: ArtShape,
) {
  const overrides = useContext(CoverOverrideContext);
  const override = course.id ? overrides[course.id] : undefined;
  // Designed art wins; a preview override only stands in for the uploaded cover.
  const designed = courseArtSource(course, shape);
  return override && !designed?.titled
    ? { url: override, titled: false, cropped: shape === 'poster' }
    : designed;
}

export function CourseImage({
  course,
  shape,
  className = '',
  eager = false,
}: {
  course: Pick<LearningCourseSummary, 'slug' | 'thumbnailMediaId' | 'title'> & {
    id?: string;
    access?: LearningCourseSummary['access'];
  };
  shape: ArtShape;
  className?: string;
  eager?: boolean;
}) {
  const art = useCourseArt(course, shape);
  return (
    <span
      className={`course-image course-image-${shape} ${art?.cropped ? 'is-cropped' : ''} ${className}`.trim()}
      data-titled={art?.titled || undefined}
    >
      {art ? (
        <img src={art.url} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" />
      ) : (
        <span className="course-image-fallback" aria-hidden="true">
          <small>{shop.shortName}</small>
          <strong>{course.title}</strong>
        </span>
      )}
    </span>
  );
}

/** True when the course art for this shape has the course title designed into it. */
export function hasTitledArt(
  course: Pick<LearningCourseSummary, 'slug' | 'thumbnailMediaId' | 'title'>,
  shape: ArtShape,
): boolean {
  return Boolean(courseArtSource(course, shape)?.titled);
}

export { lessonPictureUrl } from '../course-art';

/**
 * A lesson tile. With a lesson that has a picture it shows that picture with a small number
 * badge; otherwise (or when the picture cannot load) it is a designed tile: a large lesson
 * number on the theme's accent beside an inset picture from the course art (above the number
 * in square and tall tiles). The picture is framed on the person or product, away from a
 * designed title, so a face is never cut in half and never lies under the number.
 */
export function LessonTile({
  course,
  number,
  lesson,
  previewMode = false,
  label = 'บทที่',
  shape = 'landscape',
  className = '',
}: {
  course: Pick<LearningCourseSummary, 'slug' | 'thumbnailMediaId' | 'title'>;
  number: number;
  lesson?: Pick<CourseLesson, 'id' | 'content'> | undefined;
  previewMode?: boolean;
  label?: string;
  shape?: 'landscape' | 'square' | 'portrait';
  className?: string;
}) {
  const picture = lesson ? lessonPictureUrl(course.slug, lesson, previewMode) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const digits = String(number).padStart(2, '0');
  if (picture && failed !== picture) {
    return (
      <span
        className={`kit-lesson-tile is-${shape} is-photo ${className}`.trim()}
        data-tone={number % 3}
        aria-hidden="true"
      >
        <img
          className="kit-lesson-photo"
          src={picture}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(picture)}
        />
        <span className="kit-lesson-badge">
          {label && <small>{label}</small>}
          <b>{digits}</b>
        </span>
      </span>
    );
  }
  const art = courseArtSource(course, 'landscape');
  // Where the person or product is: right of a landscape title, below a poster title.
  const kind = !art?.titled ? 'cover' : art.cropped ? 'poster' : 'titled';
  return (
    <span
      className={`kit-lesson-tile is-${shape} ${className}`.trim()}
      data-tone={number % 3}
      aria-hidden="true"
    >
      {art && (
        <span className="kit-lesson-strip" data-art={kind}>
          <img src={art.url} alt="" loading="lazy" decoding="async" />
        </span>
      )}
      <span className="kit-lesson-mark">
        {label && <small>{label}</small>}
        <b>{digits}</b>
      </span>
    </span>
  );
}

export function ProgressBar({
  percent,
  label = 'ความคืบหน้า',
}: {
  percent: number;
  label?: string;
}) {
  return (
    <span
      className="kit-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <i style={{ width: `${percent}%` }} />
    </span>
  );
}

export function ProgressRing({ percent, size = 44 }: { percent: number; size?: number }) {
  const radius = 16;
  const circumference = 2 * Math.PI * radius;
  return (
    <span
      className="kit-ring"
      role="progressbar"
      aria-label={`เรียนแล้ว ${percent}%`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
        <circle cx="20" cy="20" r={radius} fill="none" strokeWidth="4" className="kit-ring-track" />
        <circle
          cx="20"
          cy="20"
          r={radius}
          fill="none"
          strokeWidth="4"
          strokeLinecap="round"
          className="kit-ring-value"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - percent / 100)}
          transform="rotate(-90 20 20)"
        />
      </svg>
      <b>{percent}%</b>
    </span>
  );
}

/** Why a learner cannot open a course they may have bought (expired, not started, blocked). */
export function accessExplanation(course: LearningCourseSummary): string {
  if (course.access.reason === 'ENTITLEMENT_NOT_STARTED') {
    return course.access.nextChangeAt
      ? `สิทธิ์เข้าเรียนเริ่ม ${new Date(course.access.nextChangeAt).toLocaleString('th-TH')}`
      : 'สิทธิ์เข้าเรียนของคุณยังไม่เริ่ม';
  }
  if (course.access.reason === 'ENTITLEMENT_EXPIRED') return 'สิทธิ์เข้าเรียนหมดอายุแล้ว';
  if (
    course.access.reason === 'RESOURCE_BLOCKED' ||
    course.access.reason === 'USER_BLOCKED' ||
    course.access.reason === 'ACCOUNT_BLOCKED'
  ) {
    return 'บัญชีของคุณยังไม่สามารถเปิดคอร์สนี้ได้ชั่วคราว';
  }
  if (course.access.reason === 'RESOURCE_UNAVAILABLE') {
    return 'คอร์สนี้ยังไม่พร้อมให้เข้าเรียน';
  }
  return 'คอร์สนี้ยังไม่ได้เปิดให้บัญชีของคุณ หากซื้อแล้วแต่เข้าไม่ได้ โปรดติดต่อผู้ดูแล';
}

/** One line under a course: progress for owned courses, a call to action for the rest. */
export function courseStatus(course: LearningCourseSummary): string {
  if (!course.access.allowed) {
    return course.access.reason === 'NO_VALID_ENTITLEMENT'
      ? 'ยังไม่ได้ลงทะเบียน · ดูรายละเอียด'
      : accessExplanation(course);
  }
  const progress = course.progress;
  if (!progress) return 'พร้อมเรียน';
  if (progress.currentRevisionCompleted) return 'เรียนจบแล้ว';
  return progress.percent ? `เรียนแล้ว ${progress.percent}%` : 'ยังไม่เริ่มเรียน';
}

/**
 * A course card in the variant's card shape. Used by the shared pages (คอร์สทั้งหมด,
 * คอร์สของฉัน, ค้นหา, บันทึกไว้) so they match the template.
 */
export function CourseTile({
  course,
  card,
  onOpen,
  extra,
}: {
  course: LearningCourseSummary;
  card: ThemeStructure['card'];
  onOpen?: ((course: LearningCourseSummary) => void) | undefined;
  extra?: ReactNode;
}) {
  // A square tile takes the designed poster: a landscape title would lose both its ends.
  const poster =
    card === 'poster' ||
    card === 'book' ||
    (card === 'square' && Boolean(courseExtras(course.slug).poster));
  const shape: ArtShape = poster ? 'poster' : 'landscape';
  const percent = course.access.allowed ? (course.progress?.percent ?? 0) : null;
  return (
    <article
      className={`course-tile course-tile-${card}`}
      data-locked={!course.access.allowed || undefined}
    >
      <a
        className="course-tile-link"
        href={courseHref(course)}
        onClick={inApp(onOpen ? () => onOpen(course) : undefined)}
      >
        {card !== 'table' && <CourseImage course={course} shape={shape} />}
        <span className="course-tile-text">
          <strong>{course.title}</strong>
          {course.subtitle && <small>{course.subtitle}</small>}
          <em>{courseStatus(course)}</em>
        </span>
      </a>
      {percent !== null && percent > 0 && <ProgressBar percent={percent} />}
      {extra}
    </article>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="kit-section-title">
      <h2>{children}</h2>
      {action}
    </div>
  );
}

/** Where a lesson link leads (owned courses only; locked ones go to the course page). */
export function lessonHref(course: LearningCourseSummary, lessonId: string): string {
  return course.access.allowed ? learningLocation(course.slug, lessonId) : courseHref(course);
}

export interface LessonItem {
  course: LearningCourseSummary;
  module: CourseModule;
  lesson: CourseLesson;
  /** 1-based position in the whole course. */
  number: number;
  minutes: number;
  status: LessonProgressStatus | undefined;
}

/** Every lesson of the owned courses, in course order, with minutes and progress. */
export function lessonItems(
  catalog: LearningCourseCatalogResponse,
  trees: CourseTrees,
): LessonItem[] {
  return catalog.active.flatMap((course) => {
    const tree = trees[course.slug];
    if (!tree) return [];
    let number = 0;
    return tree.course.modules.flatMap((module) =>
      module.lessons.map((lesson) => {
        number += 1;
        const progress = tree.progress.lessons.find((item) => item.lessonId === lesson.id);
        return {
          course,
          module,
          lesson,
          number,
          minutes: lessonMinutes(lesson, progress),
          status: progress?.status,
        };
      }),
    );
  });
}

/** The newest lessons: the last lessons of each owned course, taken in turn. */
export function newestLessons(items: LessonItem[], limit = 8): LessonItem[] {
  const byCourse = new Map<string, LessonItem[]>();
  for (const item of items) {
    const list = byCourse.get(item.course.slug) ?? [];
    list.unshift(item);
    byCourse.set(item.course.slug, list);
  }
  const lists = [...byCourse.values()];
  const result: LessonItem[] = [];
  for (let round = 0; result.length < limit && lists.some((list) => list[round]); round += 1) {
    for (const list of lists) if (list[round] && result.length < limit) result.push(list[round]!);
  }
  return result;
}

export interface CourseFacts {
  modules: number;
  lessons: number;
  minutes: number;
  percent: number;
  completed: boolean;
  /** The lesson a start or continue button opens. */
  startLessonId: string | null;
  started: boolean;
}

export function courseFacts(
  course: CourseTree,
  progress: CourseProgressSummary | null,
): CourseFacts {
  const lessons = course.modules.flatMap((module) => module.lessons);
  const minutes = lessons.reduce(
    (total, lesson) =>
      total +
      lessonMinutes(
        lesson,
        progress?.lessons.find((item) => item.lessonId === lesson.id),
      ),
    0,
  );
  return {
    modules: course.modules.length,
    lessons: lessons.length,
    minutes,
    percent: progress?.percent ?? 0,
    completed: progress?.currentRevisionCompleted ?? false,
    startLessonId: progress?.continueLessonId ?? lessons[0]?.id ?? null,
    started: Boolean(progress?.lessons.some((item) => item.status !== 'NOT_STARTED')),
  };
}

export function lessonStatusOf(
  progress: CourseProgressSummary | null,
  lessonId: string,
): LessonProgressStatus | undefined {
  return progress?.lessons.find((item) => item.lessonId === lessonId)?.status;
}

/** Text for the main course-page button. */
export function startLabel(facts: CourseFacts): string {
  if (facts.completed) return 'ทบทวนอีกครั้ง';
  return facts.started ? 'เรียนต่อ' : 'เริ่มเรียน';
}

const EXTRA_SECTIONS = [
  ['outcomes', 'เรียนจบแล้วทำอะไรได้'],
  ['audience', 'คลาสนี้เหมาะกับใคร'],
  ['equipment', 'สิ่งที่ต้องเตรียม'],
] as const;

/** What the learner gets, who it is for and what to prepare, from shop.config.json. */
export function CourseExtrasSections({
  slug,
  only,
  className = 'kit-extras',
}: {
  slug: string;
  only?: Array<(typeof EXTRA_SECTIONS)[number][0]> | undefined;
  className?: string;
}) {
  const extras = courseExtras(slug);
  const sections = EXTRA_SECTIONS.filter(
    ([key]) => (!only || only.includes(key)) && (extras[key]?.length ?? 0) > 0,
  );
  if (!sections.length) return null;
  return (
    <div className={className}>
      {sections.map(([key, title]) => (
        <section key={key} className={`kit-extra kit-extra-${key}`}>
          <h3>{title}</h3>
          <ul>
            {extras[key]!.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
