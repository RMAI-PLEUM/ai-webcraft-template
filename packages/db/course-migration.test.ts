import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

function migratedDatabase(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  for (const migration of ['packages/db/migrations/0001_baseline.sql']) {
    database.exec(readFileSync(migration, 'utf8'));
  }
  return database;
}

function insertCourse(database: DatabaseSync, id = 'course-1', slug = 'course-one'): void {
  database
    .prepare(
      `INSERT INTO course
       (id, slug, title, description, status, visibility, sort_order, created_at, updated_at)
       VALUES (?, ?, 'Course', '', 'DRAFT', 'UNLISTED', 0, ?, ?)`,
    )
    .run(id, slug, '2026-09-18T00:00:00.000Z', '2026-09-18T00:00:00.000Z');
}

describe('course core migration', () => {
  it('creates a stable ordered Course hierarchy with required lessons by default', () => {
    const database = migratedDatabase();
    insertCourse(database);
    database
      .prepare(
        `INSERT INTO course_module
         (id, course_id, title, description, sort_order, status, created_at, updated_at)
         VALUES ('module-1', 'course-1', 'Module', '', 0, 'DRAFT', ?, ?)`,
      )
      .run('2026-09-18T00:00:00.000Z', '2026-09-18T00:00:00.000Z');
    database
      .prepare(
        `INSERT INTO lesson
         (id, course_id, module_id, slug, title, content_json, sort_order, status,
          created_at, updated_at)
         VALUES ('lesson-1', 'course-1', 'module-1', 'lesson-one', 'Lesson', '[]', 4,
          'DRAFT', ?, ?)`,
      )
      .run('2026-09-18T00:00:00.000Z', '2026-09-18T00:00:00.000Z');
    database.prepare('UPDATE lesson SET sort_order = 1 WHERE id = ?').run('lesson-1');

    expect(
      database
        .prepare('SELECT id, sort_order, required_for_completion FROM lesson WHERE id = ?')
        .get('lesson-1'),
    ).toEqual({ id: 'lesson-1', required_for_completion: 1, sort_order: 1 });
    database.close();
  });

  it('enforces parent references and case-insensitive slug uniqueness', () => {
    const database = migratedDatabase();
    insertCourse(database);
    expect(() => insertCourse(database, 'course-2', 'COURSE-ONE')).toThrow(/unique/i);
    expect(() =>
      database
        .prepare(
          `INSERT INTO course_module
           (id, course_id, title, description, sort_order, status, created_at, updated_at)
           VALUES ('orphan', 'missing', 'Orphan', '', 0, 'DRAFT', ?, ?)`,
        )
        .run('2026-09-18T00:00:00.000Z', '2026-09-18T00:00:00.000Z'),
    ).toThrow(/foreign key/i);
    database.close();
  });

  it('archives rather than deleting stable Course rows', () => {
    const database = migratedDatabase();
    insertCourse(database);
    database
      .prepare("UPDATE course SET status = 'ARCHIVED', archived_at = ? WHERE id = 'course-1'")
      .run('2026-09-18T01:00:00.000Z');
    expect(database.prepare("SELECT status FROM course WHERE id = 'course-1'").get()).toEqual({
      status: 'ARCHIVED',
    });
    expect(database.prepare('SELECT count(*) AS count FROM course').get()).toEqual({ count: 1 });
    database.close();
  });
});
