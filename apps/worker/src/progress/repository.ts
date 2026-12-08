import type {
  AdminLearningView,
  ContinueLearningTarget,
  CourseProgressSummary,
  HistoricalCourseCompletion,
  LessonCompletionResponse,
  LessonProgressView,
  LessonStartResponse,
  ProgressCheckpointResponse,
} from '@lms/contracts';

import { AppError } from '../errors';
import { checkpointPosition, progressPercent, resumePosition } from './model';

interface CourseIdentity {
  id: string;
  slug: string;
  title: string;
}

interface CurrentCourseRow extends CourseIdentity {
  course_revision_id: string;
  publication_id: string;
  revision_number: number;
}

interface CurrentLessonRow {
  course_id: string;
  lesson_id: string;
  required_for_completion: number;
  sort_key: string;
  title: string;
  video_media_id: string | null;
}

interface ProgressRow {
  completed_at: string | null;
  course_id: string;
  current_media_version_id: string | null;
  last_viewed_at: string;
  lesson_id: string;
  started_at: string;
  status: 'COMPLETED' | 'IN_PROGRESS';
  video_duration_seconds: number | null;
  video_position_seconds: number;
}

interface SnapshotRow {
  completed_at: string;
  course_id: string;
  course_revision_id: string;
  revision_number: number;
}

interface ActiveMediaRow {
  duration_seconds: number;
  media_version_id: string;
  resume_compatible: number;
}

