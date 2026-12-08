import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  adminLearningView,
  checkpointLessonProgress,
  completeLesson,
  courseProgressSummary,
  startLessonProgress,
} from './repository';

const at = '2026-09-19T00:00:00.000Z';
const migrations = ['packages/db/migrations/0001_baseline.sql'];

class TestStatement {
  private values: SQLInputValue[] = [];

  constructor(private readonly statement: StatementSync) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values as SQLInputValue[];
    return this as unknown as D1PreparedStatement;
  }

  async first<T>(): Promise<T | null> {
    return (this.statement.get(...this.values) as T | undefined) ?? null;
  }

  async all<T>(): Promise<D1Result<T>> {
    return { results: this.statement.all(...this.values) as T[] } as D1Result<T>;
  }

  async run<T>(): Promise<D1Result<T>> {
    const result = this.statement.run(...this.values);
    return { meta: { changes: Number(result.changes) }, results: [] } as unknown as D1Result<T>;
  }
}

class TestDatabase {
  constructor(readonly sqlite: DatabaseSync) {}

  prepare(sql: string): D1PreparedStatement {
    return new TestStatement(this.sqlite.prepare(sql)) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.sqlite.exec('BEGIN');
    try {
      const results: D1Result<T>[] = [];
      for (const statement of statements) {
        results.push(await (statement as unknown as TestStatement).run<T>());
      }
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

function seed(database: DatabaseSync): void {
  for (const migration of migrations) database.exec(readFileSync(migration, 'utf8'));
  database.exec(`
    INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES
      ('admin-1', 'Admin', 'admin@example.invalid', 1, '${at}', '${at}'),
      ('student-1', 'Student', 'student@example.invalid', 1, '${at}', '${at}');
    INSERT INTO course
      (id, slug, title, description, status, visibility, created_at, updated_at)
    VALUES ('course-1', 'course-one', 'Course One', '', 'PUBLISHED', 'LISTED', '${at}', '${at}');
    INSERT INTO course_module
      (id, course_id, title, description, sort_order, status, created_at, updated_at)
    VALUES ('module-1', 'course-1', 'Module One', '', 0, 'PUBLISHED', '${at}', '${at}');
    INSERT INTO lesson
      (id, course_id, module_id, slug, title, content_json, content_plain_text, video_media_id,
       sort_order, required_for_completion, status, published_at, created_at, updated_at)
    VALUES
      ('lesson-1', 'course-1', 'module-1', 'required', 'Required', '[]', '', 'media-1',
       0, 1, 'PUBLISHED', '${at}', '${at}', '${at}'),
      ('lesson-optional', 'course-1', 'module-1', 'optional', 'Optional', '[]', '', NULL,
       1, 0, 'PUBLISHED', '${at}', '${at}', '${at}');
    INSERT INTO course_revision
      (id, course_id, revision_number, structure_json, reason, created_by_user_id, published_at)
    VALUES ('revision-1', 'course-1', 1, '[]', 'Initial publication', 'admin-1', '${at}');
    INSERT INTO course_revision_required_lesson (course_revision_id, lesson_id)
    VALUES ('revision-1', 'lesson-1');
    INSERT INTO course_publication
      (id, course_id, course_revision_id, publication_number, slug, title, description,
       visibility, reason, published_by_user_id, published_at)
    VALUES ('publication-1', 'course-1', 'revision-1', 1, 'course-one', 'Course One', '',
      'LISTED', 'Initial publication', 'admin-1', '${at}');
    INSERT INTO course_publication_module
      (id, publication_id, source_module_id, title, description, sort_order)
    VALUES ('publication-module-1', 'publication-1', 'module-1', 'Module One', '', 0);
    INSERT INTO course_publication_lesson
      (id, publication_id, publication_module_id, source_lesson_id, slug, title, summary,
       content_json, content_plain_text, video_media_id, sort_order, required_for_completion,
       published_at)
    VALUES
      ('publication-lesson-1', 'publication-1', 'publication-module-1', 'lesson-1',
       'required', 'Required', '', '[]', '', 'media-1', 0, 1, '${at}'),
      ('publication-lesson-optional', 'publication-1', 'publication-module-1', 'lesson-optional',
       'optional', 'Optional', '', '[]', '', NULL, 1, 0, '${at}');
    UPDATE course SET published_publication_id = 'publication-1', published_at = '${at}'
    WHERE id = 'course-1';
    INSERT INTO media
      (id, media_type, provider, status, active_version_id, display_name,
       created_by_user_id, created_at, updated_at)
    VALUES ('media-1', 'VIDEO', 'R2', 'ACTIVE', NULL, 'Video', 'admin-1', '${at}', '${at}');
    INSERT INTO media_version
      (id, media_id, version_number, provider, status, resume_compatible, duration_seconds,
       created_by_user_id, created_at, activated_at)
    VALUES ('version-1', 'media-1', 1, 'R2', 'ACTIVE', 0, 100, 'admin-1', '${at}', '${at}');
    UPDATE media SET active_version_id = 'version-1' WHERE id = 'media-1';
  `);
}

describe('learning progress repository', () => {
  let sqlite: DatabaseSync;
  let database: D1Database;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    seed(sqlite);
    database = new TestDatabase(sqlite) as unknown as D1Database;
  });

  afterEach(() => sqlite.close());

  it('answers a start without saving anything when asked not to (the public demo)', async () => {
    const count = (table: string) =>
      (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    const before = [count('lesson_progress'), count('playback_session')];
    const started = await startLessonProgress(
      database,
      'student-1',
      'course-1',
      'lesson-1',
      new Date(at),
      { save: false },
    );
    expect(started.progress.status).toBe('IN_PROGRESS');
    expect([count('lesson_progress'), count('playback_session')]).toEqual(before);
  });

  it('starts once, accepts ordered checkpoints, and rejects stale repeats', async () => {
    const started = await startLessonProgress(
      database,
      'student-1',
      'course-1',
      'lesson-1',
      new Date(at),
    );
    expect(started.progress.status).toBe('IN_PROGRESS');
    expect(started.playbackSessionId).toBeTruthy();

    const first = await checkpointLessonProgress(
      database,
      {
        courseId: 'course-1',
        ended: false,
        lessonId: 'lesson-1',
        mediaVersionId: 'version-1',
        playbackSessionId: started.playbackSessionId!,
        positionSeconds: 42,
        sequence: 1,
        userId: 'student-1',
      },
      new Date('2026-09-19T00:01:00.000Z'),
    );
    expect(first).toMatchObject({ accepted: true, progress: { positionSeconds: 42 } });

    const stale = await checkpointLessonProgress(database, {
      courseId: 'course-1',
      ended: false,
      lessonId: 'lesson-1',
      mediaVersionId: 'version-1',
      playbackSessionId: started.playbackSessionId!,
      positionSeconds: 12,
      sequence: 1,
      userId: 'student-1',
    });
    expect(stale.accepted).toBe(false);
    expect(
      sqlite
        .prepare('SELECT count(*) AS count FROM learning_domain_event WHERE event_type = ?')
        .get('COURSE_STARTED'),
    ).toEqual({ count: 1 });
  });

  it('keeps explicit completion stable and excludes optional lessons from the denominator', async () => {
    await completeLesson(database, 'student-1', 'course-1', 'lesson-optional', new Date(at));
    let summary = await courseProgressSummary(database, 'student-1', {
      id: 'course-1',
      slug: 'course-one',
      title: 'Course One',
    });
    expect(summary).toMatchObject({
      completedRequiredLessons: 0,
      currentRevisionCompleted: false,
      percent: 0,
      requiredLessons: 1,
    });

    const completed = await completeLesson(database, 'student-1', 'course-1', 'lesson-1');
    expect(completed.courseProgress).toMatchObject({
      completedRequiredLessons: 1,
      currentRevisionCompleted: true,
      percent: 100,
    });
    await completeLesson(database, 'student-1', 'course-1', 'lesson-1');
    summary = await courseProgressSummary(database, 'student-1', {
      id: 'course-1',
      slug: 'course-one',
      title: 'Course One',
    });
    expect(summary.currentRevisionCompleted).toBe(true);
    expect(
      sqlite.prepare('SELECT count(*) AS count FROM course_completion_snapshot').get(),
    ).toEqual({ count: 1 });
    expect(
      sqlite
        .prepare('SELECT count(*) AS count FROM learning_domain_event WHERE event_type = ?')
        .get('LESSON_COMPLETED'),
    ).toEqual({ count: 2 });
  });

  it('starts incompatible replacements at zero and maps explicitly compatible replacements', async () => {
    const started = await startLessonProgress(database, 'student-1', 'course-1', 'lesson-1');
    await checkpointLessonProgress(database, {
      courseId: 'course-1',
      ended: false,
      lessonId: 'lesson-1',
      mediaVersionId: 'version-1',
      playbackSessionId: started.playbackSessionId!,
      positionSeconds: 42,
      sequence: 1,
      userId: 'student-1',
    });
    sqlite.exec(`
      UPDATE media_version SET status = 'UNUSED' WHERE id = 'version-1';
      INSERT INTO media_version
        (id, media_id, version_number, provider, status, resume_compatible, duration_seconds,
         created_by_user_id, created_at, activated_at)
      VALUES ('version-2', 'media-1', 2, 'R2', 'ACTIVE', 0, 80, 'admin-1', '${at}', '${at}');
      UPDATE media SET active_version_id = 'version-2' WHERE id = 'media-1';
    `);
    const incompatible = await startLessonProgress(database, 'student-1', 'course-1', 'lesson-1');
    expect(incompatible.progress.resumePositionSeconds).toBe(0);

    sqlite.exec(`
      UPDATE media_version SET status = 'UNUSED' WHERE id = 'version-2';
      INSERT INTO media_version
        (id, media_id, version_number, provider, status, resume_compatible, duration_seconds,
         created_by_user_id, created_at, activated_at)
      VALUES ('version-3', 'media-1', 3, 'R2', 'ACTIVE', 1, 30, 'admin-1', '${at}', '${at}');
      UPDATE media SET active_version_id = 'version-3' WHERE id = 'media-1';
    `);
    const compatible = await startLessonProgress(database, 'student-1', 'course-1', 'lesson-1');
    expect(compatible.progress.resumePositionSeconds).toBe(29.75);
    expect(sqlite.prepare('SELECT position_seconds FROM lesson_media_progress').all()).toEqual([
      { position_seconds: 42 },
    ]);
  });

  it('preserves historical completion when a later structural revision adds required content', async () => {
    await completeLesson(database, 'student-1', 'course-1', 'lesson-1');
    sqlite.exec(`
      INSERT INTO lesson
        (id, course_id, module_id, slug, title, content_json, content_plain_text,
         sort_order, required_for_completion, status, published_at, created_at, updated_at)
      VALUES ('lesson-2', 'course-1', 'module-1', 'new-required', 'New Required', '[]', '',
        2, 1, 'PUBLISHED', '${at}', '${at}', '${at}');
      INSERT INTO course_revision
        (id, course_id, revision_number, structure_json, reason, created_by_user_id, published_at)
      VALUES ('revision-2', 'course-1', 2, '[]', 'Add required lesson', 'admin-1', '${at}');
      INSERT INTO course_revision_required_lesson (course_revision_id, lesson_id) VALUES
        ('revision-2', 'lesson-1'), ('revision-2', 'lesson-2');
      INSERT INTO course_publication
        (id, course_id, course_revision_id, publication_number, slug, title, description,
         visibility, reason, published_by_user_id, published_at)
      VALUES ('publication-2', 'course-1', 'revision-2', 2, 'course-one', 'Course One', '',
        'LISTED', 'Add required lesson', 'admin-1', '${at}');
      INSERT INTO course_publication_module
        (id, publication_id, source_module_id, title, description, sort_order)
      VALUES ('publication-module-2', 'publication-2', 'module-1', 'Module One', '', 0);
      INSERT INTO course_publication_lesson
        (id, publication_id, publication_module_id, source_lesson_id, slug, title, summary,
         content_json, content_plain_text, video_media_id, sort_order, required_for_completion,
         published_at)
      VALUES
        ('p2-l1', 'publication-2', 'publication-module-2', 'lesson-1', 'required', 'Required',
         '', '[]', '', 'media-1', 0, 1, '${at}'),
        ('p2-l2', 'publication-2', 'publication-module-2', 'lesson-2', 'new-required',
         'New Required', '', '[]', '', NULL, 2, 1, '${at}');
      UPDATE course SET published_publication_id = 'publication-2' WHERE id = 'course-1';
    `);
    const summary = await courseProgressSummary(database, 'student-1', {
      id: 'course-1',
      slug: 'course-one',
      title: 'Course One',
    });
    expect(summary).toMatchObject({
      completedRequiredLessons: 1,
      courseRevision: 2,
      currentRevisionCompleted: false,
      historicalCompletion: { courseRevision: 1 },
      newRequiredLessons: 1,
      percent: 50,
      requiredLessons: 2,
    });
  });

  it('retains completed progress when the source Lesson is archived', async () => {
    await completeLesson(database, 'student-1', 'course-1', 'lesson-optional', new Date(at));
    sqlite
      .prepare("UPDATE lesson SET status = 'ARCHIVED', archived_at = ? WHERE id = ?")
      .run(at, 'lesson-optional');
    expect(
      sqlite
        .prepare(
          `SELECT status, completed_at FROM lesson_progress
           WHERE user_id = 'student-1' AND lesson_id = 'lesson-optional'`,
        )
        .get(),
    ).toEqual({ completed_at: at, status: 'COMPLETED' });
  });

  it('gives administrators an exact required-lesson percentage including entitled learners at zero', async () => {
    sqlite
      .prepare(
        `INSERT INTO entitlement
         (id, user_id, resource_type, resource_id, source_type, source_id, status,
          starts_at, granted_at, created_at, updated_at)
         VALUES ('entitlement-1', 'student-1', 'COURSE', 'course-1', 'MANUAL',
          'admin-progress-test', 'ACTIVE', ?, ?, ?, ?)`,
      )
      .run(at, at, at, at);

    let view = await adminLearningView(database, 'student-1');
    expect(view.courses).toEqual([
      expect.objectContaining({
        completedRequiredLessons: 0,
        lastViewedAt: null,
        percent: 0,
        requiredLessons: 1,
        title: 'Course One',
      }),
    ]);

    await startLessonProgress(database, 'student-1', 'course-1', 'lesson-1', new Date(at));
    view = await adminLearningView(database, 'student-1');
    expect(view.courses[0]).toMatchObject({
      lastViewedLessonId: 'lesson-1',
      lastViewedLessonTitle: 'Required',
      percent: 0,
    });

    await completeLesson(database, 'student-1', 'course-1', 'lesson-1', new Date(at));
    view = await adminLearningView(database, 'student-1');
    expect(view.courses[0]).toMatchObject({
      completedRequiredLessons: 1,
      percent: 100,
      requiredLessons: 1,
    });
  });
});
