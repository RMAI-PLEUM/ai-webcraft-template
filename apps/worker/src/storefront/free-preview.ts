import { lessonDurationSeconds, type LessonContentBlock } from '@lms/contracts';

import { getPublishedCourse } from '../course/repository';
import { AppError } from '../errors';

/**
 * Public course outline and free-preview lessons.
 *
 * Only a published, LISTED course is ever exposed. The outline carries titles and durations
 * only — never lesson content, media IDs or other private identifiers. A lesson's duration is
 * its video's length, else the minutes the teacher set, else an estimate from its text: the
 * same rule the classroom uses (lessonDurationSeconds). The course total adds them all. A free-preview lesson
 * is opened to signed-in accounts lesson by lesson; every other lesson stays behind the
 * existing entitlement check.
 */

export type PublicOutline = {
  moduleCount: number;
  lessonCount: number;
  totalDurationSeconds: number;
  modules: Array<{
    id: string;
    title: string;
    lessons: Array<{
      id: string;
      title: string;
      durationSeconds: number;
      hasVideo: boolean;
      freePreview: boolean;
    }>;
  }>;
};

async function listedCourse(db: D1Database, slug: string) {
  return db
    .prepare(
      `SELECT c.id AS courseId, cp.id AS publicationId
       FROM course c JOIN course_publication cp ON cp.id = c.published_publication_id
       WHERE c.slug = ? AND c.status = 'PUBLISHED' AND cp.visibility = 'LISTED'`,
    )
    .bind(slug)
    .first<{ courseId: string; publicationId: string }>();
}

function parseContent(json: string): LessonContentBlock[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as LessonContentBlock[]) : [];
  } catch {
    return [];
  }
}

export async function publicOutline(db: D1Database, slug: string): Promise<PublicOutline | null> {
  const course = await listedCourse(db, slug);
  if (!course) return null;
  const rows = await db
    .prepare(
      `SELECT cpm.source_module_id AS moduleId, cpm.title AS moduleTitle,
              cpl.source_lesson_id AS lessonId, cpl.title AS lessonTitle,
              cpl.summary AS summary, cpl.content_json AS contentJson,
              cpl.estimated_minutes AS estimatedMinutes,
              cpl.video_media_id IS NOT NULL AS hasVideo,
              mv.duration_seconds AS videoSeconds,
              fp.lesson_id IS NOT NULL AS freePreview
       FROM course_publication_module cpm
       JOIN course_publication_lesson cpl ON cpl.publication_module_id = cpm.id
       LEFT JOIN media m ON m.id = cpl.video_media_id
       LEFT JOIN media_version mv ON mv.id = m.active_version_id
       LEFT JOIN lesson_free_preview fp
         ON fp.course_id = ? AND fp.lesson_id = cpl.source_lesson_id
       WHERE cpm.publication_id = ?
       ORDER BY cpm.sort_order, cpl.sort_order`,
    )
    .bind(course.courseId, course.publicationId)
    .all<{
      moduleId: string;
      moduleTitle: string;
      lessonId: string;
      lessonTitle: string;
      summary: string;
      contentJson: string;
      estimatedMinutes: number | null;
      hasVideo: number;
      videoSeconds: number | null;
      freePreview: number;
    }>();
  const modules: PublicOutline['modules'] = [];
  let totalDurationSeconds = 0;
  for (const row of rows.results) {
    let module = modules[modules.length - 1];
    if (!module || module.id !== row.moduleId) {
      module = { id: row.moduleId, title: row.moduleTitle, lessons: [] };
      modules.push(module);
    }
    const durationSeconds = Math.round(
      lessonDurationSeconds({
        content: parseContent(row.contentJson),
        estimatedMinutes: row.estimatedMinutes,
        summary: row.summary,
        videoSeconds: row.videoSeconds,
      }),
    );
    totalDurationSeconds += durationSeconds;
    module.lessons.push({
      id: row.lessonId,
      title: row.lessonTitle,
      durationSeconds,
      hasVideo: row.hasVideo === 1,
      freePreview: row.freePreview === 1,
    });
  }
  return {
    moduleCount: modules.length,
    lessonCount: rows.results.length,
    totalDurationSeconds,
    modules,
  };
}

/** The published lesson, only when its course is listed and the lesson is a free preview. */
export async function freePreviewLesson(db: D1Database, slug: string, lessonId: string) {
  const course = await listedCourse(db, slug);
  const flagged =
    course &&
    (await db
      .prepare('SELECT 1 AS ok FROM lesson_free_preview WHERE course_id = ? AND lesson_id = ?')
      .bind(course.courseId, lessonId)
      .first<{ ok: number }>());
  if (!flagged)
    throw new AppError(
      'PREVIEW_NOT_AVAILABLE',
      'บทเรียนนี้ไม่ได้เปิดให้ดูฟรี',
      403,
      'authorization',
    );
  const published = await getPublishedCourse(db, slug);
  const lesson = published.modules
    .flatMap((module) => module.lessons)
    .find((item) => item.id === lessonId);
  if (!lesson)
    throw new AppError('LESSON_NOT_FOUND', 'Published lesson not found', 404, 'validation');
  return { courseTitle: published.title, lesson };
}

export async function listFreePreviewLessonIds(db: D1Database, courseId: string) {
  const rows = await db
    .prepare('SELECT lesson_id AS lessonId FROM lesson_free_preview WHERE course_id = ?')
    .bind(courseId)
    .all<{ lessonId: string }>();
  return rows.results.map((row) => row.lessonId);
}

export async function setFreePreview(
  db: D1Database,
  courseId: string,
  lessonId: string,
  enabled: boolean,
  actorUserId: string,
) {
  const lesson = await db
    .prepare("SELECT id FROM lesson WHERE id = ? AND course_id = ? AND status != 'ARCHIVED'")
    .bind(lessonId, courseId)
    .first<{ id: string }>();
  if (!lesson) throw new AppError('LESSON_NOT_FOUND', 'ไม่พบบทเรียนในคอร์สนี้', 404, 'validation');
  if (enabled)
    await db
      .prepare(
        `INSERT INTO lesson_free_preview (course_id, lesson_id, created_by_user_id, created_at)
         VALUES (?, ?, ?, ?) ON CONFLICT (course_id, lesson_id) DO NOTHING`,
      )
      .bind(courseId, lessonId, actorUserId, new Date().toISOString())
      .run();
  else
    await db
      .prepare('DELETE FROM lesson_free_preview WHERE course_id = ? AND lesson_id = ?')
      .bind(courseId, lessonId)
      .run();
  return listFreePreviewLessonIds(db, courseId);
}