interface MediaProgressRow {
  duration_seconds: number;
  last_viewed_at: string;
  media_version_id: string;
  position_seconds: number;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function emptyLessonProgress(lessonId: string): LessonProgressView {
  return {
    completedAt: null,
    durationSeconds: null,
    lastViewedAt: null,
    lessonId,
    mediaVersionId: null,
    positionSeconds: 0,
    resumePositionSeconds: 0,
    startedAt: null,
    status: 'NOT_STARTED',
  };
}

function lessonProgressView(
  row: ProgressRow,
  resume = row.video_position_seconds,
): LessonProgressView {
  return {
    completedAt: row.completed_at,
    durationSeconds: row.video_duration_seconds,
    lastViewedAt: row.last_viewed_at,
    lessonId: row.lesson_id,
    mediaVersionId: row.current_media_version_id,
    positionSeconds: row.video_position_seconds,
    resumePositionSeconds: resume,
    startedAt: row.started_at,
    status: row.status,
  };
}

async function currentCourse(database: D1Database, courseId: string): Promise<CurrentCourseRow> {
  const row = await database
    .prepare(
      `SELECT c.id, c.slug, cp.title, cp.id AS publication_id,
              cp.course_revision_id, cr.revision_number
       FROM course c
       JOIN course_publication cp ON cp.id = c.published_publication_id
       JOIN course_revision cr ON cr.id = cp.course_revision_id
       WHERE c.id = ? AND c.status = 'PUBLISHED'`,
    )
    .bind(courseId)
    .first<CurrentCourseRow>();
  if (!row) throw new AppError('COURSE_NOT_FOUND', 'Published course not found', 404, 'validation');
  return row;
}

async function currentLessons(
  database: D1Database,
  publicationIds: string[],
): Promise<CurrentLessonRow[]> {
  if (publicationIds.length === 0) return [];
  const result = await database
    .prepare(
      `SELECT cp.course_id, cpl.source_lesson_id AS lesson_id, cpl.title,
              cpl.video_media_id, cpl.required_for_completion,
              printf('%010d:%010d', cpm.sort_order, cpl.sort_order) AS sort_key
       FROM course_publication_lesson cpl
       JOIN course_publication_module cpm ON cpm.id = cpl.publication_module_id
       JOIN course_publication cp ON cp.id = cpl.publication_id
       WHERE cpl.publication_id IN (${placeholders(publicationIds.length)})
       ORDER BY cp.course_id, cpm.sort_order, cpl.sort_order`,
    )
    .bind(...publicationIds)
    .all<CurrentLessonRow>();
  return result.results;
}

export async function progressSummariesForCourses(
  database: D1Database,
  userId: string,
  courses: CourseIdentity[],
): Promise<Map<string, CourseProgressSummary>> {
  const summaries = new Map<string, CourseProgressSummary>();
  if (courses.length === 0) return summaries;
  const ids = courses.map((course) => course.id);
  const contextsResult = await database
    .prepare(
      `SELECT c.id, c.slug, cp.title, cp.id AS publication_id,
              cp.course_revision_id, cr.revision_number
       FROM course c
       JOIN course_publication cp ON cp.id = c.published_publication_id
       JOIN course_revision cr ON cr.id = cp.course_revision_id
       WHERE c.id IN (${placeholders(ids.length)}) AND c.status = 'PUBLISHED'`,
    )
    .bind(...ids)
    .all<CurrentCourseRow>();
  const contexts = contextsResult.results;
  const [lessons, progressResult, snapshotResult] = await Promise.all([
    currentLessons(
      database,
      contexts.map((context) => context.publication_id),
    ),
    database
      .prepare(
        `SELECT course_id, lesson_id, status, started_at, last_viewed_at, completed_at,
                current_media_version_id, video_position_seconds, video_duration_seconds
         FROM lesson_progress WHERE user_id = ? AND course_id IN (${placeholders(ids.length)})`,
      )
      .bind(userId, ...ids)
      .all<ProgressRow>(),
    database
      .prepare(
        `SELECT ccs.course_id, ccs.course_revision_id, ccs.completed_at, cr.revision_number
         FROM course_completion_snapshot ccs
         JOIN course_revision cr ON cr.id = ccs.course_revision_id
         WHERE ccs.user_id = ? AND ccs.course_id IN (${placeholders(ids.length)})
         ORDER BY ccs.completed_at DESC`,
      )
      .bind(userId, ...ids)
      .all<SnapshotRow>(),
  ]);

  for (const context of contexts) {
    const courseLessons = lessons.filter((lesson) => lesson.course_id === context.id);
    const rows = progressResult.results.filter((progress) => progress.course_id === context.id);
    const rowByLesson = new Map(rows.map((row) => [row.lesson_id, row]));
    const lessonViews = courseLessons.map((lesson) => {
      const row = rowByLesson.get(lesson.lesson_id);
      return row ? lessonProgressView(row) : emptyLessonProgress(lesson.lesson_id);
    });
    const required = courseLessons.filter((lesson) => lesson.required_for_completion === 1);
    const completedRequired = required.filter(
      (lesson) => rowByLesson.get(lesson.lesson_id)?.status === 'COMPLETED',
    ).length;
    const snapshots = snapshotResult.results.filter(
      (snapshot) => snapshot.course_id === context.id,
    );
    const currentRevisionCompleted = snapshots.some(
      (snapshot) => snapshot.course_revision_id === context.course_revision_id,
    );
    const historical = snapshots[0];
    const mostRecentInProgress = rows
      .filter(
        (row) =>
          row.status === 'IN_PROGRESS' &&
          courseLessons.some((lesson) => lesson.lesson_id === row.lesson_id),
      )
      .sort((left, right) => right.last_viewed_at.localeCompare(left.last_viewed_at))[0];
    const firstIncompleteRequired = required.find(
      (lesson) => rowByLesson.get(lesson.lesson_id)?.status !== 'COMPLETED',
    );
    const neverStarted = rows.length === 0;
    const continueLessonId =
      mostRecentInProgress?.lesson_id ??
      firstIncompleteRequired?.lesson_id ??
      (neverStarted ? (courseLessons[0]?.lesson_id ?? null) : null);
    summaries.set(context.id, {
      completedRequiredLessons: completedRequired,
      continueLessonId,
      courseId: context.id,
      courseRevision: context.revision_number,
      currentRevisionCompleted,
      historicalCompletion: historical
        ? { completedAt: historical.completed_at, courseRevision: historical.revision_number }
        : null,
      lastViewedAt:
        rows.map((row) => row.last_viewed_at).sort((left, right) => right.localeCompare(left))[0] ??
        null,
      lessons: lessonViews,
      newRequiredLessons:
        historical && !currentRevisionCompleted ? required.length - completedRequired : 0,
      percent: progressPercent(completedRequired, required.length),
      requiredLessons: required.length,
    });
  }
  return summaries;
}

export async function courseProgressSummary(
  database: D1Database,
  userId: string,
  course: CourseIdentity,
): Promise<CourseProgressSummary> {
  const summaries = await progressSummariesForCourses(database, userId, [course]);
  const summary = summaries.get(course.id);
  if (!summary)
    throw new AppError('COURSE_NOT_FOUND', 'Published course not found', 404, 'validation');
  return summary;
}

export function globalContinueLearning(
  courses: CourseIdentity[],
  summaries: Map<string, CourseProgressSummary>,
  lessonTitles: Map<string, string>,
): ContinueLearningTarget | null {
  const candidates = courses
    .map((course) => ({ course, progress: summaries.get(course.id) }))
    .filter((entry): entry is { course: CourseIdentity; progress: CourseProgressSummary } =>
      Boolean(entry.progress?.continueLessonId),
    )
    .sort((left, right) =>
      (right.progress.lastViewedAt ?? '').localeCompare(left.progress.lastViewedAt ?? ''),
    );
  const selected = candidates[0];
  if (!selected?.progress.continueLessonId) return null;
  return {
    courseId: selected.course.id,
    courseSlug: selected.course.slug,
    courseTitle: selected.course.title,
    lessonId: selected.progress.continueLessonId,
    lessonTitle: lessonTitles.get(selected.progress.continueLessonId) ?? 'Continue lesson',
  };
}

async function activeMediaForLesson(
  database: D1Database,
  course: CurrentCourseRow,
  lessonId: string,
): Promise<{ lesson: CurrentLessonRow; media: ActiveMediaRow | null }> {
  const lessons = await currentLessons(database, [course.publication_id]);
  const lesson = lessons.find((item) => item.lesson_id === lessonId);
  if (!lesson)
    throw new AppError('LESSON_NOT_FOUND', 'Published lesson not found', 404, 'validation');
  if (!lesson.video_media_id) return { lesson, media: null };
  const media = await database
    .prepare(
      `SELECT mv.id AS media_version_id, mv.duration_seconds, mv.resume_compatible
       FROM media m JOIN media_version mv ON mv.id = m.active_version_id
       WHERE m.id = ? AND m.status = 'ACTIVE' AND mv.status = 'ACTIVE'
         AND mv.duration_seconds IS NOT NULL`,
    )
    .bind(lesson.video_media_id)
    .first<ActiveMediaRow>();
  return { lesson, media: media ?? null };
}

function learningEventStatement(
  database: D1Database,
  input: {
    courseId: string;
    courseRevisionId?: string | null;
    dedupeKey: string;
    eventType: 'COURSE_COMPLETED' | 'COURSE_STARTED' | 'LESSON_COMPLETED';
    lessonId?: string | null;
    metadata?: Record<string, unknown>;
    occurredAt: string;
    userId: string;
  },
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT OR IGNORE INTO learning_domain_event
       (id, event_type, user_id, course_id, lesson_id, course_revision_id,
        dedupe_key, metadata_json, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      input.eventType,
      input.userId,
      input.courseId,
      input.lessonId ?? null,
      input.courseRevisionId ?? null,
      input.dedupeKey,
      JSON.stringify(input.metadata ?? {}),
      input.occurredAt,
    );
}

export async function startLessonProgress(
  database: D1Database,
  userId: string,
  courseId: string,
  lessonId: string,
  now = new Date(),
  options: { save?: boolean } = {},
): Promise<LessonStartResponse> {
  const course = await currentCourse(database, courseId);
  const { media } = await activeMediaForLesson(database, course, lessonId);
  const existing = await database
    .prepare(
      `SELECT course_id, lesson_id, status, started_at, last_viewed_at, completed_at,
              current_media_version_id, video_position_seconds, video_duration_seconds
       FROM lesson_progress WHERE user_id = ? AND lesson_id = ?`,
    )
    .bind(userId, lessonId)
    .first<ProgressRow>();
  const currentMedia = media
    ? await database
        .prepare(
          `SELECT media_version_id, position_seconds, duration_seconds, last_viewed_at
           FROM lesson_media_progress
           WHERE user_id = ? AND lesson_id = ? AND media_version_id = ?`,
        )
        .bind(userId, lessonId, media.media_version_id)
        .first<MediaProgressRow>()
    : null;
  const previousMedia =
    media && !currentMedia
      ? await database
          .prepare(
            `SELECT media_version_id, position_seconds, duration_seconds, last_viewed_at
             FROM lesson_media_progress
             WHERE user_id = ? AND lesson_id = ? AND media_version_id != ?
             ORDER BY last_viewed_at DESC LIMIT 1`,
          )
          .bind(userId, lessonId, media.media_version_id)
          .first<MediaProgressRow>()
      : null;
  const at = now.toISOString();
  const resume = media
    ? resumePosition({
        completed: existing?.status === 'COMPLETED',
        currentDuration: media.duration_seconds,
        currentPosition: currentMedia?.position_seconds ?? null,
        previousPosition: previousMedia?.position_seconds ?? null,
        resumeCompatible: media.resume_compatible === 1,
      })
    : 0;
  const sessionId = media ? crypto.randomUUID() : null;
  const statements: D1PreparedStatement[] = [
    database
      .prepare(
        `INSERT INTO lesson_progress
         (id, user_id, course_id, lesson_id, status, started_at, last_viewed_at,
          current_media_version_id, video_position_seconds, video_duration_seconds,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, 'IN_PROGRESS', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, lesson_id) DO UPDATE SET
           last_viewed_at = excluded.last_viewed_at,
           current_media_version_id = excluded.current_media_version_id,
           video_position_seconds = excluded.video_position_seconds,
           video_duration_seconds = excluded.video_duration_seconds,
           updated_at = excluded.updated_at`,
      )
      .bind(
        crypto.randomUUID(),
        userId,
        courseId,
        lessonId,
        at,
        at,
        media?.media_version_id ?? null,
        resume,
        media?.duration_seconds ?? null,
        at,
        at,
      ),
    learningEventStatement(database, {
      courseId,
      dedupeKey: `COURSE_STARTED:${userId}:${courseId}`,
      eventType: 'COURSE_STARTED',
      occurredAt: at,
      userId,
    }),
  ];
  if (media && sessionId) {
    statements.push(
      database
        .prepare(
          `INSERT INTO playback_session
           (id, user_id, course_id, lesson_id, media_version_id, status,
            last_position_seconds, started_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
        )
        .bind(sessionId, userId, courseId, lessonId, media.media_version_id, resume, at, at),
    );
  }
  // The public demo answers as usual but saves nothing (no progress, event or playback session).
  if (options.save !== false) await database.batch(statements);
  const row: ProgressRow = {
    completed_at: existing?.completed_at ?? null,
    course_id: courseId,
    current_media_version_id: media?.media_version_id ?? null,
    last_viewed_at: at,
    lesson_id: lessonId,
    started_at: existing?.started_at ?? at,
    status: existing?.status ?? 'IN_PROGRESS',
    video_duration_seconds: media?.duration_seconds ?? null,
    video_position_seconds: resume,
  };
  return { playbackSessionId: sessionId, progress: lessonProgressView(row, resume) };
}

export async function checkpointLessonProgress(
  database: D1Database,
  input: {
    courseId: string;
    ended: boolean;
    lessonId: string;
    mediaVersionId: string;
    playbackSessionId: string;
    positionSeconds: number;
    sequence: number;
    userId: string;
  },
  now = new Date(),
): Promise<ProgressCheckpointResponse> {
  const course = await currentCourse(database, input.courseId);
  const { media } = await activeMediaForLesson(database, course, input.lessonId);
  if (!media || media.media_version_id !== input.mediaVersionId) {
    throw new AppError(
      'MEDIA_VERSION_NOT_ACTIVE',
      'The submitted Media Version is not active for this Lesson',
      409,
      'invariant',
    );
  }
  const session = await database
    .prepare(
      `SELECT last_checkpoint_sequence FROM playback_session
       WHERE id = ? AND user_id = ? AND course_id = ? AND lesson_id = ? AND media_version_id = ?`,
    )
    .bind(
      input.playbackSessionId,
      input.userId,
      input.courseId,
      input.lessonId,
      input.mediaVersionId,
    )
    .first<{ last_checkpoint_sequence: number }>();
  if (!session) {
    throw new AppError('PLAYBACK_SESSION_INVALID', 'Playback session is invalid', 409, 'invariant');
  }
  const existing = await database
    .prepare(
      `SELECT course_id, lesson_id, status, started_at, last_viewed_at, completed_at,
              current_media_version_id, video_position_seconds, video_duration_seconds
       FROM lesson_progress WHERE user_id = ? AND lesson_id = ?`,
    )
    .bind(input.userId, input.lessonId)
    .first<ProgressRow>();
  if (!existing) {
    throw new AppError('PROGRESS_NOT_STARTED', 'Lesson progress has not started', 409, 'invariant');
  }
  if (input.sequence <= session.last_checkpoint_sequence) {
    return { accepted: false, progress: lessonProgressView(existing) };
  }
  let position: number;
  try {
    position = checkpointPosition(input.positionSeconds, media.duration_seconds);
  } catch (error) {
    throw new AppError(
      error instanceof Error ? error.message : 'POSITION_INVALID',
      'Playback position is outside the valid Media Version duration',
      400,
      'validation',
    );
  }
  const at = now.toISOString();
  const sessionUpdate = await database
    .prepare(
      `UPDATE playback_session SET last_checkpoint_sequence = ?, last_position_seconds = ?,
       last_activity_at = ?, status = ? WHERE id = ? AND last_checkpoint_sequence < ?`,
    )
    .bind(
      input.sequence,
      position,
      at,
      input.ended ? 'ENDED' : 'ACTIVE',
      input.playbackSessionId,
      input.sequence,
    )
    .run();
  if (!sessionUpdate.meta.changes) {
    return { accepted: false, progress: lessonProgressView(existing) };
  }
  await database.batch([
    database
      .prepare(
        `INSERT INTO lesson_media_progress
         (user_id, course_id, lesson_id, media_version_id, position_seconds, duration_seconds,
          last_playback_session_id, last_checkpoint_sequence, first_viewed_at, last_viewed_at,
          updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, lesson_id, media_version_id) DO UPDATE SET
           position_seconds = excluded.position_seconds,
           duration_seconds = excluded.duration_seconds,
           last_playback_session_id = excluded.last_playback_session_id,
           last_checkpoint_sequence = excluded.last_checkpoint_sequence,
           last_viewed_at = excluded.last_viewed_at,
           updated_at = excluded.updated_at`,
      )
      .bind(
        input.userId,
        input.courseId,
        input.lessonId,
        input.mediaVersionId,
        position,
        media.duration_seconds,
        input.playbackSessionId,
        input.sequence,
        at,
        at,
        at,
      ),
    database
      .prepare(
        `UPDATE lesson_progress SET last_viewed_at = ?, current_media_version_id = ?,
         video_position_seconds = ?, video_duration_seconds = ?, updated_at = ?
         WHERE user_id = ? AND lesson_id = ?`,
      )
      .bind(
        at,
        input.mediaVersionId,
        position,
        media.duration_seconds,
        at,
        input.userId,
        input.lessonId,
      ),
  ]);
  return {
    accepted: true,
    progress: lessonProgressView({
      ...existing,
      current_media_version_id: input.mediaVersionId,
      last_viewed_at: at,
      video_duration_seconds: media.duration_seconds,
      video_position_seconds: position,
    }),
  };
}

export async function completeLesson(
  database: D1Database,
  userId: string,
  courseId: string,
  lessonId: string,
  now = new Date(),
): Promise<LessonCompletionResponse> {
  const course = await currentCourse(database, courseId);
  const lessons = await currentLessons(database, [course.publication_id]);
  const lessonIndex = lessons.findIndex((lesson) => lesson.lesson_id === lessonId);
  if (lessonIndex < 0) {
    throw new AppError('LESSON_NOT_FOUND', 'Published lesson not found', 404, 'validation');
  }
  const existingResult = await database
    .prepare(
      `SELECT course_id, lesson_id, status, started_at, last_viewed_at, completed_at,
              current_media_version_id, video_position_seconds, video_duration_seconds
       FROM lesson_progress WHERE user_id = ? AND course_id = ?`,
    )
    .bind(userId, courseId)
    .all<ProgressRow>();
  const existingRows = existingResult.results;
  const existing = existingRows.find((row) => row.lesson_id === lessonId);
  const firstCompletion = existing?.status !== 'COMPLETED';
  const at = now.toISOString();
  const statements: D1PreparedStatement[] = [
    database
      .prepare(
        `INSERT INTO lesson_progress
         (id, user_id, course_id, lesson_id, status, started_at, last_viewed_at, completed_at,
          current_media_version_id, video_position_seconds, video_duration_seconds,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, 'COMPLETED', ?, ?, ?, NULL, 0, NULL, ?, ?)
         ON CONFLICT(user_id, lesson_id) DO UPDATE SET
           status = 'COMPLETED',
           last_viewed_at = excluded.last_viewed_at,
           completed_at = coalesce(lesson_progress.completed_at, excluded.completed_at),
           updated_at = excluded.updated_at`,
      )
      .bind(crypto.randomUUID(), userId, courseId, lessonId, at, at, at, at, at),
    learningEventStatement(database, {
      courseId,
      dedupeKey: `COURSE_STARTED:${userId}:${courseId}`,
      eventType: 'COURSE_STARTED',
      occurredAt: at,
      userId,
    }),
  ];
  if (firstCompletion) {
    statements.push(
      learningEventStatement(database, {
        courseId,
        dedupeKey: `LESSON_COMPLETED:${userId}:${lessonId}`,
        eventType: 'LESSON_COMPLETED',
        lessonId,
        occurredAt: at,
        userId,
      }),
    );
  }
  const requiredIds = lessons
    .filter((lesson) => lesson.required_for_completion === 1)
    .map((lesson) => lesson.lesson_id);
  const completed = new Set(
    existingRows.filter((row) => row.status === 'COMPLETED').map((row) => row.lesson_id),
  );
  completed.add(lessonId);
  const completedRequired = requiredIds.filter((id) => completed.has(id)).length;
  if (completedRequired === requiredIds.length) {
    statements.push(
      database
        .prepare(
          `INSERT OR IGNORE INTO course_completion_snapshot
           (id, user_id, course_id, course_revision_id, completed_at,
            required_lesson_count, completed_required_lesson_count,
            required_lesson_ids_json, context_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          userId,
          courseId,
          course.course_revision_id,
          at,
          requiredIds.length,
          completedRequired,
          JSON.stringify(requiredIds),
          JSON.stringify({
            courseRevision: course.revision_number,
            publicationId: course.publication_id,
          }),
        ),
      learningEventStatement(database, {
        courseId,
        courseRevisionId: course.course_revision_id,
        dedupeKey: `COURSE_COMPLETED:${userId}:${course.course_revision_id}`,
        eventType: 'COURSE_COMPLETED',
        metadata: { requiredLessonCount: requiredIds.length },
        occurredAt: at,
        userId,
      }),
    );
  }
  await database.batch(statements);
  const progress = lessonProgressView({
    completed_at: existing?.completed_at ?? at,
    course_id: courseId,
    current_media_version_id: existing?.current_media_version_id ?? null,
    last_viewed_at: at,
    lesson_id: lessonId,
    started_at: existing?.started_at ?? at,
    status: 'COMPLETED',
    video_duration_seconds: existing?.video_duration_seconds ?? null,
    video_position_seconds: existing?.video_position_seconds ?? 0,
  });
  return {
    courseProgress: await courseProgressSummary(database, userId, course),
    nextLessonId: lessons[lessonIndex + 1]?.lesson_id ?? null,
    progress,
  };
}

export async function adminLearningView(
  database: D1Database,
  userId: string,
): Promise<AdminLearningView> {
  const now = new Date().toISOString();
  const [courseResult, snapshotResult] = await Promise.all([
    database
      .prepare(
        `SELECT DISTINCT c.id, c.slug, cp.title
         FROM course c
         JOIN course_publication cp ON cp.id = c.published_publication_id
         WHERE c.status = 'PUBLISHED' AND (
           EXISTS (
             SELECT 1 FROM lesson_progress lp
             WHERE lp.user_id = ? AND lp.course_id = c.id
           ) OR EXISTS (
             SELECT 1 FROM course_completion_snapshot ccs
             WHERE ccs.user_id = ? AND ccs.course_id = c.id
           ) OR EXISTS (
             SELECT 1 FROM entitlement e
             WHERE e.user_id = ? AND e.resource_type = 'COURSE' AND e.resource_id = c.id
               AND e.status = 'ACTIVE' AND e.revoked_at IS NULL AND e.suspended_at IS NULL
               AND e.starts_at <= ? AND (e.expires_at IS NULL OR e.expires_at > ?)
           )
         )
         ORDER BY c.sort_order, c.updated_at DESC`,
      )
      .bind(userId, userId, userId, now, now)
      .all<{
        id: string;
        slug: string;
        title: string;
      }>(),
    database
      .prepare(
        `SELECT ccs.course_id, ccs.completed_at, cr.revision_number
         FROM course_completion_snapshot ccs
         JOIN course_revision cr ON cr.id = ccs.course_revision_id
         WHERE ccs.user_id = ? ORDER BY ccs.completed_at DESC`,
      )
      .bind(userId)
      .all<{ completed_at: string; course_id: string; revision_number: number }>(),
  ]);
  const courses = courseResult.results;
  const summaries = await progressSummariesForCourses(database, userId, courses);
  const lessonTitles = await lessonTitlesForCurrentCourses(
    database,
    courses.map((course) => course.id),
  );
  return {
    courses: courses.map((course) => {
      const summary = summaries.get(course.id);
      if (!summary) {
        throw new AppError(
          'COURSE_PROGRESS_UNAVAILABLE',
          'Published course progress is unavailable',
          500,
          'invariant',
        );
      }
      const latest = summary.lessons
        .filter((lesson) => lesson.lastViewedAt)
        .sort((left, right) =>
          (right.lastViewedAt ?? '').localeCompare(left.lastViewedAt ?? ''),
        )[0];
      const historicalCompletions: HistoricalCourseCompletion[] = snapshotResult.results
        .filter((snapshot) => snapshot.course_id === course.id)
        .map((snapshot) => ({
          completedAt: snapshot.completed_at,
          courseRevision: snapshot.revision_number,
        }));
      return {
        completedAt: historicalCompletions[0]?.completedAt ?? null,
        completedLessons: summary.lessons.filter((lesson) => lesson.status === 'COMPLETED').length,
        completedRequiredLessons: summary.completedRequiredLessons,
        courseId: course.id,
        historicalCompletions,
        lastViewedAt: summary.lastViewedAt,
        lastViewedLessonId: latest?.lessonId ?? null,
        lastViewedLessonTitle: latest ? (lessonTitles.get(latest.lessonId) ?? null) : null,
        percent: summary.percent,
        requiredLessons: summary.requiredLessons,
        title: course.title,
      };
    }),
    userId,
  };
}

export async function lessonTitlesForCurrentCourses(
  database: D1Database,
  courseIds: string[],
): Promise<Map<string, string>> {
  if (courseIds.length === 0) return new Map();
  const contextsResult = await database
    .prepare(
      `SELECT c.id, c.slug, cp.title, cp.id AS publication_id,
              cp.course_revision_id, cr.revision_number
       FROM course c JOIN course_publication cp ON cp.id = c.published_publication_id
       JOIN course_revision cr ON cr.id = cp.course_revision_id
       WHERE c.id IN (${placeholders(courseIds.length)})`,
    )
    .bind(...courseIds)
    .all<CurrentCourseRow>();
  const lessons = await currentLessons(
    database,
    contextsResult.results.map((context) => context.publication_id),
  );
  return new Map(lessons.map((lesson) => [lesson.lesson_id, lesson.title]));
}
