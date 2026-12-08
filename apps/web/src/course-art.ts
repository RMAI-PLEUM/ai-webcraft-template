import {
  lessonDurationSeconds,
  type CourseLesson,
  type LearningCourseSummary,
  type LessonProgressView,
} from '@lms/contracts';
import { shop, type CourseExtras, type ShopConfig } from '@lms/shop';

type CourseRef = Pick<LearningCourseSummary, 'slug' | 'thumbnailMediaId'> & {
  access?: LearningCourseSummary['access'];
};

/** Extra details for a course from shop.config.json `courses.<slug>` (all optional). */
export function courseExtras(
  slug: string,
  config: Pick<ShopConfig, 'courses'> = shop,
): CourseExtras {
  return config.courses[slug] ?? {};
}

/** The uploaded cover: private learner route for owned courses, public cover for locked ones. */
export function uploadedCoverUrl(course: CourseRef): string | null {
  if (!course.thumbnailMediaId) return null;
  const slug = encodeURIComponent(course.slug);
  return course.access && !course.access.allowed
    ? `/api/public/courses/${slug}/cover`
    : `/api/learning/courses/${slug}/thumbnail`;
}

export type ArtShape = 'poster' | 'landscape';

export interface CourseArtSource {
  url: string;
  /** True when the course title is designed into the art, so the UI must not print it on top. */
  titled: boolean;
  /** True when a landscape image fills a portrait frame and needs its focus kept in view. */
  cropped: boolean;
}

/**
 * Picks the art for a frame shape. 2:3 tiles use the portrait poster, everything else the
 * 16:9 cover. Courses without configured art fall back to the uploaded cover.
 */
export function courseArtSource(
  course: CourseRef,
  shape: ArtShape,
  config: Pick<ShopConfig, 'courses'> = shop,
): CourseArtSource | null {
  const extras = courseExtras(course.slug, config);
  const designed = shape === 'poster' ? (extras.poster ?? null) : (extras.cover ?? null);
  if (designed) return { url: designed, titled: true, cropped: false };
  const other = shape === 'poster' ? extras.cover : extras.poster;
  if (other) return { url: other, titled: true, cropped: true };
  const uploaded = uploadedCoverUrl(course);
  return uploaded ? { url: uploaded, titled: false, cropped: shape === 'poster' } : null;
}

/**
 * The lesson's picture: its first image block, through the route that can show it — the
 * learner lesson route, the free-preview route, or the owner's admin preview.
 */
export function lessonPictureUrl(
  courseSlug: string,
  lesson: Pick<CourseLesson, 'id' | 'content'>,
  previewMode = false,
  freePreview = false,
): string | null {
  const image = lesson.content.find((block) => block.type === 'image');
  if (!image || image.type !== 'image') return null;
  if (previewMode) return `/api/admin/media/${encodeURIComponent(image.mediaId)}/image-preview`;
  const route = freePreview ? 'preview' : 'lessons';
  return `/api/learning/courses/${encodeURIComponent(courseSlug)}/${route}/${encodeURIComponent(lesson.id)}/images/${encodeURIComponent(image.mediaId)}`;
}

/**
 * The still a lesson's player shows before it plays: the lesson picture, else the course's
 * landscape art, so a player never opens on a black box.
 */
export function lessonPosterUrl(
  course: CourseRef,
  lesson: Pick<CourseLesson, 'id' | 'content'> | null,
  options: { previewMode?: boolean; freePreview?: boolean } = {},
  config: Pick<ShopConfig, 'courses'> = shop,
): string | null {
  const picture = lesson
    ? lessonPictureUrl(course.slug, lesson, options.previewMode, options.freePreview)
    : null;
  return picture ?? courseArtSource(course, 'landscape', config)?.url ?? null;
}

/**
 * Minutes shown beside a lesson: the real video length (what the learner's player measured,
 * else the published video's own length), otherwise the minutes the teacher set, otherwise the
 * estimate from its text: lessonDurationSeconds, the same rule the public outline uses. Video
 * lengths keep their fraction, so a 24-second clip is 0.4.
 */
export function lessonMinutes(
  lesson: Pick<CourseLesson, 'content' | 'summary'> &
    Partial<Pick<CourseLesson, 'estimatedMinutes' | 'videoDurationSeconds'>>,
  progress?: Pick<LessonProgressView, 'durationSeconds'> | null,
): number {
  return (
    lessonDurationSeconds({
      content: lesson.content,
      estimatedMinutes: lesson.estimatedMinutes,
      summary: lesson.summary,
      videoSeconds: progress?.durationSeconds || lesson.videoDurationSeconds,
    }) / 60
  );
}

/** "24 วินาที" under a minute, "13 นาที", "1 ชม. 5 นาที". */
export function formatMinutes(minutes: number): string {
  if (minutes < 1) return `${Math.max(1, Math.round(minutes * 60))} วินาที`;
  const whole = Math.round(minutes);
  return whole >= 60
    ? `${Math.floor(whole / 60)} ชม. ${whole % 60 ? `${whole % 60} นาที` : ''}`.trim()
    : `${whole} นาที`;
}
