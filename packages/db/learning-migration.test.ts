import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

const migrations = ['packages/db/migrations/0001_baseline.sql'];

function databaseFromEmpty(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations) database.exec(readFileSync(migration, 'utf8'));
  return database;
}

describe('learning progress migration', () => {
  it('applies migrations 0001 through 0006 from an empty database', () => {
    const database = databaseFromEmpty();
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN
           ('lesson_progress', 'lesson_media_progress', 'playback_session',
            'course_completion_snapshot', 'learning_domain_event') ORDER BY name`,
        )
        .all(),
    ).toEqual([
      { name: 'course_completion_snapshot' },
      { name: 'learning_domain_event' },
      { name: 'lesson_media_progress' },
      { name: 'lesson_progress' },
      { name: 'playback_session' },
    ]);
    database.close();
  });

  it('keeps completion snapshots immutable and events idempotent', () => {
    const database = databaseFromEmpty();
    const at = '2026-09-19T00:00:00.000Z';
    database.exec(`
      INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES ('user-1', 'Student', 'student@example.invalid', 1, '${at}', '${at}');
      INSERT INTO course (id, slug, title, description, status, visibility, created_at, updated_at)
      VALUES ('course-1', 'course', 'Course', '', 'PUBLISHED', 'LISTED', '${at}', '${at}');
      INSERT INTO course_revision
        (id, course_id, revision_number, structure_json, reason, created_by_user_id, published_at)
      VALUES ('revision-1', 'course-1', 1, '[]', 'Initial publication', 'user-1', '${at}');
      INSERT INTO course_completion_snapshot
        (id, user_id, course_id, course_revision_id, completed_at,
         required_lesson_count, completed_required_lesson_count, required_lesson_ids_json)
      VALUES ('snapshot-1', 'user-1', 'course-1', 'revision-1', '${at}', 0, 0, '[]');
      INSERT INTO learning_domain_event
        (id, event_type, user_id, course_id, course_revision_id, dedupe_key, occurred_at)
      VALUES ('event-1', 'COURSE_COMPLETED', 'user-1', 'course-1', 'revision-1',
        'COURSE_COMPLETED:user-1:revision-1', '${at}');
    `);
    expect(() =>
      database
        .prepare("UPDATE course_completion_snapshot SET completed_at = '2027-01-01' WHERE id = ?")
        .run('snapshot-1'),
    ).toThrow(/immutable/i);
    expect(() =>
      database
        .prepare(
          `INSERT INTO learning_domain_event
           (id, event_type, user_id, course_id, course_revision_id, dedupe_key, occurred_at)
           VALUES ('event-2', 'COURSE_COMPLETED', 'user-1', 'course-1', 'revision-1',
             'COURSE_COMPLETED:user-1:revision-1', ?)`,
        )
        .run(at),
    ).toThrow(/unique/i);
    database.close();
  });

  it('uses the progress indexes for dashboard and recent-activity reads', () => {
    const database = databaseFromEmpty();
    const plan = database
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT lesson_id, status, last_viewed_at FROM lesson_progress
         WHERE user_id = ? AND course_id = ? AND status = ? ORDER BY last_viewed_at DESC`,
      )
      .all('user-1', 'course-1', 'IN_PROGRESS') as Array<{ detail: string }>;
    expect(plan.some((row) => row.detail.includes('lesson_progress_user_course_idx'))).toBe(true);
    database.close();
  });
});
